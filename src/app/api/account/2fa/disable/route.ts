import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { disableTwoFactor } from "@/lib/auth/twoFactor";
import { requireTwoFactorProof, twoFactorError } from "@/lib/auth/twoFactorProof";
import type { TwoFactorDisableResponse } from "@/lib/auth/twoFactorTypes";
import { recordAudit } from "@/lib/audit/record";

// Desliga o 2FA: apaga o segredo, os codigos de recuperacao e os desafios de login pendentes. Exige
// sessao reautenticada (403 REAUTH_REQUIRED) E a prova do autenticador no corpo: { code } (app) ou
// { recoveryCode } (consumido). Sem isso, uma sessao roubada com a senha conhecida desligaria o 2FA.
// Erros: 400 INVALID_CODE, 429 TWO_FACTOR_LOCKED / RATE_LIMITED, 409 NOT_ENABLED.
export const POST = apiRoute({ limit: "write", business: "none", elevated: true }, async (request, _context, { user }) => {
  const refused = await requireTwoFactorProof(request, user.id, "disable");
  if (refused) return refused;

  if (!(await disableTwoFactor(user.id))) return twoFactorError("NOT_ENABLED", 409);
  recordAudit({ action: "TWO_FACTOR_DISABLED", userId: user.id, request });
  const body: TwoFactorDisableResponse = { ok: true };
  return NextResponse.json(body);
});
