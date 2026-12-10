import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { disableTwoFactor } from "@/lib/auth/twoFactor";
import type { TwoFactorDisableResponse, TwoFactorErrorCode } from "@/lib/auth/twoFactorTypes";
import { recordAudit } from "@/lib/audit/record";

// Desliga o 2FA: apaga o segredo, os codigos de recuperacao e os desafios de login pendentes. Exige
// sessao reautenticada (403 REAUTH_REQUIRED).
export const POST = apiRoute({ limit: "write", business: "none", elevated: true }, async (request, _context, { user }) => {
  if (!(await disableTwoFactor(user.id))) {
    return NextResponse.json(
      { error: "A verificação em duas etapas não está ligada.", code: "NOT_ENABLED" satisfies TwoFactorErrorCode },
      { status: 409 }
    );
  }
  recordAudit({ action: "TWO_FACTOR_DISABLED", userId: user.id, request });
  const body: TwoFactorDisableResponse = { ok: true };
  return NextResponse.json(body);
});
