import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUserWithSession } from "@/lib/auth/cookies";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { invalidateOtherSessions } from "@/lib/auth/session";
import { rateLimit } from "@/lib/auth/rateLimit";
import { recordAudit } from "@/lib/audit/record";
import { changePasswordSchema } from "@/lib/validation/auth";

// Sem limite, quem estivesse com uma sessao roubada poderia testar a senha
// atual a vontade por aqui. Chave pelo usuario, nao pelo IP (ver reauth).
const RATE_LIMIT = { max: 5, windowMs: 15 * 60 * 1000 };

export async function POST(request: Request) {
  const current = await getCurrentUserWithSession();
  if (!current) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  const { allowed } = rateLimit(`change-password:${current.user.id}`, RATE_LIMIT.max, RATE_LIMIT.windowMs);
  if (!allowed) {
    return NextResponse.json(
      { error: "Muitas tentativas. Tente novamente em alguns minutos." },
      { status: 429 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const user = await prisma.user.findUnique({ where: { id: current.user.id } });
  if (!user) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  const validCurrentPassword = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
  if (!validCurrentPassword) {
    recordAudit({ action: "REAUTH_FAILED", userId: user.id, request, metadata: { context: "change_password" } });
    return NextResponse.json({ error: "Senha atual incorreta." }, { status: 400 });
  }

  const passwordHash = await hashPassword(parsed.data.newPassword);

  // A senha nova e o desafio de login em duas etapas aberto com a senha ANTIGA saem juntos (como no
  // reset-password): quem so tinha a senha velha nao conclui o login com um codigo depois da troca.
  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { passwordHash },
    }),
    prisma.loginChallenge.deleteMany({ where: { userId: user.id } }),
  ]);

  await invalidateOtherSessions(user.id, current.sessionId);
  recordAudit({ action: "PASSWORD_CHANGED", userId: user.id, request });

  return NextResponse.json({ message: "Senha alterada com sucesso." });
}
