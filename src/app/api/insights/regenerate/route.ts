import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { generateInsightsForBusiness } from "@/lib/insights/mutations";
import { getInsightsForBusiness } from "@/lib/insights/queries";
import { clockFor } from "@/lib/time/zoned";

// Botao manual de "atualizar" (secao 27 do prompt da Etapa 7) - o UNICO
// caminho que chama IA (withAI: true), incondicionalmente, ignorando o
// fingerprint de cache. Nunca acionado automaticamente pelo GET.
export const POST = apiRoute({ limit: "insightsRegenerate" }, async (_request, _context, { business }) => {
  const clock = clockFor(business);
  await generateInsightsForBusiness(business.id, clock, { withAI: true });
  const insights = await getInsightsForBusiness(business.id, clock);
  return NextResponse.json({ insights });
});
