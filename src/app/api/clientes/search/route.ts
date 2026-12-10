import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { listRecentClients, searchClientsForPicker } from "@/lib/clients/picker";

// Escolha de cliente da Agenda: sem `q` (ou vazio) devolve os 3 recentes; com
// `q` busca (ate 8, ativos, sem distinguir maiusculas nem acentos). A empresa
// vem da sessao - nunca de parametro.
export const GET = apiRoute({ limit: "read" }, async (request, _context, { business }) => {
  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (q.length === 0) {
    return NextResponse.json({ mode: "recent", clients: await listRecentClients(business.id) });
  }
  return NextResponse.json({ mode: "search", clients: await searchClientsForPicker(business.id, q) });
});
