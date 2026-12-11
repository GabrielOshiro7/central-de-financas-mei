import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { getTwoFactorStatus } from "@/lib/auth/twoFactor";

// Estado do 2FA da conta (ligado ou nao, configuracao pendente, codigos de recuperacao que sobram).
// Nunca devolve segredo. Tipo da resposta: TwoFactorStatusResponse (src/lib/auth/twoFactorTypes.ts).
export const GET = apiRoute({ limit: "read", business: "none" }, async (_request, _context, { user }) => {
  return NextResponse.json(await getTwoFactorStatus(user.id));
});
