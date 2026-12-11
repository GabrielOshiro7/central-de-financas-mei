import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { isTwoFactorSetupEnabled, startTwoFactorSetup } from "@/lib/auth/twoFactor";
import { featureDisabledResponse } from "@/lib/auth/twoFactorProof";
import type { TwoFactorErrorCode, TwoFactorSetupResponse } from "@/lib/auth/twoFactorTypes";

// Inicia a configuracao do 2FA: gera um segredo novo (guardado cifrado como "pendente") e devolve a
// URI otpauth (para o QR code) e o segredo em base32 (para digitar a mao). So esta resposta carrega o
// segredo em texto. Exige sessao reautenticada (403 REAUTH_REQUIRED). O 2FA so liga em /enable.
// Desligada (404 FEATURE_DISABLED) enquanto TWO_FACTOR_SETUP_ENABLED nao for "1": ver isTwoFactorSetupEnabled.
export const POST = apiRoute({ limit: "write", business: "none", elevated: true }, async (_request, _context, { user }) => {
  if (!isTwoFactorSetupEnabled()) return featureDisabledResponse();
  const result = await startTwoFactorSetup(user);
  if (!result.ok) {
    return NextResponse.json(
      { error: "A verificação em duas etapas já está ligada.", code: "ALREADY_ENABLED" satisfies TwoFactorErrorCode },
      { status: 409 }
    );
  }
  const body: TwoFactorSetupResponse = { secret: result.secret, otpauthUri: result.otpauthUri };
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
});
