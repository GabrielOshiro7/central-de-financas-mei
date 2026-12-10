import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { clientSchema } from "@/lib/clients/schema";
import { updateClient } from "@/lib/clients/mutations";

// Nao ha DELETE aqui de proposito - clientes nunca sao excluidos (preservar
// historico de vendas), so inativados via [id]/active/route.ts.
export const PATCH = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/clientes/[id]">, { business }) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = clientSchema().safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
    }

    const result = await updateClient(business.id, id, parsed.data);
    if (!result.ok) {
      // `field` (telefone/whatsapp recusado): o formulario mostra a mensagem junto do campo.
      return NextResponse.json({ error: result.error, field: result.field }, { status: result.error.includes("não encontrado") ? 404 : 400 });
    }

    return NextResponse.json({ id: result.value.id });
  }
);
