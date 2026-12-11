import { NextResponse } from "next/server";
import { z } from "@/lib/zod";
import { apiRoute } from "@/lib/api/route";
import { setClientActive } from "@/lib/clients/mutations";

const bodySchema = z.object({ active: z.boolean() });

export const PATCH = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/clientes/[id]/active">, { business }) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    }

    const result = await setClientActive(business.id, id, parsed.data.active);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 404 });
    }

    return NextResponse.json({ id: result.value.id });
  }
);
