import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { decryptField, encryptField } from "@/lib/crypto/fieldCrypto";
import { buildOtpauthUri, generateTotpSecret, verifyTotpCode } from "@/lib/auth/totp";
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from "@/lib/auth/recoveryCodes";
import type { TwoFactorStatusResponse } from "@/lib/auth/twoFactorTypes";

// Logica do 2FA (verificacao em duas etapas por app autenticador) sem Next: so Prisma, cifra de
// campos e as funcoes puras de totp.ts/recoveryCodes.ts. As rotas (src/app/api/auth/login/**,
// src/app/api/account/2fa/**) sao finas: leem a requisicao, chamam estas funcoes, respondem e auditam.
// Por isso da para testar tudo contra o banco sem cookies() nem request scope.
//
// Desenho:
// - Segredo TOTP em users.totp_secret, CIFRADO (AES-256-GCM, contexto "user.totpSecret"). Durante a
//   configuracao fica em totp_pending_secret (contexto proprio: um valor copiado de uma coluna para a
//   outra nao decifra) e so vira o segredo de verdade quando o usuario prova que o app o le.
// - Login: senha certa + 2FA ligado => NAO ha sessao; nasce um desafio (login_challenges) cujo token
//   aleatorio vai num cookie httpOnly e cujo SHA-256 vai no banco. Vale 5 min e 5 tentativas.
// - Anti-replay: users.totp_last_used_step guarda o ultimo passo de 30 s aceito; um codigo so vale
//   para um passo maior, gravado por UPDATE condicional (dois pedidos simultaneos com o mesmo codigo:
//   so um passa).

export const TOTP_SECRET_CONTEXT = "user.totpSecret";
export const TOTP_PENDING_SECRET_CONTEXT = "user.totpPendingSecret";

export const LOGIN_CHALLENGE_COOKIE = "login_2fa";
export const LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MAX_CHALLENGE_ATTEMPTS = 5;

function hashChallengeToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Opcoes do cookie do desafio. path restrito as rotas de login: o navegador nao o manda para o resto
// do app. Vida curta (a mesma do desafio no banco).
export function loginChallengeCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/api/auth/login",
    maxAge: LOGIN_CHALLENGE_TTL_MS / 1000,
  };
}

// ---------------------------------------------------------------------------------------------
// Login em duas etapas
// ---------------------------------------------------------------------------------------------

// Token do desafio no cabecalho Cookie da requisicao (sem next/headers: funciona com um Request puro).
export function readLoginChallengeToken(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === LOGIN_CHALLENGE_COOKIE) {
      const value = part.slice(index + 1).trim();
      return value.length > 0 && value.length <= 128 ? value : null;
    }
  }
  return null;
}

// Cria o desafio e devolve o token CRU (so vai para o cookie). Apaga os desafios anteriores do
// usuario (um por vez) e, de carona, os de qualquer usuario que ja venceram: a tabela se limpa
// sozinha, sem mexer em cleanup.ts (que a Politica de Privacidade descreve).
export async function createLoginChallenge(userId: string, rememberMe: boolean, now: Date = new Date()) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + LOGIN_CHALLENGE_TTL_MS);
  await prisma.$transaction([
    prisma.loginChallenge.deleteMany({ where: { OR: [{ userId }, { expiresAt: { lt: now } }] } }),
    prisma.loginChallenge.create({ data: { userId, tokenHash: hashChallengeToken(token), rememberMe, expiresAt } }),
  ]);
  return { token, expiresAt };
}

// Olha o desafio SEM gastar tentativa: serve para a rota descobrir de quem e (limite por usuario,
// que nao pode depender do IP) antes de conferir o codigo.
export async function peekLoginChallenge(token: string, now: Date = new Date()) {
  return prisma.loginChallenge.findFirst({
    where: { tokenHash: hashChallengeToken(token), expiresAt: { gt: now }, attempts: { lt: MAX_CHALLENGE_ATTEMPTS } },
    select: { id: true, userId: true, rememberMe: true },
  });
}

export type LoginChallengeFailure = "challenge_invalid" | "invalid_code" | "too_many_attempts";
export type LoginChallengeResult =
  | { ok: true; userId: string; rememberMe: boolean; method: "totp" | "recovery" }
  | { ok: false; reason: LoginChallengeFailure; userId?: string };

// Confere o codigo (do app OU de recuperacao) contra o desafio do cookie.
// 1. A tentativa e CONTADA ANTES de conferir, por UPDATE condicional (vencido ou com 5 tentativas
//    nao atualiza nada): pedidos em paralelo nao ganham tentativas extras.
// 2. Acerto: apaga o desafio (uso unico) e devolve quem e e o rememberMe; a rota cria a sessao.
// 3. Erro: devolve invalid_code; na 5a tentativa errada o desafio e apagado (too_many_attempts).
export async function completeLoginChallenge(
  token: string,
  input: { code?: string; recoveryCode?: string },
  now: Date = new Date()
): Promise<LoginChallengeResult> {
  const tokenHash = hashChallengeToken(token);
  const claimed = await prisma.loginChallenge.updateMany({
    where: { tokenHash, expiresAt: { gt: now }, attempts: { lt: MAX_CHALLENGE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return { ok: false, reason: "challenge_invalid" };

  const challenge = await prisma.loginChallenge.findUnique({
    where: { tokenHash },
    include: { user: { select: { id: true, twoFactorEnabledAt: true, totpSecret: true, totpLastUsedStep: true } } },
  });
  if (!challenge) return { ok: false, reason: "challenge_invalid" };
  const { user } = challenge;
  if (!user.twoFactorEnabledAt || !user.totpSecret) {
    // 2FA desligado no meio do caminho: o desafio nao tem mais o que provar.
    await prisma.loginChallenge.deleteMany({ where: { id: challenge.id } });
    return { ok: false, reason: "challenge_invalid", userId: user.id };
  }

  let method: "totp" | "recovery" | null = null;
  if (input.recoveryCode !== undefined) {
    if (await consumeRecoveryCode(user.id, input.recoveryCode, now)) method = "recovery";
  } else if (input.code !== undefined) {
    const secret = decryptField(user.totpSecret, TOTP_SECRET_CONTEXT);
    const verification = verifyTotpCode({ secret, code: input.code, nowMs: now.getTime(), lastUsedStep: user.totpLastUsedStep });
    if (verification.ok && (await claimTotpStep(user.id, verification.step))) method = "totp";
  }

  if (method) {
    await prisma.loginChallenge.deleteMany({ where: { id: challenge.id } });
    return { ok: true, userId: user.id, rememberMe: challenge.rememberMe, method };
  }

  if (challenge.attempts >= MAX_CHALLENGE_ATTEMPTS) {
    await prisma.loginChallenge.deleteMany({ where: { id: challenge.id } });
    return { ok: false, reason: "too_many_attempts", userId: user.id };
  }
  return { ok: false, reason: "invalid_code", userId: user.id };
}

// Grava o passo aceito so se ele for maior que o ultimo: UPDATE condicional = anti-replay atomico.
async function claimTotpStep(userId: string, step: number): Promise<boolean> {
  const result = await prisma.user.updateMany({
    where: { id: userId, OR: [{ totpLastUsedStep: null }, { totpLastUsedStep: { lt: step } }] },
    data: { totpLastUsedStep: step },
  });
  return result.count === 1;
}

// Gasta um codigo de recuperacao: so se existir, for deste usuario e ainda nao tiver sido usado.
async function consumeRecoveryCode(userId: string, input: string, now: Date): Promise<boolean> {
  const normalized = normalizeRecoveryCode(input);
  if (!normalized) return false;
  const result = await prisma.recoveryCode.updateMany({
    where: { userId, codeHash: hashRecoveryCode(normalized), usedAt: null },
    data: { usedAt: now },
  });
  return result.count === 1;
}

// ---------------------------------------------------------------------------------------------
// Gestao (usuario autenticado)
// ---------------------------------------------------------------------------------------------

export async function getTwoFactorStatus(userId: string): Promise<TwoFactorStatusResponse> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { twoFactorEnabledAt: true, totpPendingSecret: true },
  });
  const enabled = !!user?.twoFactorEnabledAt;
  const recoveryCodesRemaining = enabled ? await prisma.recoveryCode.count({ where: { userId, usedAt: null } }) : 0;
  return {
    enabled,
    enabledAt: user?.twoFactorEnabledAt?.toISOString() ?? null,
    setupPending: !enabled && !!user?.totpPendingSecret,
    recoveryCodesRemaining,
  };
}

export type StartSetupResult =
  | { ok: true; secret: string; otpauthUri: string }
  | { ok: false; reason: "already_enabled" };

// Gera um segredo novo e o guarda CIFRADO como pendente (chamar de novo troca o pendente). O segredo
// em texto so sai nesta resposta; nada e logado.
export async function startTwoFactorSetup(user: { id: string; email: string }): Promise<StartSetupResult> {
  const secret = generateTotpSecret();
  const result = await prisma.user.updateMany({
    where: { id: user.id, twoFactorEnabledAt: null },
    data: { totpPendingSecret: encryptField(secret, TOTP_PENDING_SECRET_CONTEXT) },
  });
  if (result.count !== 1) return { ok: false, reason: "already_enabled" };
  return { ok: true, secret, otpauthUri: buildOtpauthUri({ email: user.email, secret }) };
}

export type EnableResult =
  | { ok: true; recoveryCodes: string[] }
  | { ok: false; reason: "setup_not_started" | "invalid_code" | "already_enabled" };

// Confirma a configuracao: o codigo tem de bater com o segredo pendente. Liga o 2FA, grava o passo
// usado (o mesmo codigo nao serve para logar logo em seguida) e cria os 10 codigos de recuperacao,
// tudo numa transacao. O UPDATE e condicional ao pendente lido: duas confirmacoes simultaneas, so uma liga.
export async function enableTwoFactor(userId: string, code: string, now: Date = new Date()): Promise<EnableResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { twoFactorEnabledAt: true, totpPendingSecret: true },
  });
  if (!user) return { ok: false, reason: "setup_not_started" };
  if (user.twoFactorEnabledAt) return { ok: false, reason: "already_enabled" };
  if (!user.totpPendingSecret) return { ok: false, reason: "setup_not_started" };

  const secret = decryptField(user.totpPendingSecret, TOTP_PENDING_SECRET_CONTEXT);
  const verification = verifyTotpCode({ secret, code, nowMs: now.getTime(), lastUsedStep: null });
  if (!verification.ok) return { ok: false, reason: "invalid_code" };

  const { display, hashes } = generateRecoveryCodes();
  const enabled = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { id: userId, twoFactorEnabledAt: null, totpPendingSecret: user.totpPendingSecret },
      data: {
        twoFactorEnabledAt: now,
        totpSecret: encryptField(secret, TOTP_SECRET_CONTEXT),
        totpPendingSecret: null,
        totpLastUsedStep: verification.step,
      },
    });
    if (updated.count !== 1) return false;
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.recoveryCode.createMany({ data: hashes.map((codeHash) => ({ userId, codeHash })) });
    return true;
  });
  if (!enabled) return { ok: false, reason: "already_enabled" };
  return { ok: true, recoveryCodes: display };
}

// Desliga: apaga os dois segredos, os codigos de recuperacao e os desafios de login pendentes.
// Devolve false quando ja estava desligado.
export async function disableTwoFactor(userId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { id: userId, twoFactorEnabledAt: { not: null } },
      data: { twoFactorEnabledAt: null, totpSecret: null, totpPendingSecret: null, totpLastUsedStep: null },
    });
    if (updated.count !== 1) return false;
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.loginChallenge.deleteMany({ where: { userId } });
    return true;
  });
}

// Lote novo de 10 codigos; os antigos (usados ou nao) deixam de valer. null = 2FA desligado.
export async function regenerateRecoveryCodes(userId: string): Promise<string[] | null> {
  const { display, hashes } = generateRecoveryCodes();
  const done = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { twoFactorEnabledAt: true } });
    if (!user?.twoFactorEnabledAt) return false;
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.recoveryCode.createMany({ data: hashes.map((codeHash) => ({ userId, codeHash })) });
    return true;
  });
  return done ? display : null;
}
