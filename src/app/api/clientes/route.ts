import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { clientSchema } from "@/lib/clients/schema";
import { createClient } from "@/lib/clients/mutations";

export const POST = apiRoute({ limit: "write" }, async (request, _context, { business }) => {
  const body = await request.json().catch(() => null);
  const parsed = clientSchema().safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  }

  const result = await createClient(business.id, parsed.data);
  if (!result.ok) {
    // `field` (telefone/whatsapp recusado): o formulario mostra a mensagem junto do campo.
    return NextResponse.json({ error: result.error, field: result.field }, { status: 400 });
  }

  return NextResponse.json({ id: result.value.id }, { status: 201 });
});
