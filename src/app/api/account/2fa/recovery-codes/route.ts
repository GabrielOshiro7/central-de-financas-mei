import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { regenerateRecoveryCodes } from "@/lib/auth/twoFactor";
import type { TwoFactorErrorCode, TwoFactorRecoveryCodesResponse } from "@/lib/auth/twoFactorTypes";
import { recordAudit } from "@/lib/audit/record";

// Gera 10 codigos de recuperacao novos; os anteriores (usados ou nao) deixam de valer. Os novos
// aparecem so nesta resposta. Exige o 2FA ligado e sessao reautenticada (403 REAUTH_REQUIRED).
export const POST = apiRoute({ limit: "write", business: "none", elevated: true }, async (request, _context, { user }) => {
  const recoveryCodes = await regenerateRecoveryCodes(user.id);
  if (!recoveryCodes) {
    return NextResponse.json(
      { error: "A verificação em duas etapas não está ligada.", code: "NOT_ENABLED" satisfies TwoFactorErrorCode },
      { status: 409 }
    );
  }
  recordAudit({ action: "RECOVERY_CODES_REGENERATED", userId: user.id, request });
  const body: TwoFactorRecoveryCodesResponse = { recoveryCodes };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
});
