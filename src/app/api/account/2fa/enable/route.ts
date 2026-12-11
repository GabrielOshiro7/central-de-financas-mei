import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { rateLimit } from "@/lib/auth/rateLimit";
import { enableTwoFactor, isTwoFactorSetupEnabled } from "@/lib/auth/twoFactor";
import { featureDisabledResponse, recordTwoFactorFailure } from "@/lib/auth/twoFactorProof";
import {
  enableTwoFactorSchema,
  type TwoFactorErrorCode,
  type TwoFactorRecoveryCodesResponse,
} from "@/lib/auth/twoFactorTypes";
import { recordAudit } from "@/lib/audit/record";

// Chutar o codigo de confirmacao: limite proprio por usuario (sem IP), alem do limite geral e da
// exigencia de sessao reautenticada.
const ENABLE_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

// Confirma a configuracao com um codigo do app, liga o 2FA e devolve os 10 codigos de recuperacao
// (a unica vez em que aparecem). Derruba as outras sessoes da conta: quem estava logado so com a
// senha em outro lugar precisa entrar de novo, agora com o codigo. A sessao atual continua. Ligar,
// gravar os codigos e derrubar as outras sessoes e UMA transacao (enableTwoFactor).
// Desligada (404 FEATURE_DISABLED) enquanto TWO_FACTOR_SETUP_ENABLED nao for "1".
export const POST = apiRoute({ limit: "write", business: "none", elevated: true }, async (request, _context, { user, sessionId }) => {
  if (!isTwoFactorSetupEnabled()) return featureDisabledResponse();

  const body = await request.json().catch(() => null);
  const parsed = enableTwoFactorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  }

  if (!rateLimit(`2fa-enable:${user.id}`, ENABLE_LIMIT.max, ENABLE_LIMIT.windowMs).allowed) {
    return NextResponse.json(
      { error: "Muitas tentativas. Tente novamente em alguns minutos.", code: "RATE_LIMITED" satisfies TwoFactorErrorCode },
      { status: 429 }
    );
  }

  const result = await enableTwoFactor(user.id, parsed.data.code, sessionId);
  if (!result.ok) {
    if (result.reason === "invalid_code") {
      await recordTwoFactorFailure({ userId: user.id, request, reason: "invalid_code", method: "totp", step: "enable" });
      return NextResponse.json(
        { error: "Código inválido. Confira o app e tente de novo.", code: "INVALID_CODE" satisfies TwoFactorErrorCode },
        { status: 400 }
      );
    }
    if (result.reason === "already_enabled") {
      return NextResponse.json(
        { error: "A verificação em duas etapas já está ligada.", code: "ALREADY_ENABLED" satisfies TwoFactorErrorCode },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: "Inicie a configuração antes de confirmar o código.", code: "SETUP_NOT_STARTED" satisfies TwoFactorErrorCode },
      { status: 409 }
    );
  }

  recordAudit({ action: "TWO_FACTOR_ENABLED", userId: user.id, request });
  const response: TwoFactorRecoveryCodesResponse = { recoveryCodes: result.recoveryCodes };
  return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
});
