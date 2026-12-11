import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { apiRoute } from "@/lib/api/route";

// "any": a empresa tem de existir (o wizard a cria no 1o POST /api/onboarding/answer), mas ainda
// nao pode estar com o onboarding concluido - e justamente esta rota que conclui.
export const POST = apiRoute({ limit: "write", business: "any" }, async (_request, _context, { user, business }) => {
  // So o nome e a moeda sao necessarios. Tipo de negocio, modelo de receita, tempo de existencia,
  // numero de pessoas e faturamento medio sao opcionais (so informacao de perfil, nenhuma funcao do
  // sistema os usa).
  const isComplete = Boolean(business?.name) && Boolean(business?.currency);

  if (!isComplete) {
    return NextResponse.json(
      { error: "Informe o nome da empresa e a moeda antes de continuar." },
      { status: 400 }
    );
  }

  await prisma.business.update({
    where: { userId: user.id },
    data: { onboardingCompleted: true },
  });

  return NextResponse.json({ ok: true });
});
