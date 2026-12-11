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
// - Segredo TOTP em users.totp_secret, CIFRADO (AES-256-GCM, contexto "user.totpSecret:<userId>").
//   Durante a configuracao fica em totp_pending_secret (contexto proprio: um valor copiado de uma
//   coluna para a outra nao decifra) e so vira o segredo de verdade quando o usuario prova que o app
//   o le. O id do usuario entra no contexto: um segredo copiado para a linha de OUTRO usuario tambem
//   nao decifra.
// - Login: senha certa + 2FA ligado => NAO ha sessao; nasce um desafio (login_challenges) cujo token
//   aleatorio vai num cookie httpOnly e cujo SHA-256 vai no banco. Vale 5 min e 5 tentativas.
// - Anti-replay: users.totp_last_used_step guarda o ultimo passo de 30 s aceito; um codigo so vale
//   para um passo maior, gravado por UPDATE condicional (dois pedidos simultaneos com o mesmo codigo:
//   so um passa).
// - Bloqueio por forca bruta do codigo do app: alem dos limites em memoria das rotas (que zeram a cada
//   deploy e multiplicam por instancia), as falhas ficam em audit_logs e a contagem das ultimas 24 h
//   trava a conferencia do codigo do app (nao a dos codigos de recuperacao). Ver isTwoFactorLocked.

export const TOTP_SECRET_CONTEXT = "user.totpSecret";
export const TOTP_PENDING_SECRET_CONTEXT = "user.totpPendingSecret";

// O contexto da cifra inclui o usuario dono do segredo (ver o comentario acima).
export const totpSecretContext = (userId: string) => `${TOTP_SECRET_CONTEXT}:${userId}`;
export const totpPendingSecretContext = (userId: string) => `${TOTP_PENDING_SECRET_CONTEXT}:${userId}`;

// Bloqueio persistente: com TWO_FACTOR_LOCK_THRESHOLD falhas de codigo (TWO_FACTOR_FAILED com motivo
// em COUNTED_FAILURE_REASONS) nas ultimas 24 h, o codigo do APP deixa de ser conferido, mesmo que
// certo; o codigo de RECUPERACAO continua aceito (80 bits: forca bruta inviavel, e e por onde o dono
// legitimo entra). 20 deixa folga para erros de digitacao de quem acerta no fim e ainda limita um
// atacante a ~20 palpites por dia contra 1 em 1 milhao a cada palpite (3 passos validos = 3 em 1
// milhao). Recusas por bloqueio ou por limite em memoria NAO entram na conta (senao o bloqueio se
// prorrogaria sozinho enquanto o atacante insistisse). Politica de Privacidade, item 2.5, descreve isto.
export const TWO_FACTOR_LOCK_THRESHOLD = 20;
export const TWO_FACTOR_LOCK_WINDOW_MS = 24 * 60 * 60 * 1000;
const COUNTED_FAILURE_REASONS = ["invalid_code", "too_many_attempts"] as const;

// A configuracao (setup/enable) so existe com TWO_FACTOR_SETUP_ENABLED=1: enquanto nao houver tela de
// login que entenda twoFactorRequired, ligar o 2FA por chamada direta a API trancaria a pessoa fora.
// Login em duas etapas, disable e recovery-codes funcionam sempre (quem ja ligou precisa de saida).
export function isTwoFactorSetupEnabled(): boolean {
  return process.env.TWO_FACTOR_SETUP_ENABLED === "1";
}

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
// usuario (um por vez) e, de carona, os de qualquer usuario que ja venceram. A limpeza preguicosa de
// src/lib/auth/cleanup.ts tambem remove os vencidos (a Politica de Privacidade descreve as duas).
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
    if (await checkTotp({ id: user.id, totpSecret: user.totpSecret, totpLastUsedStep: user.totpLastUsedStep }, input.code, now)) {
      method = "totp";
    }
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

// Confere o codigo do app contra o segredo do usuario e, se bater num passo novo, o consome (anti-replay).
async function checkTotp(
  user: { id: string; totpSecret: string; totpLastUsedStep: number | null },
  code: string,
  now: Date
): Promise<boolean> {
  const secret = decryptField(user.totpSecret, totpSecretContext(user.id));
  const verification = verifyTotpCode({ secret, code, nowMs: now.getTime(), lastUsedStep: user.totpLastUsedStep });
  return verification.ok && (await claimTotpStep(user.id, verification.step));
}

// true quando o usuario acumulou falhas de codigo demais nas ultimas 24 h (ver TWO_FACTOR_LOCK_THRESHOLD).
// Conta em audit_logs (persistente: sobrevive a deploy e vale para todas as instancias); por isso a
// falha tem de ser gravada AGUARDADA (recordTwoFactorFailure), nao depois da resposta. Usa o indice
// (user_id, action, created_at).
export async function isTwoFactorLocked(userId: string, now: Date = new Date()): Promise<boolean> {
  const failures = await prisma.auditLog.count({
    where: {
      userId,
      action: "TWO_FACTOR_FAILED",
      createdAt: { gte: new Date(now.getTime() - TWO_FACTOR_LOCK_WINDOW_MS) },
      OR: COUNTED_FAILURE_REASONS.map((reason) => ({ metadata: { path: ["reason"], equals: reason } })),
    },
  });
  return failures >= TWO_FACTOR_LOCK_THRESHOLD;
}

export type TwoFactorProofResult =
  | { ok: true; method: "totp" | "recovery" }
  | { ok: false; reason: "not_enabled" | "locked" | "invalid_code" };

// Prova de posse do autenticador para acoes sensiveis de quem ja esta logado (desligar o 2FA, gerar
// codigos novos): o codigo do app (com anti-replay) OU um codigo de recuperacao (consumido). Com o
// bloqueio ativo, o codigo do app nem e conferido; o de recuperacao continua valendo.
export async function verifyTwoFactorProof(
  userId: string,
  input: { code?: string; recoveryCode?: string },
  now: Date = new Date()
): Promise<TwoFactorProofResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, twoFactorEnabledAt: true, totpSecret: true, totpLastUsedStep: true },
  });
  if (!user || !user.twoFactorEnabledAt || !user.totpSecret) return { ok: false, reason: "not_enabled" };

  if (input.recoveryCode !== undefined) {
    return (await consumeRecoveryCode(user.id, input.recoveryCode, now))
      ? { ok: true, method: "recovery" }
      : { ok: false, reason: "invalid_code" };
  }
  if (input.code === undefined) return { ok: false, reason: "invalid_code" };
  if (await isTwoFactorLocked(user.id, now)) return { ok: false, reason: "locked" };
  return (await checkTotp({ ...user, totpSecret: user.totpSecret }, input.code, now))
    ? { ok: true, method: "totp" }
    : { ok: false, reason: "invalid_code" };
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
    setupAvailable: isTwoFactorSetupEnabled(),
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
    data: { totpPendingSecret: encryptField(secret, totpPendingSecretContext(user.id)) },
  });
  if (result.count !== 1) return { ok: false, reason: "already_enabled" };
  return { ok: true, secret, otpauthUri: buildOtpauthUri({ email: user.email, secret }) };
}

export type EnableResult =
  | { ok: true; recoveryCodes: string[] }
  | { ok: false; reason: "setup_not_started" | "invalid_code" | "already_enabled" };

// Confirma a configuracao: o codigo tem de bater com o segredo pendente. Liga o 2FA, grava o passo
// usado (o mesmo codigo nao serve para logar logo em seguida) e cria os 10 codigos de recuperacao,
// tudo numa transacao, junto com a queda das OUTRAS sessoes da conta (a de `keepSessionId` continua):
// ou acontece tudo ou nada (nao fica 2FA ligado com sessoes antigas vivas, nem o contrario). O UPDATE
// e condicional ao pendente lido: duas confirmacoes simultaneas, so uma liga.
export async function enableTwoFactor(
  userId: string,
  code: string,
  keepSessionId: string,
  now: Date = new Date()
): Promise<EnableResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { twoFactorEnabledAt: true, totpPendingSecret: true },
  });
  if (!user) return { ok: false, reason: "setup_not_started" };
  if (user.twoFactorEnabledAt) return { ok: false, reason: "already_enabled" };
  if (!user.totpPendingSecret) return { ok: false, reason: "setup_not_started" };

  const secret = decryptField(user.totpPendingSecret, totpPendingSecretContext(userId));
  const verification = verifyTotpCode({ secret, code, nowMs: now.getTime(), lastUsedStep: null });
  if (!verification.ok) return { ok: false, reason: "invalid_code" };

  const { display, hashes } = generateRecoveryCodes();
  const enabled = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.updateMany({
      where: { id: userId, twoFactorEnabledAt: null, totpPendingSecret: user.totpPendingSecret },
      data: {
        twoFactorEnabledAt: now,
        totpSecret: encryptField(secret, totpSecretContext(userId)),
        totpPendingSecret: null,
        totpLastUsedStep: verification.step,
      },
    });
    if (updated.count !== 1) return false;
    await tx.recoveryCode.deleteMany({ where: { userId } });
    await tx.recoveryCode.createMany({ data: hashes.map((codeHash) => ({ userId, codeHash })) });
    await tx.session.deleteMany({ where: { userId, id: { not: keepSessionId } } });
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
