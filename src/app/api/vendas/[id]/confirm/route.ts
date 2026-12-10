import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { confirmSaleSchema } from "@/lib/sales/schema";
import { confirmSale } from "@/lib/sales/mutations";
import { dayFromInput } from "@/lib/finance/entryDay";

// DRAFT -> CONFIRMED: so aqui (ou em POST /api/vendas ja confirmando direto)
// as Bills sao materializadas.
export const POST = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/vendas/[id]/confirm">, { business }) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = confirmSaleSchema(business.currency).safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
    }

    const result = await confirmSale(business.id, id, {
      installments: parsed.data.installments.map((installment) => ({
        dueOn: dayFromInput(installment.dueDate, business.timezone),
        amount: installment.amount,
        paidNow: installment.paidNow,
      })),
      paymentMethod: parsed.data.paymentMethod || null,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.error.includes("não encontrada") ? 404 : 400 });
    }

    return NextResponse.json({ id: result.value.id });
  }
);
