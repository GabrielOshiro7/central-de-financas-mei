import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { productSchema } from "@/lib/products/schema";
import { createProduct } from "@/lib/products/mutations";

// So POST - sem GET/list dedicado (a listagem para o autocomplete de item de
// venda acontece server-side via listVisibleProducts, mesmo padrao de
// categorias). Criacao inline a partir do formulario de venda.
export const POST = apiRoute({ limit: "write" }, async (request, _context, { business }) => {
  const body = await request.json().catch(() => null);
  const parsed = productSchema(business.currency).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
  }

  const result = await createProduct(business.id, parsed.data);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json({ id: result.value.id }, { status: 201 });
});
