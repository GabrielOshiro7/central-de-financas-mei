import crypto from "crypto";
import { NextResponse, after } from "next/server";
import { prisma } from "@/lib/db";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { createUserSession } from "@/lib/auth/cookies";
import { cleanupExpiredAuthDataSafely } from "@/lib/auth/cleanup";
import { recordAudit, emailHash } from "@/lib/audit/record";
import { rateLimit } from "@/lib/auth/rateLimit";
import { getClientIp } from "@/lib/http";
import { loginSchema, normalizeEmail } from "@/lib/validation/auth";
import { loginSuccessResponse } from "@/lib/auth/loginResponse";
import { LOGIN_CHALLENGE_COOKIE, createLoginChallenge, loginChallengeCookieOptions } from "@/lib/auth/twoFactor";
import type { LoginTwoFactorRequiredResponse } from "@/lib/auth/twoFactorTypes";

// Tres limites independentes (seguranca, fase 1):
// - IP+e-mail: o limite original, mais apertado.
// - so e-mail: NAO depende do IP, entao trocar o X-Forwarded-For a cada
//   tentativa (o IP vem de um header que o cliente controla, ver
//   src/lib/http.ts) nao contorna. Mais folgado que o de IP+e-mail para que
//   um atacante nao consiga trancar facilmente a conta de outra pessoa.
// - so IP: contra testar muitos e-mails diferentes a partir do mesmo IP
//   (credential stuffing).
const WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_IP_EMAIL = { max: 5, windowMs: WINDOW_MS };
const RATE_LIMIT_ACCOUNT = { max: 20, windowMs: WINDOW_MS };
const RATE_LIMIT_IP = { max: 50, windowMs: WINDOW_MS };

const GENERIC_ERROR = "E-mail ou senha incorretos.";

// Hash "dummy" pre-computado usado quando o usuario nao existe, para que o
// tempo de resposta seja parecido com o de uma senha incorreta de verdade
// (evita vazar via timing se um e-mail esta cadastrado ou nao).
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword(crypto.randomUUID());
  }
  return dummyHashPromise;
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);

  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message ?? "Dados inválidos.";
    return NextResponse.json({ error: firstError }, { status: 400 });
  }

  const email = normalizeEmail(parsed.data.email);
  const { password, rememberMe } = parsed.data;

  const ip = getClientIp(request);
  const checks = [
    rateLimit(`login:${ip}:${email}`, RATE_LIMIT_IP_EMAIL.max, RATE_LIMIT_IP_EMAIL.windowMs),
    rateLimit(`login-account:${email}`, RATE_LIMIT_ACCOUNT.max, RATE_LIMIT_ACCOUNT.windowMs),
    rateLimit(`login-ip:${ip}`, RATE_LIMIT_IP.max, RATE_LIMIT_IP.windowMs),
  ];

  if (checks.some((check) => !check.allowed)) {
    recordAudit({ action: "LOGIN_FAILED", request, metadata: { reason: "rate_limited", emailHash: emailHash(email) } });
    return NextResponse.json(
      { error: "Muitas tentativas. Tente novamente em alguns minutos." },
      { status: 429 }
    );
  }

  const user = await prisma.user.findUnique({ where: { email } });

  if (!user) {
    await verifyPassword(password, await getDummyHash());
    recordAudit({ action: "LOGIN_FAILED", request, metadata: { reason: "unknown_user", emailHash: emailHash(email) } });
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 401 });
  }

  const validPassword = await verifyPassword(password, user.passwordHash);
  if (!validPassword) {
    recordAudit({ action: "LOGIN_FAILED", userId: user.id, request, metadata: { reason: "wrong_password", emailHash: emailHash(email) } });
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 401 });
  }

  // 2FA ligado: a senha so abre a primeira etapa. NAO ha sessao nem LOGIN_SUCCESS ainda; nasce um
  // desafio (cookie httpOnly de 5 min) e a sessao so e criada em POST /api/auth/login/2fa, depois do
  // codigo. Quem nao tem 2FA nunca entra neste if: o fluxo abaixo e o de sempre.
  if (user.twoFactorEnabledAt) {
    const { token } = await createLoginChallenge(user.id, rememberMe);
    const challengeResponse = NextResponse.json({ twoFactorRequired: true } satisfies LoginTwoFactorRequiredResponse);
    challengeResponse.cookies.set(LOGIN_CHALLENGE_COOKIE, token, loginChallengeCookieOptions());
    return challengeResponse;
  }

  await createUserSession(user.id, rememberMe);
  recordAudit({ action: "LOGIN_SUCCESS", userId: user.id, request, metadata: { rememberMe } });

  // Limpeza oportunista de sessoes/links vencidos de todos os usuarios. after(): roda DEPOIS de a
  // resposta ser enviada (nao atrasa o login) e o Next.js garante que termine, inclusive em
  // plataformas serverless (waitUntil na Vercel). Nunca lanca (falha so gera log). Ver
  // src/lib/auth/cleanup.ts.
  after(() => cleanupExpiredAuthDataSafely());

  return loginSuccessResponse(user);
}
