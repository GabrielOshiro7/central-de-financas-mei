import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { flushBackgroundTasks } from "@/lib/background";
import { isEncryptedField, decryptField } from "@/lib/crypto/fieldCrypto";
import { generateTotpCode, totpStepAt } from "@/lib/auth/totp";
import { MAX_CHALLENGE_ATTEMPTS, createLoginChallenge } from "@/lib/auth/twoFactor";
import { generateResetToken, hashResetToken } from "@/lib/auth/resetToken";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as login2faPOST } from "@/app/api/auth/login/2fa/route";
import { POST as resetPOST } from "@/app/api/auth/reset-password/route";
import { GET as statusGET } from "@/app/api/account/2fa/route";
import { POST as setupPOST } from "@/app/api/account/2fa/setup/route";
import { POST as enablePOST } from "@/app/api/account/2fa/enable/route";
import { POST as disablePOST } from "@/app/api/account/2fa/disable/route";
import { POST as recoveryPOST } from "@/app/api/account/2fa/recovery-codes/route";

// Seguranca, fase 3: 2FA por app autenticador. As rotas sao chamadas direto (sem HTTP); o que usa
// next/headers (createUserSession e a leitura da sessao) e simulado, o resto e real (banco, cifra,
// TOTP, rate limit, auditoria).
const mocks = vi.hoisted(() => ({
  createUserSession: vi.fn(),
  getCurrentUser: vi.fn(),
  getCurrentUserWithSession: vi.fn(),
}));
vi.mock("@/lib/auth/cookies", () => mocks);

// after() so existe dentro de uma requisicao do Next: aqui roda a tarefa na hora e guarda a promessa
// para o teste esperar (a auditoria e a limpeza usam after()).
const afterPromises = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    afterPromises.list.push(Promise.resolve().then(task).catch(() => {}));
  },
}));
async function settle() {
  await Promise.all(afterPromises.list.splice(0));
  await flushBackgroundTasks();
}

const PASSWORD = "SenhaValida123";
let passwordHash: string;
const userIds: string[] = [];
let seq = 0;
let ipSeq = 0;
const nextIp = () => `10.77.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

async function newUser() {
  seq += 1;
  passwordHash ??= await hashPassword(PASSWORD);
  const user = await prisma.user.create({
    data: { name: "Teste 2FA", email: `twofa-${Date.now()}-${seq}@example.com`, passwordHash },
  });
  userIds.push(user.id);
  return user;
}

function json(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": nextIp(), "User-Agent": "vitest-agent", ...headers },
    body: JSON.stringify(body),
  });
}

function cookieValue(response: Response, name: string): string | null {
  for (const header of response.headers.getSetCookie()) {
    const [pair] = header.split(";");
    const index = pair.indexOf("=");
    if (pair.slice(0, index) === name) return pair.slice(index + 1) || null;
  }
  return null;
}

// Simula a sessao do navegador para as rotas de gestao: sessao real no banco, reautenticada ou nao.
async function actAs(userId: string, elevated: boolean) {
  const { token } = await createSession(userId, false);
  const sessionId = crypto.createHash("sha256").update(token).digest("hex");
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const current = { user, sessionId, elevatedUntil: elevated ? new Date(Date.now() + 5 * 60_000) : null };
  mocks.getCurrentUser.mockResolvedValue(user);
  mocks.getCurrentUserWithSession.mockResolvedValue(current);
  return { sessionId };
}

const currentCode = (secret: string, offset = 0) => generateTotpCode(secret, totpStepAt(Date.now()) + offset);

// Liga o 2FA pelas rotas e devolve o que importa.
async function userWith2fa() {
  const user = await newUser();
  const { sessionId } = await actAs(user.id, true);
  const setup = await (await setupPOST(json("/api/account/2fa/setup", {}), undefined)).json();
  const enableRes = await enablePOST(json("/api/account/2fa/enable", { code: currentCode(setup.secret) }), undefined);
  expect(enableRes.status).toBe(200);
  const { recoveryCodes } = await enableRes.json();
  return { user, sessionId, secret: setup.secret as string, recoveryCodes: recoveryCodes as string[] };
}

// Primeira etapa do login; devolve o valor do cookie do desafio.
async function passwordStep(email: string, rememberMe = false) {
  const res = await loginPOST(json("/api/auth/login", { email, password: PASSWORD, rememberMe }));
  return { res, token: cookieValue(res, "login_2fa") };
}

function secondStep(token: string | null, body: unknown) {
  return login2faPOST(json("/api/auth/login/2fa", body, token ? { cookie: `login_2fa=${token}` } : {}));
}

beforeEach(() => {
  mocks.createUserSession.mockReset();
  mocks.createUserSession.mockResolvedValue(new Date());
  mocks.getCurrentUser.mockReset();
  mocks.getCurrentUserWithSession.mockReset();
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.passwordResetToken.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("login sem 2FA: igual a antes", () => {
  it("cria a sessao, responde o usuario e nao cria desafio nem cookie de 2FA", async () => {
    const user = await newUser();
    const { res, token } = await passwordStep(user.email, true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: user.id, name: user.name, email: user.email }, theme: null });
    expect(mocks.createUserSession).toHaveBeenCalledWith(user.id, true);
    expect(token).toBeNull();
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(0);
    await settle();
    expect(await prisma.auditLog.count({ where: { userId: user.id, action: "LOGIN_SUCCESS" } })).toBe(1);
  });

  it("a 2a etapa sem desafio recusa (nao e atalho para entrar sem senha)", async () => {
    const user = await newUser();
    const res = await secondStep(null, { code: "123456" });
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("CHALLENGE_EXPIRED");
    expect(mocks.createUserSession).not.toHaveBeenCalled();
    expect(user.twoFactorEnabledAt).toBeNull();
  });
});

describe("login com 2FA", () => {
  it("senha certa: nao cria sessao, pede o codigo e grava so o hash do desafio", async () => {
    const { user } = await userWith2fa();
    const { res, token } = await passwordStep(user.email, true);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ twoFactorRequired: true });
    expect(mocks.createUserSession).not.toHaveBeenCalled();
    expect(token).toBeTruthy();

    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith("login_2fa="));
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).toMatch(/Max-Age=300/i);
    expect(setCookie).toMatch(/Path=\/api\/auth\/login/);

    const rows = await prisma.loginChallenge.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(crypto.createHash("sha256").update(token as string).digest("hex"));
    expect(rows[0].tokenHash).not.toBe(token);
    expect(rows[0].rememberMe).toBe(true);
    expect(rows[0].attempts).toBe(0);
    const ttl = rows[0].expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(4 * 60_000);
    expect(ttl).toBeLessThanOrEqual(5 * 60_000);
  });

  it("senha errada de quem tem 2FA: mesma resposta generica de sempre, sem desafio", async () => {
    const { user } = await userWith2fa();
    const res = await loginPOST(json("/api/auth/login", { email: user.email, password: "SenhaErrada999" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "E-mail ou senha incorretos." });
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(0);
  });

  it("codigo certo: cria a sessao (com o rememberMe do desafio), apaga o desafio e limpa o cookie", async () => {
    const { user, secret } = await userWith2fa();
    const { token } = await passwordStep(user.email, true);

    const res = await secondStep(token, { code: currentCode(secret, 1) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: user.id, name: user.name, email: user.email }, theme: null });
    expect(mocks.createUserSession).toHaveBeenCalledTimes(1);
    expect(mocks.createUserSession).toHaveBeenCalledWith(user.id, true);
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(0);
    expect(res.headers.getSetCookie().find((c) => c.startsWith("login_2fa="))).toMatch(/Max-Age=0/);

    await settle();
    const audit = await prisma.auditLog.findFirst({ where: { userId: user.id, action: "LOGIN_SUCCESS" } });
    expect(audit?.metadata).toEqual({ rememberMe: true, twoFactor: "totp" });
  });

  it("o desafio e de uso unico: repetir o mesmo cookie depois do sucesso falha", async () => {
    const { user, secret } = await userWith2fa();
    const { token } = await passwordStep(user.email);
    expect((await secondStep(token, { code: currentCode(secret, 1) })).status).toBe(200);
    const again = await secondStep(token, { code: currentCode(secret, 1) });
    expect(again.status).toBe(401);
    expect((await again.json()).code).toBe("CHALLENGE_EXPIRED");
    expect(mocks.createUserSession).toHaveBeenCalledTimes(1);
  });

  it("codigo errado conta tentativa; a 5a errada mata o desafio e a 6a, mesmo certa, e recusada", async () => {
    const { user, secret } = await userWith2fa();
    const { token } = await passwordStep(user.email);

    for (let attempt = 1; attempt < MAX_CHALLENGE_ATTEMPTS; attempt += 1) {
      const res = await secondStep(token, { code: "000000" });
      expect(res.status).toBe(401);
      expect((await res.json()).code).toBe("INVALID_CODE");
      expect((await prisma.loginChallenge.findFirstOrThrow({ where: { userId: user.id } })).attempts).toBe(attempt);
    }

    const fifth = await secondStep(token, { code: "000000" });
    expect((await fifth.json()).code).toBe("TOO_MANY_ATTEMPTS");
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(0);

    const sixth = await secondStep(token, { code: currentCode(secret, 1) });
    expect(sixth.status).toBe(401);
    expect((await sixth.json()).code).toBe("CHALLENGE_EXPIRED");
    expect(mocks.createUserSession).not.toHaveBeenCalled();

    await settle();
    const failures = await prisma.auditLog.findMany({ where: { userId: user.id, action: "TWO_FACTOR_FAILED" } });
    expect(failures).toHaveLength(MAX_CHALLENGE_ATTEMPTS);
    expect(failures.every((row) => JSON.stringify(row.metadata).includes("000000") === false)).toBe(true);
  });

  it("replay: o mesmo codigo (e um passo anterior ao usado) nao vale duas vezes", async () => {
    const { user, secret } = await userWith2fa();
    const code = currentCode(secret, 1);

    const first = await passwordStep(user.email);
    expect((await secondStep(first.token, { code })).status).toBe(200);

    const second = await passwordStep(user.email);
    const replay = await secondStep(second.token, { code });
    expect(replay.status).toBe(401);
    expect((await replay.json()).code).toBe("INVALID_CODE");

    const older = await secondStep(second.token, { code: currentCode(secret, 0) });
    expect(older.status).toBe(401);
    expect(mocks.createUserSession).toHaveBeenCalledTimes(1);
  });

  it("dois pedidos simultaneos com o mesmo codigo e o mesmo desafio: so um entra", async () => {
    const { user, secret } = await userWith2fa();
    const { token } = await passwordStep(user.email);
    const code = currentCode(secret, 1);
    const results = await Promise.all([secondStep(token, { code }), secondStep(token, { code })]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(mocks.createUserSession).toHaveBeenCalledTimes(1);
  });

  it("desafio vencido (e cookie sem desafio no banco) e recusado", async () => {
    const { user, secret } = await userWith2fa();
    const { token } = await passwordStep(user.email);
    await prisma.loginChallenge.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    const res = await secondStep(token, { code: currentCode(secret, 1) });
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("CHALLENGE_EXPIRED");
    expect(mocks.createUserSession).not.toHaveBeenCalled();

    const forged = await secondStep(crypto.randomBytes(32).toString("base64url"), { code: currentCode(secret, 1) });
    expect((await forged.json()).code).toBe("CHALLENGE_EXPIRED");
  });

  it("codigo de recuperacao: entra uma vez; o mesmo codigo nao serve de novo", async () => {
    const { user, recoveryCodes } = await userWith2fa();
    const code = recoveryCodes[0];

    const first = await passwordStep(user.email);
    const ok = await secondStep(first.token, { recoveryCode: code.toLowerCase().replace(/-/g, " ") });
    expect(ok.status).toBe(200);
    expect(mocks.createUserSession).toHaveBeenCalledTimes(1);

    const second = await passwordStep(user.email);
    const reused = await secondStep(second.token, { recoveryCode: code });
    expect(reused.status).toBe(401);
    expect((await reused.json()).code).toBe("INVALID_CODE");

    // Os outros 9 continuam valendo.
    const other = await secondStep(second.token, { recoveryCode: recoveryCodes[1] });
    expect(other.status).toBe(200);

    await settle();
    const used = await prisma.auditLog.findMany({ where: { userId: user.id, action: "RECOVERY_CODE_USED" }, orderBy: { createdAt: "asc" } });
    expect(used.map((row) => row.metadata)).toEqual([{ remaining: 9 }, { remaining: 8 }]);
    const dump = JSON.stringify(await prisma.auditLog.findMany({ where: { userId: user.id } }));
    for (const c of recoveryCodes) expect(dump).not.toContain(c.replace(/-/g, ""));
  });

  it("corpo invalido (nem code nem recoveryCode, ou os dois) e 400", async () => {
    const { user } = await userWith2fa();
    const { token } = await passwordStep(user.email);
    expect((await secondStep(token, {})).status).toBe(400);
    expect((await secondStep(token, { code: "123456", recoveryCode: "AAAA-BBBB-CCCC-DDDD" })).status).toBe(400);
    expect((await secondStep(token, { code: "1".repeat(500) })).status).toBe(400);
  });

  it("limite por usuario (sem IP): mudar o IP a cada tentativa nao ajuda", async () => {
    const { user } = await userWith2fa();
    let limited = 0;
    for (let i = 0; i < 14; i += 1) {
      const { token } = await passwordStep(user.email);
      const res = await secondStep(token, { code: "000000" });
      if (res.status === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it("reset de senha NAO desliga o 2FA, mas mata o desafio de login aberto com a senha antiga", async () => {
    const { user } = await userWith2fa();
    const { token } = await passwordStep(user.email);
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(1);
    const raw = generateResetToken();
    await prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashResetToken(raw), expiresAt: new Date(Date.now() + 60_000) },
    });
    const res = await resetPOST(json("/api/auth/reset-password", { token: raw, password: "NovaSenhaValida456", confirmPassword: "NovaSenhaValida456" }));
    expect(res.status).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.twoFactorEnabledAt).not.toBeNull();
    expect(after.totpSecret).not.toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(10);
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(0);
    expect((await secondStep(token, { code: "000000" })).status).toBe(401);
  });
});

describe("gestao do 2FA", () => {
  it("setup, enable, disable e recovery-codes exigem sessao reautenticada; o status nao", async () => {
    const user = await newUser();
    await actAs(user.id, false);
    const calls: Array<[string, Promise<Response>]> = [
      ["setup", Promise.resolve(setupPOST(json("/api/account/2fa/setup", {}), undefined))],
      ["enable", Promise.resolve(enablePOST(json("/api/account/2fa/enable", { code: "123456" }), undefined))],
      ["disable", Promise.resolve(disablePOST(json("/api/account/2fa/disable", {}), undefined))],
      ["recovery", Promise.resolve(recoveryPOST(json("/api/account/2fa/recovery-codes", {}), undefined))],
    ];
    for (const [name, promise] of calls) {
      const res = await promise;
      expect(res.status, name).toBe(403);
      expect(await res.json(), name).toEqual({ error: "REAUTH_REQUIRED" });
    }
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).totpPendingSecret).toBeNull();

    const status = await statusGET(new Request("http://localhost/api/account/2fa"), undefined);
    expect(status.status).toBe(200);
  });

  it("sem login: 401", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    mocks.getCurrentUserWithSession.mockResolvedValue(null);
    expect((await setupPOST(json("/api/account/2fa/setup", {}), undefined)).status).toBe(401);
    expect((await statusGET(new Request("http://localhost/api/account/2fa"), undefined)).status).toBe(401);
  });

  it("fluxo completo: setup, enable, recovery-codes, disable; segredo sempre cifrado e nunca logado", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    try {
      const user = await newUser();
      const { sessionId } = await actAs(user.id, true);
      const other = await createSession(user.id, false);

      const idle = await (await statusGET(new Request("http://localhost/api/account/2fa"), undefined)).json();
      expect(idle).toEqual({ enabled: false, enabledAt: null, setupPending: false, recoveryCodesRemaining: 0 });

      // setup: devolve a URI e o segredo; no banco o pendente esta cifrado.
      const setupRes = await setupPOST(json("/api/account/2fa/setup", {}), undefined);
      expect(setupRes.status).toBe(200);
      const setup = await setupRes.json();
      expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(setup.otpauthUri).toContain(`secret=${setup.secret}`);
      expect(setup.otpauthUri).toContain(encodeURIComponent(user.email));
      let row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row.totpPendingSecret).not.toBeNull();
      expect(isEncryptedField(row.totpPendingSecret as string)).toBe(true);
      expect(row.totpPendingSecret).not.toContain(setup.secret);
      expect(decryptField(row.totpPendingSecret as string, "user.totpPendingSecret")).toBe(setup.secret);
      expect(row.twoFactorEnabledAt).toBeNull();
      expect((await (await statusGET(new Request("http://localhost/api/account/2fa"), undefined)).json()).setupPending).toBe(true);

      // enable com codigo errado: 400 e continua desligado.
      const wrong = await enablePOST(json("/api/account/2fa/enable", { code: "000000" }), undefined);
      expect(wrong.status).toBe(400);
      expect((await wrong.json()).code).toBe("INVALID_CODE");
      expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt).toBeNull();

      // enable certo: liga, devolve 10 codigos, derruba as outras sessoes e mantem a atual.
      const enableRes = await enablePOST(json("/api/account/2fa/enable", { code: currentCode(setup.secret) }), undefined);
      expect(enableRes.status).toBe(200);
      expect(enableRes.headers.get("cache-control")).toBe("no-store");
      const { recoveryCodes } = await enableRes.json();
      expect(recoveryCodes).toHaveLength(10);
      expect(await prisma.session.count({ where: { id: sessionId } })).toBe(1);
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);
      expect(other.token).toBeTruthy();

      row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(row.twoFactorEnabledAt).not.toBeNull();
      expect(row.totpPendingSecret).toBeNull();
      expect(isEncryptedField(row.totpSecret as string)).toBe(true);
      expect(row.totpSecret).not.toContain(setup.secret);
      expect(decryptField(row.totpSecret as string, "user.totpSecret")).toBe(setup.secret);
      expect(row.totpLastUsedStep).toBeGreaterThanOrEqual(totpStepAt(Date.now()) - 1);

      // Os codigos de recuperacao existem so como SHA-256.
      const stored = await prisma.recoveryCode.findMany({ where: { userId: user.id } });
      expect(stored).toHaveLength(10);
      for (const code of recoveryCodes as string[]) {
        const normalized = code.replace(/-/g, "");
        const hash = crypto.createHash("sha256").update(normalized).digest("hex");
        expect(stored.some((s) => s.codeHash === hash)).toBe(true);
        expect(JSON.stringify(stored)).not.toContain(normalized);
      }

      // O codigo usado para ligar nao serve para logar logo depois (anti-replay).
      const login = await passwordStep(user.email);
      const replay = await secondStep(login.token, { code: currentCode(setup.secret) });
      expect(replay.status).toBe(401);

      const status = await (await statusGET(new Request("http://localhost/api/account/2fa"), undefined)).json();
      expect(status).toMatchObject({ enabled: true, setupPending: false, recoveryCodesRemaining: 10 });
      expect(typeof status.enabledAt).toBe("string");

      // setup de novo com o 2FA ligado: 409 e o segredo nao muda.
      const again = await setupPOST(json("/api/account/2fa/setup", {}), undefined);
      expect(again.status).toBe(409);
      expect((await again.json()).code).toBe("ALREADY_ENABLED");
      expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).totpSecret).toBe(row.totpSecret);

      // regenerar: lote novo, o antigo deixa de valer.
      const regen = await recoveryPOST(json("/api/account/2fa/recovery-codes", {}), undefined);
      expect(regen.status).toBe(200);
      const fresh = (await regen.json()).recoveryCodes as string[];
      expect(fresh).toHaveLength(10);
      expect(fresh.some((c) => (recoveryCodes as string[]).includes(c))).toBe(false);
      const old = await passwordStep(user.email);
      expect((await secondStep(old.token, { recoveryCode: recoveryCodes[0] })).status).toBe(401);
      const newer = await passwordStep(user.email);
      expect((await secondStep(newer.token, { recoveryCode: fresh[0] })).status).toBe(200);

      // disable: apaga tudo; repetir da 409; o login volta a ser so com a senha.
      expect((await disablePOST(json("/api/account/2fa/disable", {}), undefined)).status).toBe(200);
      row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect([row.twoFactorEnabledAt, row.totpSecret, row.totpPendingSecret, row.totpLastUsedStep]).toEqual([null, null, null, null]);
      expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(0);
      const repeated = await disablePOST(json("/api/account/2fa/disable", {}), undefined);
      expect(repeated.status).toBe(409);
      expect((await repeated.json()).code).toBe("NOT_ENABLED");
      expect((await recoveryPOST(json("/api/account/2fa/recovery-codes", {}), undefined)).status).toBe(409);
      mocks.createUserSession.mockClear();
      const plain = await passwordStep(user.email);
      expect(await plain.res.json()).toMatchObject({ user: { id: user.id } });
      expect(mocks.createUserSession).toHaveBeenCalledTimes(1);

      // Auditoria: eventos certos, sem segredo nem codigos.
      await settle();
      const audit = await prisma.auditLog.findMany({ where: { userId: user.id } });
      const actions = audit.map((row) => row.action);
      for (const action of ["TWO_FACTOR_ENABLED", "TWO_FACTOR_DISABLED", "TWO_FACTOR_FAILED", "RECOVERY_CODES_REGENERATED", "RECOVERY_CODE_USED"]) {
        expect(actions, action).toContain(action);
      }

      // Nada sensivel em log nenhum, no banco de auditoria nem no registro do usuario.
      const everything = JSON.stringify([
        audit,
        logs.flatMap((spy) => spy.mock.calls),
        await prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      ]);
      expect(everything).not.toContain(setup.secret);
      for (const code of [...(recoveryCodes as string[]), ...fresh]) {
        expect(everything).not.toContain(code);
        expect(everything).not.toContain(code.replace(/-/g, ""));
      }
    } finally {
      logs.forEach((spy) => spy.mockRestore());
    }
  }, 30_000);

  it("enable sem setup: 409 SETUP_NOT_STARTED", async () => {
    const user = await newUser();
    await actAs(user.id, true);
    const res = await enablePOST(json("/api/account/2fa/enable", { code: "123456" }), undefined);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("SETUP_NOT_STARTED");
  });

  it("um segredo pendente copiado para totp_secret nao decifra (contexto diferente)", async () => {
    const user = await newUser();
    await actAs(user.id, true);
    await setupPOST(json("/api/account/2fa/setup", {}), undefined);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(() => decryptField(row.totpPendingSecret as string, "user.totpSecret")).toThrow();
  });
});

describe("desafios no banco", () => {
  it("criar um desafio apaga os anteriores do usuario e os vencidos de qualquer um", async () => {
    const a = await newUser();
    const b = await newUser();
    await createLoginChallenge(a.id, false);
    await prisma.loginChallenge.create({
      data: { userId: b.id, tokenHash: crypto.randomBytes(16).toString("hex"), expiresAt: new Date(Date.now() - 60_000) },
    });
    await createLoginChallenge(a.id, true);
    expect(await prisma.loginChallenge.count({ where: { userId: a.id } })).toBe(1);
    expect(await prisma.loginChallenge.count({ where: { userId: b.id } })).toBe(0);
  });
});
