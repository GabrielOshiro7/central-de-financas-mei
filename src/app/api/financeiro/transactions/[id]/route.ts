import { NextResponse } from "next/server";
import { isDateKey } from "@/lib/time/zoned";
import { apiRoute } from "@/lib/api/route";
import { recordAudit } from "@/lib/audit/record";
import { transactionSchema } from "@/lib/finance/schema";
import { updateTransaction, deleteTransaction } from "@/lib/finance/mutations";

export const PATCH = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/financeiro/transactions/[id]">, { business }) => {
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
);

// Excluir um lancamento financeiro e irreversivel e apaga historico ja refletido nos calculos do
// sistema - exige reautenticacao recente (step-up). `elevated: true` faz o wrapper verificar aqui
// no servidor (403 REAUTH_REQUIRED, via requireElevatedSession) e nao so no frontend (Etapa
// sessao-expiracao-reauth, secao 2.4).
export const DELETE = apiRoute(
  { limit: "write", elevated: true },
  async (request, context: RouteContext<"/api/financeiro/transactions/[id]">, { user, business }) => {
    const { id } = await context.params;
    const result = await deleteTransaction(business.id, id);

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.code === "BILL_ENTRY_LOCKED" ? 409 : 404 });
    }

    recordAudit({
      action: "TRANSACTION_DELETED",
      userId: user.id,
      businessId: business.id,
      request,
      metadata: { transactionId: result.value.id },
    });
    return NextResponse.json({ id: result.value.id });
  }
);
