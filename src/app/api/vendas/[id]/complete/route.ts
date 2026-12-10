import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { setSaleCompleted } from "@/lib/sales/mutations";

// "Concluída" e so um marcador comercial manual (ex.: entrega concluida) -
// nao tem nenhum efeito financeiro/sobre os Bills relacionados.
export const POST = apiRoute(
  { limit: "write" },
  async (_request, context: RouteContext<"/api/vendas/[id]/complete">, { business }) => {
    const { id } = await context.params;
    const result = await setSaleCompleted(business.id, id);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.error.includes("não encontrada") ? 404 : 400 });
    }

    return NextResponse.json({ id: result.value.id });
  }
);
