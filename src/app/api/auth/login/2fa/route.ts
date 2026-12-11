import { NextResponse, after } from "next/server";
import { prisma } from "@/lib/db";
import { createUserSession } from "@/lib/auth/cookies";
import { cleanupExpiredAuthDataSafely } from "@/lib/auth/cleanup";
import { rateLimit } from "@/lib/auth/rateLimit";
import { loginSuccessResponse } from "@/lib/auth/loginResponse";
import {
  LOGIN_CHALLENGE_COOKIE,
  completeLoginChallenge,
  isTwoFactorLocked,
  loginChallengeCookieOptions,
  peekLoginChallenge,
  readLoginChallengeToken,
} from "@/lib/auth/twoFactor";
import { loginTwoFactorSchema, type TwoFactorErrorCode } from "@/lib/auth/twoFactorTypes";
import { recordTwoFactorFailure } from "@/lib/auth/twoFactorProof";
import { recordAudit } from "@/lib/audit/record";
import { getClientIp } from "@/lib/http";

// Segunda etapa do login (so para quem tem 2FA): confere o codigo do app, ou um codigo de recuperacao,
// contra o desafio do cookie criado por POST /api/auth/login, e SO ENTAO cria a sessao. Rota fora do
// apiRoute, como as demais de auth/ (ainda nao ha sessao). A logica esta em src/lib/auth/twoFactor.ts.
//
// Limites (regra do CLAUDE.md: todo limite importante tem uma chave SEM o IP):
// - por usuario (sem IP): 10 chamadas a cada 15 min, somando todos os desafios dele; vale mesmo que
//   o atacante, de posse da senha, abra um desafio novo a cada 5 tentativas.
// - por IP: 30 a cada 15 min, contra quem testa muitos desafios a partir do mesmo lugar.
// - por desafio: 5 tentativas, depois ele e apagado (MAX_CHALLENGE_ATTEMPTS).
// - por usuario, PERSISTENTE: 20 falhas de codigo nas ultimas 24 h (contadas em audit_logs) travam a
//   conferencia do codigo do app (429 TWO_FACTOR_LOCKED, sem gastar o codigo nem a tentativa do
//   desafio). O codigo de recuperacao continua aceito. Os limites em memoria acima zeram a cada
//   deploy e se multiplicam por instancia; este nao. A falha e gravada AGUARDADA para a proxima
//   tentativa ja enxerga-la.
const WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_USER = { max: 10, windowMs: WINDOW_MS };
const RATE_LIMIT_IP = { max: 30, windowMs: WINDOW_MS };

const MESSAGES = {
  INVALID_CODE: "Código inválido. Confira e tente de novo.",
  TOO_MANY_ATTEMPTS: "Muitas tentativas incorretas. Entre de novo com e-mail e senha.",
  CHALLENGE_EXPIRED: "Sua tentativa de entrada expirou. Entre de novo com e-mail e senha.",
  RATE_LIMITED: "Muitas tentativas. Tente novamente em alguns minutos.",
  TWO_FACTOR_LOCKED: "Muitas tentativas incorretas com o código do aplicativo. Use um código de recuperação ou tente novamente mais tarde.",
} satisfies Partial<Record<TwoFactorErrorCode, string>>;

function clearChallengeCookie(response: NextResponse): NextResponse {
  response.cookies.set(LOGIN_CHALLENGE_COOKIE, "", { ...loginChallengeCookieOptions(), maxAge: 0 });
  return response;
}

function errorResponse(code: keyof typeof MESSAGES, status: number, options: { clearCookie?: boolean } = {}): NextResponse {
  const response = NextResponse.json({ error: MESSAGES[code], code }, { status });
  return options.clearCookie ? clearChallengeCookie(response) : response;
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  if (!rateLimit(`login-2fa-ip:${ip}`, RATE_LIMIT_IP.max, RATE_LIMIT_IP.windowMs).allowed) {
    return errorResponse("RATE_LIMITED", 429);
  }

  const body = await request.json().catch(() => null);
  const parsed = loginTwoFactorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  }

  const token = readLoginChallengeToken(request);
  const challenge = token ? await peekLoginChallenge(token) : null;
  if (!token || !challenge) return errorResponse("CHALLENGE_EXPIRED", 401, { clearCookie: true });

  const method = parsed.data.recoveryCode !== undefined ? "recovery_code" : "totp";

  if (!rateLimit(`login-2fa:${challenge.userId}`, RATE_LIMIT_USER.max, RATE_LIMIT_USER.windowMs).allowed) {
    recordAudit({ action: "TWO_FACTOR_FAILED", userId: challenge.userId, request, metadata: { reason: "rate_limited", method } });
    return errorResponse("RATE_LIMITED", 429);
  }

  // Bloqueio persistente: so vale para o codigo do app (o de recuperacao tem 80 bits e e a saida do dono).
  if (method === "totp" && (await isTwoFactorLocked(challenge.userId))) {
    recordAudit({ action: "TWO_FACTOR_FAILED", userId: challenge.userId, request, metadata: { reason: "locked", method } });
    return errorResponse("TWO_FACTOR_LOCKED", 429);
  }

  const result = await completeLoginChallenge(token, parsed.data);
  if (!result.ok) {
    await recordTwoFactorFailure({ userId: challenge.userId, request, reason: result.reason, method });
    if (result.reason === "invalid_code") return errorResponse("INVALID_CODE", 401);
    if (result.reason === "too_many_attempts") return errorResponse("TOO_MANY_ATTEMPTS", 401, { clearCookie: true });
    return errorResponse("CHALLENGE_EXPIRED", 401, { clearCookie: true });
  }

  const user = await prisma.user.findUnique({
    where: { id: result.userId },
    select: { id: true, name: true, email: true, themePreference: true },
  });
  if (!user) return errorResponse("CHALLENGE_EXPIRED", 401, { clearCookie: true });

  await createUserSession(user.id, result.rememberMe);
  recordAudit({ action: "LOGIN_SUCCESS", userId: user.id, request, metadata: { rememberMe: result.rememberMe, twoFactor: result.method } });
  if (result.method === "recovery") {
    const remaining = await prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } });
    recordAudit({ action: "RECOVERY_CODE_USED", userId: user.id, request, metadata: { remaining } });
  }

  // Limpeza oportunista, igual a do login sem 2FA (ver src/lib/auth/cleanup.ts).
  after(() => cleanupExpiredAuthDataSafely());

  return clearChallengeCookie(loginSuccessResponse(user));
}
