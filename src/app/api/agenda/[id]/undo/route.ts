import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { undoCompletionSchema } from "@/lib/agenda/schema";
import { undoAppointmentCompletion } from "@/lib/agenda/undoCompletion";

// Desfazer a conclusao de um atendimento (Agenda A4), DAY ou TIMED - estorna
// o dinheiro recebido e cancela a venda na mesma transacao (ver
// undoAppointmentCompletion). Repetir a chamada nao estorna de novo: devolve
// 400 com "Esta conclusão já foi desfeita."
export const POST = apiRoute(
  { limit: "write" },
  async (request, context: RouteContext<"/api/agenda/[id]/undo">, { business }) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null);
    const parsed = undoCompletionSchema().safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, { status: 400 });
    }

    const result = await undoAppointmentCompletion(business.id, id, parsed.data.to);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json(result.value);
  }
);
