import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { billSchema } from "@/lib/finance/bills/schema";
import { updateBill } from "@/lib/finance/bills/mutations";
import { dayFromInput } from "@/lib/finance/entryDay";

// Nao ha DELETE aqui de proposito (secao "EXCLUSAO" da Etapa 5: preservar
// rastreabilidade financeira) - so PATCH (enquanto PENDING) e os endpoints
// dedicados settle/revert/cancel em cancel/route.ts, revert/route.ts e
// settle/route.ts.
export const PATCH = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/financeiro/bills/[id]">, { business }) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = billSchema(business.currency).safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
        { status: 400 }
      );
    }

    const result = await updateBill(business.id, id, parsed.data.direction, {
      categoryId: parsed.data.categoryId,
      description: parsed.data.description,
      amount: parsed.data.amount,
      // Dias de calendario (F6b-2): "YYYY-MM-DD" do formulario e o proprio dia.
      issueOn: parsed.data.issueDate ? dayFromInput(parsed.data.issueDate, business.timezone) : null,
      dueOn: dayFromInput(parsed.data.dueDate, business.timezone),
      documentNumber: parsed.data.documentNumber,
      counterpartyName: parsed.data.counterpartyName,
      paymentMethod: parsed.data.paymentMethod,
      bankAccount: parsed.data.bankAccount,
      costCenter: parsed.data.costCenter,
      notes: parsed.data.notes,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.error.includes("não encontrada") ? 404 : 400 }
      );
    }

    return NextResponse.json({ id: result.value.id });
  }
);
