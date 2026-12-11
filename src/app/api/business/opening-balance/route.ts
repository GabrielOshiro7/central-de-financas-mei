import { NextResponse } from "next/server";
import { isDateKey } from "@/lib/time/zoned";
import { apiRoute } from "@/lib/api/route";
import { openingBalanceSchema } from "@/lib/finance/cash/schema";
import { updateOpeningBalance } from "@/lib/finance/cash/mutations";

// Endpoint dedicado (Etapa 5.1), separado de PATCH /api/business - saldo
// inicial e um conceito proprio (posicao de caixa), nao um campo de perfil
// da empresa, mesmo vivendo na mesma tabela/formulario visual.
export const PATCH = apiRoute({ limit: "write" }, async (request, _context, { user, business }) => {
  const body = await request.json().catch(() => null);
  const parsed = openingBalanceSchema(business.currency).safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const result = await updateOpeningBalance(user.id, {
    openingBalance: parsed.data.openingBalance,
    openingBalanceOn: isDateKey(parsed.data.openingBalanceDate)
      ? parsed.data.openingBalanceDate
      : new Date(parsed.data.openingBalanceDate),
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 404 });
  }

  return NextResponse.json({ id: result.business.id });
});
