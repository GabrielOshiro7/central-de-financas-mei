import { afterAll, describe, expect, it, vi } from "vitest";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as forgotPOST } from "@/app/api/auth/forgot-password/route";
import { prisma } from "@/lib/db";
import { emailService } from "@/lib/email";
import { flushBackgroundTasks } from "@/lib/background";

// Seguranca, fase 1: o IP vem do X-Forwarded-For, que o cliente controla
// (src/lib/http.ts). Estes testes trocam o header a cada tentativa - antes, o
// limite era so por IP+e-mail e esse truque o contornava por completo.

function jsonRequest(path: string, body: unknown, ip: string) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify(body),
  });
}

function uniqueEmail(label: string) {
  return `rl-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
}

const createdUserIds: string[] = [];

afterAll(async () => {
  await prisma.passwordResetToken.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
});

describe("rate limit por conta (independente do IP)", () => {
  it("login: trocar o X-Forwarded-For nao contorna o limite por e-mail", async () => {
    const email = uniqueEmail("login");

    // 20 tentativas permitidas, cada uma de um "IP" diferente.
    for (let i = 0; i < 20; i++) {
      const res = await loginPOST(jsonRequest("/api/auth/login", { email, password: "senha-errada" }, `10.0.0.${i}`));
      expect(res.status).toBe(401);
    }

    const blocked = await loginPOST(jsonRequest("/api/auth/login", { email, password: "senha-errada" }, "10.0.1.99"));
    expect(blocked.status).toBe(429);
  }, 60_000);

  it("forgot-password: trocar o X-Forwarded-For nao envia mais que 5 e-mails por hora para o mesmo e-mail", async () => {
    const sent = vi.spyOn(emailService, "sendPasswordResetEmail").mockResolvedValue();
    const email = uniqueEmail("forgot");
    const user = await prisma.user.create({ data: { name: "Rate Limit", email, passwordHash: "x" } });
    createdUserIds.push(user.id);

    for (let i = 0; i < 8; i++) {
      const res = await forgotPOST(jsonRequest("/api/auth/forgot-password", { email }, `10.0.2.${i}`));
      // A resposta e sempre a mesma (nao revela se foi limitado nem se o e-mail existe).
      expect(res.status).toBe(200);
    }
    await flushBackgroundTasks();

    expect(sent).toHaveBeenCalledTimes(5);
    vi.restoreAllMocks();
  });
});
