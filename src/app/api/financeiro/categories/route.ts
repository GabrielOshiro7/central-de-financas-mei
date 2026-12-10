import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { categoryCreateSchema } from "@/lib/finance/schema";
import { createCustomCategory } from "@/lib/finance/categories";

export const POST = apiRoute({ limit: "write" }, async (request, _context, { business }) => {
  const body = await request.json().catch(() => null);
  const parsed = categoryCreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const result = await createCustomCategory(business.id, parsed.data.type, parsed.data.name);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json({ category: result.category }, { status: 201 });
});
