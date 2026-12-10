import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { saleSchema } from "@/lib/sales/schema";
import { createSale } from "@/lib/sales/mutations";
import { dayFromInput } from "@/lib/finance/entryDay";

export const POST = apiRoute({ limit: "write" }, async (request, _context, { user, business }) => {
  const body = await request.json().catch(() => null);
  const parsed = saleSchema(business.currency).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  }

  const data = parsed.data;
  const result = await createSale(business.id, user.id, {
    clientRequestId: data.clientRequestId,
    status: data.status,
    clientId: data.clientId,
    categoryId: data.categoryId,
    // Dias de calendario (F6c): "YYYY-MM-DD" do formulario e o proprio dia.
    saleOn: dayFromInput(data.saleDate, business.timezone),
    items: data.items.map((item) => ({
      productId: item.productId || null,
      description: item.description,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
    discount: data.discountType ? { type: data.discountType, value: data.discountValue ?? 0 } : null,
    paymentMethod: data.paymentMethod || null,
    installments: data.installments?.map((installment) => ({
      dueOn: dayFromInput(installment.dueDate, business.timezone),
      amount: installment.amount,
      paidNow: installment.paidNow,
    })),
    notes: data.notes || null,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json({ id: result.value.id, saleNumber: result.value.saleNumber }, { status: 201 });
});
