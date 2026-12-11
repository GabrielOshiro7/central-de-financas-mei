import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { getInsightsForBusiness } from "@/lib/insights/queries";
import { clockFor } from "@/lib/time/zoned";

// Unico caminho de leitura (secao "Decisoes" da Etapa 7): getInsightsForBusiness
// nunca chama IA, mesmo quando precisa regenerar por dado desatualizado -
// esta rota e sempre rapida e nunca toca rede externa.
export const GET = apiRoute({ limit: "read" }, async (_request, _context, { business }) => {
  const insights = await getInsightsForBusiness(business.id, clockFor(business));
  return NextResponse.json({ insights });
});
