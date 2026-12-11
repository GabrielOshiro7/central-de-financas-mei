import { NextResponse } from "next/server";
import { z } from "@/lib/zod";
import { apiRoute } from "@/lib/api/route";
import { setRecurringBillActive } from "@/lib/finance/bills/mutations";

const bodySchema = z.object({ isActive: z.boolean() });

export const PATCH = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/financeiro/bills/recurring/[id]/active">, { business }) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    }

    const result = await setRecurringBillActive(business.id, id, parsed.data.isActive);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }

    return NextResponse.json({ id: result.value.id });
  }
);
