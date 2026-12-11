import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { rateLimit } from "@/lib/auth/rateLimit";
import { cleanupExpiredAuthDataSafely } from "@/lib/auth/cleanup";
import { getClientIp } from "@/lib/http";
import {
  RESET_TOKEN_DURATION_MS,
  generateResetToken,
  hashResetToken,
} from "@/lib/auth/resetToken";
import { emailService } from "@/lib/email";
import { runAfterResponse } from "@/lib/background";
import { writeAuditLog, emailHash } from "@/lib/audit/record";
import { forgotPasswordSchema, normalizeEmail } from "@/lib/validation/auth";

const RATE_LIMIT = { max: 5, windowMs: 15 * 60 * 1000 }; // 5 tentativas / 15 min por IP+e-mail
// So pelo e-mail (independe do IP, que o cliente controla): evita gerar
// tokens e disparar e-mails em massa para a mesma caixa trocando o header.
const RATE_LIMIT_ACCOUNT = { max: 5, windowMs: 60 * 60 * 1000 }; // 5 / hora por e-mail

const GENERIC_MESSAGE = "Se este e-mail existir, você receberá um link.";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = forgotPasswordSchema.safeParse(body);

  if (!parsed.success) {
    const firstError = parsed.error.issues[0]?.message ?? "Dados inválidos.";
    return NextResponse.json({ error: firstError }, { status: 400 });
  }

  const email = normalizeEmail(parsed.data.email);
  const ip = getClientIp(request);
  const byIpAndEmail = rateLimit(`forgot-password:${ip}:${email}`, RATE_LIMIT.max, RATE_LIMIT.windowMs);
  const byEmail = rateLimit(`forgot-account:${email}`, RATE_LIMIT_ACCOUNT.max, RATE_LIMIT_ACCOUNT.windowMs);

  if (!byIpAndEmail.allowed || !byEmail.allowed) {
    // Mesmo limitado, respondemos a mensagem generica para nao vazar
    // diferenca de comportamento a quem esta tentando enumerar contas.
    return NextResponse.json({ message: GENERIC_MESSAGE });
  }

  // Todo o trabalho (buscar a conta, gerar o token, enviar o e-mail) roda
  // DEPOIS de a resposta sair: assim o tempo de resposta e o mesmo exista a
  // conta ou nao (antes, conta existente demorava mais e revelava quem tem
  // cadastro).
  runAfterResponse(async () => {
    const user = await prisma.user.findUnique({ where: { email } });
    // Registra o PEDIDO exista a conta ou nao (so o hash do e-mail): ajuda a
    // ver tentativas em massa contra e-mails que nao existem.
    await writeAuditLog({
      action: "PASSWORD_RESET_REQUESTED",
      userId: user?.id ?? null,
      request,
      metadata: { emailHash: emailHash(email), accountFound: Boolean(user) },
    });
    if (!user) return;

    const rawToken = generateResetToken();
    const tokenHash = hashResetToken(rawToken);

    // Um link novo invalida os anteriores: so o ultimo funciona.
    await prisma.$transaction([
      prisma.passwordResetToken.deleteMany({ where: { userId: user.id } }),
      prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt: new Date(Date.now() + RESET_TOKEN_DURATION_MS),
        },
      }),
    ]);

    const resetUrl = `${process.env.APP_URL ?? "http://localhost:3000"}/reset-password/${rawToken}`;
    await emailService.sendPasswordResetEmail(user.email, resetUrl);

    // Limpeza oportunista de sessoes/links vencidos de todos os usuarios (so quando o e-mail
    // tem cadastro). Este codigo JA roda depois de a resposta sair (runAfterResponse acima, que
    // usa after()), entao a limpeza e apenas aguardada aqui: chamar after() de dentro de outro
    // after() nao funciona fora do escopo da requisicao, e a limpeza vem por ultimo para nunca
    // atrasar nem impedir o envio do e-mail. Nunca lanca (falha so gera log). Ver
    // src/lib/auth/cleanup.ts.
    await cleanupExpiredAuthDataSafely();
  });

  return NextResponse.json({ message: GENERIC_MESSAGE });
}
