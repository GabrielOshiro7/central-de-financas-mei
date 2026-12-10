import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { apiRoute } from "@/lib/api/route";
import { legalAcceptSchema } from "@/lib/validation/auth";
import { currentAcceptanceData } from "@/lib/legal/acceptance";

// Aceite (ou reaceite) dos Termos de Servico e da Politica de Privacidade. Grava data/hora de agora
// e as VERSOES VIGENTES (do codigo - nunca versoes enviadas pelo cliente). Fica de fora do bloqueio
// de reaceite: e justamente a rota que o libera (`legal: false`, unica com essa opcao). Exige so
// login, sem empresa (quem ainda nao fez o onboarding tambem precisa poder aceitar).
export const POST = apiRoute({ limit: "write", business: "none", legal: false }, async (request, _context, { user }) => {
  const body = await request.json().catch(() => null);
  const parsed = legalAcceptSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  }

  const data = currentAcceptanceData();
  await prisma.user.update({ where: { id: user.id }, data });
  return NextResponse.json({ ok: true, termsVersion: data.termsVersion, privacyVersion: data.privacyVersion });
});
