import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { regenerateRecoveryCodes } from "@/lib/auth/twoFactor";
import { requireTwoFactorProof, twoFactorError } from "@/lib/auth/twoFactorProof";
import type { TwoFactorRecoveryCodesResponse } from "@/lib/auth/twoFactorTypes";
import { recordAudit } from "@/lib/audit/record";

// Gera 10 codigos de recuperacao novos; os anteriores (usados ou nao) deixam de valer. Os novos
// aparecem so nesta resposta. Exige o 2FA ligado, sessao reautenticada (403 REAUTH_REQUIRED) E a
// prova do autenticador no corpo: { code } (app) ou { recoveryCode } (consumido). Erros: 400
// INVALID_CODE, 429 TWO_FACTOR_LOCKED / RATE_LIMITED, 409 NOT_ENABLED.
export const POST = apiRoute({ limit: "write", business: "none", elevated: true }, async (request, _context, { user }) => {
  const refused = await requireTwoFactorProof(request, user.id, "recovery_codes");
  if (refused) return refused;

  const recoveryCodes = await regenerateRecoveryCodes(user.id);
  if (!recoveryCodes) return twoFactorError("NOT_ENABLED", 409);
  recordAudit({ action: "RECOVERY_CODES_REGENERATED", userId: user.id, request });
  const body: TwoFactorRecoveryCodesResponse = { recoveryCodes };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
});
