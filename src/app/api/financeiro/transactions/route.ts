import { NextResponse } from "next/server";
import { isDateKey } from "@/lib/time/zoned";
import { apiRoute } from "@/lib/api/route";
import { transactionSchema } from "@/lib/finance/schema";
import { createTransaction } from "@/lib/finance/mutations";

export const POST = apiRoute({ limit: "write" }, async (request, _context, { user, business }) => {
  const body = await request.json().catch(() => null);
  const parsed = transactionSchema(business.currency).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const result = await createTransaction(business.id, user.id, {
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
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json({ id: result.value.id }, { status: 201 });
});
