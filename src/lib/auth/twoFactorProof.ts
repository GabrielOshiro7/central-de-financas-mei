import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/auth/rateLimit";
import { verifyTwoFactorProof } from "@/lib/auth/twoFactor";
import { twoFactorProofSchema, type TwoFactorErrorCode } from "@/lib/auth/twoFactorTypes";
import { recordAudit, writeAuditLog } from "@/lib/audit/record";

// Cola das rotas que exigem a prova do autenticador alem da sessao reautenticada
// (account/2fa/disable e account/2fa/recovery-codes). Fica aqui para as duas rotas terem a mesma
// ordem de checagens, os mesmos limites e as mesmas mensagens.

// Chutar o codigo por estas rotas: limite proprio por usuario (sem IP), alem do limite geral das
// rotas e do bloqueio persistente por falhas nas ultimas 24 h (isTwoFactorLocked).
const PROOF_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

export const TWO_FACTOR_MESSAGES = {
  INVALID_CODE: "Código inválido. Confira e tente de novo.",
  RATE_LIMITED: "Muitas tentativas. Tente novamente em alguns minutos.",
  TWO_FACTOR_LOCKED: "Muitas tentativas incorretas com o código do aplicativo. Use um código de recuperação ou tente novamente mais tarde.",
  NOT_ENABLED: "A verificação em duas etapas não está ligada.",
  FEATURE_DISABLED: "A configuração da verificação em duas etapas ainda não está disponível.",
} satisfies Partial<Record<TwoFactorErrorCode, string>>;

export function twoFactorError(code: keyof typeof TWO_FACTOR_MESSAGES, status: number): NextResponse {
  return NextResponse.json({ error: TWO_FACTOR_MESSAGES[code], code }, { status });
}

// setup/enable com TWO_FACTOR_SETUP_ENABLED desligada.
export function featureDisabledResponse(): NextResponse {
  return twoFactorError("FEATURE_DISABLED", 404);
}

// Grava uma falha de codigo AGUARDADA (e nao depois da resposta, como recordAudit): o bloqueio
// persistente conta estas linhas, entao a proxima tentativa ja tem de enxerga-las. Nunca lanca
// (writeAuditLog engole e loga o erro) e nunca grava o codigo digitado.
export async function recordTwoFactorFailure(input: {
  userId: string;
  request: Request;
  reason: string;
  method: "totp" | "recovery_code";
  step?: string;
}): Promise<void> {
  await writeAuditLog({
    action: "TWO_FACTOR_FAILED",
    userId: input.userId,
    request: input.request,
    metadata: { reason: input.reason, method: input.method, ...(input.step ? { step: input.step } : {}) },
  });
}

// Le o corpo, confere a prova e devolve null quando pode seguir, ou a resposta de erro pronta.
// Ordem: corpo (400) -> limite em memoria (429) -> 2FA ligado (409) -> bloqueio (429, so para o
// codigo do app) -> codigo (400 INVALID_CODE, contado como TWO_FACTOR_FAILED).
export async function requireTwoFactorProof(request: Request, userId: string, step: string): Promise<NextResponse | null> {
  const body = await request.json().catch(() => null);
  const parsed = twoFactorProofSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos.", code: "INVALID_CODE" satisfies TwoFactorErrorCode },
      { status: 400 }
    );
  }
  const method = parsed.data.recoveryCode !== undefined ? "recovery_code" : "totp";

  if (!rateLimit(`2fa-proof:${userId}`, PROOF_LIMIT.max, PROOF_LIMIT.windowMs).allowed) {
    recordAudit({ action: "TWO_FACTOR_FAILED", userId, request, metadata: { reason: "rate_limited", method, step } });
    return twoFactorError("RATE_LIMITED", 429);
  }

  const proof = await verifyTwoFactorProof(userId, parsed.data);
  if (proof.ok) return null;
  if (proof.reason === "not_enabled") return twoFactorError("NOT_ENABLED", 409);
  if (proof.reason === "locked") {
    recordAudit({ action: "TWO_FACTOR_FAILED", userId, request, metadata: { reason: "locked", method, step } });
    return twoFactorError("TWO_FACTOR_LOCKED", 429);
  }
  await recordTwoFactorFailure({ userId, request, reason: "invalid_code", method, step });
  return twoFactorError("INVALID_CODE", 400);
}
