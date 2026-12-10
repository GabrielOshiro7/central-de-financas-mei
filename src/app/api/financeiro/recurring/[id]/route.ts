import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { recurringEntrySchema } from "@/lib/finance/recurring/schema";
import { updateRecurringEntry, deleteRecurringEntry } from "@/lib/finance/recurring/mutations";
import { materializeRecurringEntries } from "@/lib/finance/recurring/materialize";
import { dayFromInput } from "@/lib/finance/entryDay";

export const PATCH = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/financeiro/recurring/[id]">, { user, business }) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = recurringEntrySchema(business.currency).safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
        { status: 400 }
      );
    }

    // Editar o molde (inclusive amount) nunca altera ocorrencias ja
    // materializadas - so as futuras (ver comentario em updateRecurringEntry).
    const result = await updateRecurringEntry(business.id, id, {
      type: parsed.data.type,
      categoryId: parsed.data.categoryId,
      description: parsed.data.description,
      amount: parsed.data.amount,
      frequency: parsed.data.frequency,
      dayOfWeek: parsed.data.dayOfWeek,
      dayOfMonth: parsed.data.dayOfMonth,
      yearMonth: parsed.data.yearMonth,
      // Dias de calendario (F6c): "YYYY-MM-DD" do formulario e o proprio dia.
      startOn: dayFromInput(parsed.data.startDate, business.timezone),
      endOn: parsed.data.endDate ? dayFromInput(parsed.data.endDate, business.timezone) : null,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.error.includes("não encontrada") ? 404 : 400 }
      );
    }

    await materializeRecurringEntries(business.id, user.id);

    return NextResponse.json({ id: result.value.id });
  }
);

export const DELETE = apiRoute(
  { limit: "write" },
  async (_request, context: RouteContext<"/api/financeiro/recurring/[id]">, { business }) => {
    const { id } = await context.params;
    // Excluir desvincula (nao apaga) os FinancialEntry ja gerados - onDelete:
    // SetNull na FK cuida disso no proprio banco (ver deleteRecurringEntry).
    const result = await deleteRecurringEntry(business.id, id);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }

    return NextResponse.json({ id: result.value.id });
  }
);
