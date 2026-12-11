import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { rateLimit } from "@/lib/auth/rateLimit";
import { getClientIp } from "@/lib/http";
import { hashResetToken } from "@/lib/auth/resetToken";
import { recordAudit } from "@/lib/audit/record";
import { resetPasswordSchema } from "@/lib/validation/auth";

const RATE_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 }; // 10 tentativas / 15 min por IP

const GENERIC_ERROR = "Link inválido ou expirado.";

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const { allowed } = rateLimit(`reset-password:${ip}`, RATE_LIMIT.max, RATE_LIMIT.windowMs);

  if (!allowed) {
    return NextResponse.json(
      { error: "Muitas tentativas. Tente novamente em alguns minutos." },
      { status: 429 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = resetPasswordSchema.safeParse(body);

  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message ?? "Dados inválidos.";
    return NextResponse.json({ error: firstError }, { status: 400 });
  }

  const { token, password } = parsed.data;
  const tokenHash = hashResetToken(token);

  // O hash roda ANTES de olhar o token: um token invalido paga o mesmo custo
  // de bcrypt que um valido (sem diferenca de tempo) e a transacao abaixo fica
  // curta.
  const passwordHash = await hashPassword(password);
  const now = new Date();

  // Uso do token ATOMICO: o updateMany condicional "reivindica" o token
  // (usedAt null, nao expirado) e so uma das requisicoes concorrentes com o
  // mesmo token ve count === 1. Antes era findUnique + checagem + update: duas
  // requisicoes simultaneas passavam as duas. Trocar a senha, apagar os outros
  // tokens e derrubar TODAS as sessoes (a senha antiga pode estar
  // comprometida) acontece na mesma transacao - nada fica pela metade.
  const redeemedUserId = await prisma.$transaction(async (tx) => {
    const claimed = await tx.passwordResetToken.updateMany({
      where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) return null;

    const resetToken = await tx.passwordResetToken.findUniqueOrThrow({ where: { tokenHash } });
    await tx.user.update({ where: { id: resetToken.userId }, data: { passwordHash } });
    await tx.passwordResetToken.deleteMany({ where: { userId: resetToken.userId, id: { not: resetToken.id } } });
    await tx.session.deleteMany({ where: { userId: resetToken.userId } });
    // Login em duas etapas aberto com a senha ANTIGA (2FA): nao pode seguir valendo depois da troca.
    await tx.loginChallenge.deleteMany({ where: { userId: resetToken.userId } });
    return resetToken.userId;
  });

  if (!redeemedUserId) {
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
  }

  recordAudit({ action: "PASSWORD_RESET_COMPLETED", userId: redeemedUserId, request });

  return NextResponse.json({
    message: "Senha redefinida com sucesso. Faça login com a nova senha.",
  });
}
