import { NextResponse } from "next/server";
import { destroyUserSession, getCurrentUser } from "@/lib/auth/cookies";
import { recordAudit } from "@/lib/audit/record";

export async function POST(request: Request) {
  // Le o usuario ANTES de destruir a sessao, so para a trilha de auditoria.
  const user = await getCurrentUser();
  await destroyUserSession();
  if (user) recordAudit({ action: "LOGOUT", userId: user.id, request });
  return NextResponse.json({ ok: true });
}
