import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as resetPOST } from "@/app/api/auth/reset-password/route";
import { POST as forgotPOST } from "@/app/api/auth/forgot-password/route";
import { prisma } from "@/lib/db";
import { emailService } from "@/lib/email";
import { flushBackgroundTasks } from "@/lib/background";
import { hashPassword } from "@/lib/auth/password";
import { generateResetToken, hashResetToken } from "@/lib/auth/resetToken";
import { AUDIT_LOG_RETENTION_MS, cleanupOldAuditLogs } from "@/lib/auth/cleanup";
import { emailHash, recordAudit, writeAuditLog } from "@/lib/audit/record";

// Seguranca, fase 2: trilha de auditoria. Nunca guarda segredo e nunca
// derruba a acao que esta registrando.
const PASSWORD = "SenhaValida123";
const email = `audit-${Date.now()}@example.com`;
let userId: string;

function post(path: string, body: unknown, ip: string) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, "User-Agent": "vitest-agent" },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  userId = (await prisma.user.create({ data: { name: "Audit", email, passwordHash: await hashPassword(PASSWORD) } })).id;
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId }, { userId: null, metadata: { path: ["emailHash"], equals: emailHash(email) } }] } });
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.passwordResetToken.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } }).catch(() => {});
});

describe("log de auditoria", () => {
  it("login com senha errada registra LOGIN_FAILED sem a senha e com o e-mail so em hash", async () => {
    const res = await loginPOST(post("/api/auth/login", { email, password: "SenhaErrada-ultra-secreta-999" }, "10.9.0.1"));
    expect(res.status).toBe(401);
    await flushBackgroundTasks();

    const rows = await prisma.auditLog.findMany({ where: { userId, action: "LOGIN_FAILED" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].ip).toBe("10.9.0.1");
    expect(rows[0].userAgent).toBe("vitest-agent");
    expect(rows[0].metadata).toEqual({ reason: "wrong_password", emailHash: emailHash(email) });

    const dump = JSON.stringify(rows);
    expect(dump).not.toContain("SenhaErrada-ultra-secreta-999");
    expect(dump).not.toContain(email);
  });

  it("login com e-mail inexistente registra so o hash do e-mail, sem usuario", async () => {
    const ghost = `ghost-${Date.now()}@example.com`;
    await loginPOST(post("/api/auth/login", { email: ghost, password: "qualquer-coisa-1" }, "10.9.0.2"));
    await flushBackgroundTasks();

    const row = await prisma.auditLog.findFirstOrThrow({
      where: { action: "LOGIN_FAILED", metadata: { path: ["emailHash"], equals: emailHash(ghost) } },
    });
    expect(row.userId).toBeNull();
    expect(JSON.stringify(row)).not.toContain(ghost);
    await prisma.auditLog.delete({ where: { id: row.id } });
  });

  it("login correto registra LOGIN_SUCCESS", async () => {
    // cookies() so existe dentro de uma requisicao do Next; o caminho de sucesso e
    // coberto no E2E. Aqui conferimos que o registro direto grava a acao.
    await writeAuditLog({ action: "LOGIN_SUCCESS", userId, metadata: { rememberMe: false } });
    expect(await prisma.auditLog.count({ where: { userId, action: "LOGIN_SUCCESS" } })).toBe(1);
  });

  it("pedido de reset registra PASSWORD_RESET_REQUESTED e a conclusao registra PASSWORD_RESET_COMPLETED", async () => {
    vi.spyOn(emailService, "sendPasswordResetEmail").mockResolvedValue();
    await forgotPOST(post("/api/auth/forgot-password", { email }, "10.9.0.3"));
    await flushBackgroundTasks();
    vi.restoreAllMocks();
    expect(await prisma.auditLog.count({ where: { userId, action: "PASSWORD_RESET_REQUESTED" } })).toBe(1);

    const raw = generateResetToken();
    await prisma.passwordResetToken.deleteMany({ where: { userId } });
    await prisma.passwordResetToken.create({
      data: { userId, tokenHash: hashResetToken(raw), expiresAt: new Date(Date.now() + 60_000) },
    });
    const res = await resetPOST(post("/api/auth/reset-password", { token: raw, password: "NovaSenhaValida123", confirmPassword: "NovaSenhaValida123" }, "10.9.0.4"));
    expect(res.status).toBe(200);
    await flushBackgroundTasks();

    const completed = await prisma.auditLog.findMany({ where: { userId, action: "PASSWORD_RESET_COMPLETED" } });
    expect(completed).toHaveLength(1);
    const dump = JSON.stringify(await prisma.auditLog.findMany({ where: { userId } }));
    expect(dump).not.toContain(raw);
    expect(dump).not.toContain("NovaSenhaValida123");
  }, 30_000);

  it("descarta do metadata qualquer chave com cara de segredo", async () => {
    await writeAuditLog({
      action: "PROFILE_UPDATED",
      userId,
      metadata: { fields: ["name"], password: "x", resetToken: "y", Authorization: "z", senhaAtual: "w" },
    });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { userId, action: "PROFILE_UPDATED" } });
    expect(row.metadata).toEqual({ fields: ["name"] });
  });

  it("falha ao gravar a auditoria nunca lanca nem derruba a acao", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma.auditLog, "create").mockRejectedValue(new Error("banco fora"));

    await expect(writeAuditLog({ action: "LOGOUT", userId })).resolves.toBeUndefined();
    expect(() => recordAudit({ action: "LOGOUT", userId })).not.toThrow();
    await flushBackgroundTasks();

    expect(error).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("a limpeza apaga registros com mais de 1 ano e mantem os recentes", async () => {
    const now = new Date();
    const old = await prisma.auditLog.create({
      data: { action: "LOGOUT", userId, createdAt: new Date(now.getTime() - AUDIT_LOG_RETENTION_MS - 60_000) },
    });
    const recent = await prisma.auditLog.create({ data: { action: "LOGOUT", userId } });

    const removed = await cleanupOldAuditLogs(now);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(await prisma.auditLog.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.auditLog.findUnique({ where: { id: recent.id } })).not.toBeNull();
  });
});
