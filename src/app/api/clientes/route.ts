import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth/cookies";
import { clientSchema } from "@/lib/clients/schema";
import { createClient } from "@/lib/clients/mutations";
import { legalReacceptBlock } from "@/lib/legal/apiGate";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  const legalBlock = legalReacceptBlock(user);
  if (legalBlock) return legalBlock;

  const business = await prisma.business.findUnique({ where: { userId: user.id } });
  if (!business) {
    return NextResponse.json({ error: "Empresa não encontrada." }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const parsed = clientSchema().safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  }

  const result = await createClient(business.id, parsed.data);
  if (!result.ok) {
    // `field` (telefone/whatsapp recusado): o formulario mostra a mensagem junto do campo.
    return NextResponse.json({ error: result.error, field: result.field }, { status: 400 });
  }

  return NextResponse.json({ id: result.value.id }, { status: 201 });
}
