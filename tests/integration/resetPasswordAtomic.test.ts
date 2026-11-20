import { afterAll, describe, expect, it, vi } from "vitest";
import { POST as resetPOST } from "@/app/api/auth/reset-password/route";
import { POST as forgotPOST } from "@/app/api/auth/forgot-password/route";
import { prisma } from "@/lib/db";
import { emailService } from "@/lib/email";
import { flushBackgroundTasks } from "@/lib/background";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { generateResetToken, hashResetToken } from "@/lib/auth/resetToken";
import { createSession } from "@/lib/auth/session";

// Seguranca, fase 2: uso do token de reset atomico + um link novo invalida os
// anteriores.
const userIds: string[] = [];
let counter = 0;

async function newUser() {
  const email = `reset-atomic-${Date.now()}-${counter++}@example.com`;
  const user = await prisma.user.create({
    data: { name: "Reset Atomico", email, passwordHash: await hashPassword("SenhaOriginal123") },
  });
  userIds.push(user.id);
  return user;
}

function resetRequest(token: string, password: string, ip: string) {
  return new Request("http://localhost/api/auth/reset-password", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify({ token, password, confirmPassword: password }),
  });
}

afterAll(async () => {
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.passwordResetToken.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("reset de senha", () => {
  it("duas requisicoes simultaneas com o mesmo token: so uma vence", async () => {
    const user = await newUser();
    const raw = generateResetToken();
    await prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashResetToken(raw), expiresAt: new Date(Date.now() + 60_000) },
    });

    const [a, b] = await Promise.all([
      resetPOST(resetRequest(raw, "SenhaNovaDoAtacante1", "10.1.0.1")),
      resetPOST(resetRequest(raw, "SenhaNovaDoDono2222", "10.1.0.2")),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 400]);

    // A senha final e a da requisicao que venceu - nunca uma mistura.
    const winnerPassword = a.status === 200 ? "SenhaNovaDoAtacante1" : "SenhaNovaDoDono2222";
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await verifyPassword(winnerPassword, after.passwordHash)).toBe(true);
  }, 30_000);

  it("derruba todas as sessoes e o mesmo token nao funciona uma segunda vez", async () => {
    const user = await newUser();
    await createSession(user.id, false);
    await createSession(user.id, true);
    const raw = generateResetToken();
    await prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashResetToken(raw), expiresAt: new Date(Date.now() + 60_000) },
    });

    expect((await resetPOST(resetRequest(raw, "SenhaNovaValida123", "10.1.1.1"))).status).toBe(200);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    expect((await resetPOST(resetRequest(raw, "OutraSenhaValida123", "10.1.1.2"))).status).toBe(400);
  }, 30_000);

  it("pedir um link novo invalida os anteriores", async () => {
    const user = await newUser();
    const links: string[] = [];
    vi.spyOn(emailService, "sendPasswordResetEmail").mockImplementation(async (_to, url) => {
      links.push(url);
    });

    const ask = async (ip: string) => {
      await forgotPOST(
        new Request("http://localhost/api/auth/forgot-password", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
          body: JSON.stringify({ email: user.email }),
        })
      );
      await flushBackgroundTasks();
    };
    await ask("10.1.2.1");
    await ask("10.1.2.2");
    vi.restoreAllMocks();

    expect(links).toHaveLength(2);
    const tokenOf = (url: string) => url.split("/").pop()!;
    expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(1);
    expect((await resetPOST(resetRequest(tokenOf(links[0]), "SenhaNovaValida123", "10.1.2.3"))).status).toBe(400);
    expect((await resetPOST(resetRequest(tokenOf(links[1]), "SenhaNovaValida123", "10.1.2.4"))).status).toBe(200);
  }, 30_000);
});
