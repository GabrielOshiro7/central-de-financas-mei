import { NextResponse } from "next/server";
import { isDateKey } from "@/lib/time/zoned";
import { prisma } from "@/lib/db";
import { getCurrentUser, getCurrentUserWithSession } from "@/lib/auth/cookies";
import { requireElevatedSession } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit/record";
import { transactionSchema } from "@/lib/finance/schema";
import { updateTransaction, deleteTransaction } from "@/lib/finance/mutations";
import { legalReacceptBlock } from "@/lib/legal/apiGate";

export async function PATCH(request: Request, context: RouteContext<"/api/financeiro/transactions/[id]">) {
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

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = transactionSchema(business.currency).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const result = await updateTransaction(business.id, id, {
    type: parsed.data.type,
    // O dia digitado (YYYY-MM-DD) e a fonte do dia (Etapa F6a-2); um valor
    // com hora, se algum cliente mandar, continua tratado como instante.
    occurredOn: isDateKey(parsed.data.occurredAt) ? parsed.data.occurredAt : new Date(parsed.data.occurredAt),
    description: parsed.data.description,
    categoryId: parsed.data.categoryId,
    amount: parsed.data.amount,
    notes: parsed.data.notes,
  });

  if (!result.ok) {
    // 409: lancamento gerado pelo pagamento de uma conta (somente leitura).
    const status = result.code === "BILL_ENTRY_LOCKED" ? 409 : result.error.includes("não encontrado") ? 404 : 400;
    return NextResponse.json({ error: result.error }, { status });
  }

  return NextResponse.json({ id: result.value.id });
}

export async function DELETE(request: Request, context: RouteContext<"/api/financeiro/transactions/[id]">) {
  const current = await getCurrentUserWithSession();
  if (!current) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  const legalBlock = legalReacceptBlock(current.user);
  if (legalBlock) return legalBlock;

  // Excluir um lancamento financeiro e irreversivel e apaga historico ja
  // refletido nos calculos do sistema - exige reautenticacao recente
  // (step-up), verificada aqui no servidor e nao so no frontend (Etapa
  // sessao-expiracao-reauth, secao 2.4).
  const reauthError = requireElevatedSession(current);
  if (reauthError) {
    return NextResponse.json({ error: reauthError }, { status: 403 });
  }

  const business = await prisma.business.findUnique({ where: { userId: current.user.id } });
  if (!business) {
    return NextResponse.json({ error: "Empresa não encontrada." }, { status: 404 });
  }

  const { id } = await context.params;
  const result = await deleteTransaction(business.id, id);

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.code === "BILL_ENTRY_LOCKED" ? 409 : 404 });
  }

  recordAudit({
    action: "TRANSACTION_DELETED",
    userId: current.user.id,
    businessId: business.id,
    request,
    metadata: { transactionId: result.value.id },
  });
  return NextResponse.json({ id: result.value.id });
}
