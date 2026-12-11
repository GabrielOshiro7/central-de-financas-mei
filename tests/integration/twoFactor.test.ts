import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "crypto";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { flushBackgroundTasks } from "@/lib/background";
import { isEncryptedField, decryptField } from "@/lib/crypto/fieldCrypto";
import { generateTotpCode, totpStepAt } from "@/lib/auth/totp";
import {
  MAX_CHALLENGE_ATTEMPTS,
  TWO_FACTOR_LOCK_THRESHOLD,
  TWO_FACTOR_LOCK_WINDOW_MS,
  createLoginChallenge,
  isTwoFactorLocked,
  totpPendingSecretContext,
  totpSecretContext,
  verifyTwoFactorProof,
} from "@/lib/auth/twoFactor";
import { generateResetToken, hashResetToken } from "@/lib/auth/resetToken";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as login2faPOST } from "@/app/api/auth/login/2fa/route";
import { POST as resetPOST } from "@/app/api/auth/reset-password/route";
import { POST as changePasswordPOST } from "@/app/api/auth/change-password/route";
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
  // A configuracao do 2FA fica desligada por padrao no servidor; os testes a ligam (e um teste
  // proprio confere o comportamento com ela desligada).
  vi.stubEnv("TWO_FACTOR_SETUP_ENABLED", "1");
  mocks.createUserSession.mockReset();
  mocks.createUserSession.mockResolvedValue(new Date());
  mocks.getCurrentUser.mockReset();
  mocks.getCurrentUserWithSession.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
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
  }, 30_000);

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
      expect(idle).toEqual({ enabled: false, enabledAt: null, setupPending: false, recoveryCodesRemaining: 0, setupAvailable: true });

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
      expect(decryptField(row.totpPendingSecret as string, `user.totpPendingSecret:${user.id}`)).toBe(setup.secret);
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
      expect(decryptField(row.totpSecret as string, `user.totpSecret:${user.id}`)).toBe(setup.secret);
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
      const regen = await recoveryPOST(json("/api/account/2fa/recovery-codes", { code: currentCode(setup.secret, 1) }), undefined);
      expect(regen.status).toBe(200);
      const fresh = (await regen.json()).recoveryCodes as string[];
      expect(fresh).toHaveLength(10);
      expect(fresh.some((c) => (recoveryCodes as string[]).includes(c))).toBe(false);
      const old = await passwordStep(user.email);
      expect((await secondStep(old.token, { recoveryCode: recoveryCodes[0] })).status).toBe(401);
      const newer = await passwordStep(user.email);
      expect((await secondStep(newer.token, { recoveryCode: fresh[0] })).status).toBe(200);

      // disable: apaga tudo; repetir da 409; o login volta a ser so com a senha.
      // (o passo do app ja foi gasto acima: o desligamento prova a posse com um codigo de recuperacao)
      expect((await disablePOST(json("/api/account/2fa/disable", { recoveryCode: fresh[1] }), undefined)).status).toBe(200);
      row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect([row.twoFactorEnabledAt, row.totpSecret, row.totpPendingSecret, row.totpLastUsedStep]).toEqual([null, null, null, null]);
      expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(0);
      const repeated = await disablePOST(json("/api/account/2fa/disable", { recoveryCode: fresh[2] }), undefined);
      expect(repeated.status).toBe(409);
      expect((await repeated.json()).code).toBe("NOT_ENABLED");
      expect((await recoveryPOST(json("/api/account/2fa/recovery-codes", { recoveryCode: fresh[2] }), undefined)).status).toBe(409);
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
    expect(() => decryptField(row.totpPendingSecret as string, totpSecretContext(user.id))).toThrow();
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

// ---------------------------------------------------------------------------------------------
// Correcoes da revisao adversarial (fase 3)
// ---------------------------------------------------------------------------------------------

async function seedFailures(userId: string, count: number, options: { ageMs?: number; reason?: string } = {}) {
  const createdAt = new Date(Date.now() - (options.ageMs ?? 0));
  await prisma.auditLog.createMany({
    data: Array.from({ length: count }, () => ({
      userId,
      action: "TWO_FACTOR_FAILED" as const,
      createdAt,
      metadata: { reason: options.reason ?? "invalid_code", method: "totp" },
    })),
  });
}

const countedFailures = (userId: string) =>
  prisma.auditLog.count({ where: { userId, action: "TWO_FACTOR_FAILED", metadata: { path: ["reason"], equals: "invalid_code" } } });

describe("bloqueio persistente contra forca bruta do codigo do app", () => {
  it("com 20 falhas nas ultimas 24 h o codigo CERTO do app e recusado (429), sem gastar o codigo nem o desafio; o de recuperacao entra", async () => {
    const { user, secret, recoveryCodes } = await userWith2fa();
    await seedFailures(user.id, TWO_FACTOR_LOCK_THRESHOLD);
    const { token } = await passwordStep(user.email);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });

    const locked = await secondStep(token, { code: currentCode(secret, 1) });
    expect(locked.status).toBe(429);
    const body = await locked.json();
    expect(body.code).toBe("TWO_FACTOR_LOCKED");
    expect(body.error).not.toMatch(/\d{6}/);
    expect(mocks.createUserSession).not.toHaveBeenCalled();
    // Nao gastou o passo do app nem a tentativa do desafio, e o cookie do desafio continua valendo.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).totpLastUsedStep).toBe(before.totpLastUsedStep);
    expect((await prisma.loginChallenge.findFirstOrThrow({ where: { userId: user.id } })).attempts).toBe(0);
    expect(locked.headers.getSetCookie().find((c) => c.startsWith("login_2fa="))).toBeUndefined();

    // O codigo de recuperacao continua aceito mesmo bloqueado.
    const recovered = await secondStep(token, { recoveryCode: recoveryCodes[0] });
    expect(recovered.status).toBe(200);
    expect(mocks.createUserSession).toHaveBeenCalledTimes(1);
  });

  it("19 falhas ainda deixam entrar; 20 bloqueiam; falhas de mais de 24 h nao contam; o bloqueio acaba sozinho", async () => {
    const a = await userWith2fa();
    await seedFailures(a.user.id, TWO_FACTOR_LOCK_THRESHOLD - 1);
    expect(await isTwoFactorLocked(a.user.id)).toBe(false);
    const first = await passwordStep(a.user.email);
    expect((await secondStep(first.token, { code: currentCode(a.secret, 1) })).status).toBe(200);
    await seedFailures(a.user.id, 1);
    expect(await isTwoFactorLocked(a.user.id)).toBe(true);

    const b = await userWith2fa();
    await seedFailures(b.user.id, 50, { ageMs: TWO_FACTOR_LOCK_WINDOW_MS + 60_000 });
    expect(await isTwoFactorLocked(b.user.id)).toBe(false);
    const second = await passwordStep(b.user.email);
    expect((await secondStep(second.token, { code: currentCode(b.secret, 1) })).status).toBe(200);

    const c = await userWith2fa();
    await seedFailures(c.user.id, TWO_FACTOR_LOCK_THRESHOLD);
    expect(await isTwoFactorLocked(c.user.id)).toBe(true);
    expect(await isTwoFactorLocked(c.user.id, new Date(Date.now() + TWO_FACTOR_LOCK_WINDOW_MS + 60_000))).toBe(false);
  });

  it("recusas por limite em memoria ou por bloqueio NAO entram na conta (o bloqueio nao se prorroga sozinho)", async () => {
    const { user, secret } = await userWith2fa();
    await seedFailures(user.id, 40, { reason: "rate_limited" });
    await seedFailures(user.id, 40, { reason: "locked" });
    await seedFailures(user.id, 40, { reason: "challenge_invalid" });
    expect(await isTwoFactorLocked(user.id)).toBe(false);

    await seedFailures(user.id, TWO_FACTOR_LOCK_THRESHOLD);
    const { token } = await passwordStep(user.email);
    for (let i = 0; i < 3; i += 1) expect((await secondStep(token, { code: currentCode(secret, 1) })).status).toBe(429);
    await settle();
    expect(await countedFailures(user.id)).toBe(TWO_FACTOR_LOCK_THRESHOLD);
    const lockedRows = await prisma.auditLog.count({
      where: { userId: user.id, action: "TWO_FACTOR_FAILED", metadata: { path: ["reason"], equals: "locked" } },
    });
    expect(lockedRows).toBe(43);
  });

  it("a falha de codigo e gravada ANTES da resposta (a proxima tentativa ja a enxerga) e o bloqueio fecha de ponta a ponta", async () => {
    const { user, secret } = await userWith2fa();
    await seedFailures(user.id, TWO_FACTOR_LOCK_THRESHOLD - 1);
    const { token } = await passwordStep(user.email);

    const wrong = await secondStep(token, { code: "000000" });
    expect((await wrong.json()).code).toBe("INVALID_CODE");
    // Sem settle(): se a gravacao fosse "depois da resposta" esta contagem ainda nao a veria.
    expect(await countedFailures(user.id)).toBe(TWO_FACTOR_LOCK_THRESHOLD);

    const next = await secondStep(token, { code: currentCode(secret, 1) });
    expect(next.status).toBe(429);
    expect((await next.json()).code).toBe("TWO_FACTOR_LOCKED");
    expect(mocks.createUserSession).not.toHaveBeenCalled();
  });

  it("vale tambem para disable e recovery-codes: o codigo do app e recusado, o de recuperacao passa", async () => {
    const { user, secret, recoveryCodes } = await userWith2fa();
    await seedFailures(user.id, TWO_FACTOR_LOCK_THRESHOLD);

    const viaDisable = await disablePOST(json("/api/account/2fa/disable", { code: currentCode(secret, 1) }), undefined);
    expect(viaDisable.status).toBe(429);
    expect((await viaDisable.json()).code).toBe("TWO_FACTOR_LOCKED");
    const viaRecovery = await recoveryPOST(json("/api/account/2fa/recovery-codes", { code: currentCode(secret, 1) }), undefined);
    expect(viaRecovery.status).toBe(429);
    expect((await viaRecovery.json()).code).toBe("TWO_FACTOR_LOCKED");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt).not.toBeNull();

    const regen = await recoveryPOST(json("/api/account/2fa/recovery-codes", { recoveryCode: recoveryCodes[0] }), undefined);
    expect(regen.status).toBe(200);
    const fresh = (await regen.json()).recoveryCodes as string[];
    const off = await disablePOST(json("/api/account/2fa/disable", { recoveryCode: fresh[0] }), undefined);
    expect(off.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt).toBeNull();
  });

  it("existe o indice (user_id, action, created_at) em audit_logs para a contagem", async () => {
    const rows = await prisma.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE tablename = 'audit_logs'`;
    expect(rows.map((r) => r.indexname)).toContain("audit_logs_user_id_action_created_at_idx");
  });
});

describe("desligar e gerar codigos novos exigem o codigo do autenticador", () => {
  it("sem codigo, com os dois campos ou com codigo errado: 400 INVALID_CODE, nada muda, e a falha conta", async () => {
    const { user, secret } = await userWith2fa();
    const batch = await prisma.recoveryCode.findMany({ where: { userId: user.id }, orderBy: { codeHash: "asc" } });

    const calls = {
      disable: (body: unknown) => disablePOST(json("/api/account/2fa/disable", body), undefined),
      "recovery-codes": (body: unknown) => recoveryPOST(json("/api/account/2fa/recovery-codes", body), undefined),
    };
    for (const [name, call] of Object.entries(calls)) {
      for (const body of [{}, { code: currentCode(secret, 1), recoveryCode: "AAAA-BBBB-CCCC-DDDD" }, { code: "1".repeat(500) }]) {
        const res = await call(body);
        expect(res.status, `${name} ${JSON.stringify(body).slice(0, 30)}`).toBe(400);
        expect((await res.json()).code).toBe("INVALID_CODE");
      }
      const before = await countedFailures(user.id);
      const wrong = await call({ code: "000000" });
      expect(wrong.status, name).toBe(400);
      expect((await wrong.json()).code, name).toBe("INVALID_CODE");
      const wrongRecovery = await call({ recoveryCode: "AAAA-BBBB-CCCC-DDDD" });
      expect(wrongRecovery.status, name).toBe(400);
      // Gravadas antes da resposta (entram no bloqueio) e sem o codigo digitado.
      expect(await countedFailures(user.id), name).toBe(before + 2);
    }

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorEnabledAt).not.toBeNull();
    expect(await prisma.recoveryCode.findMany({ where: { userId: user.id }, orderBy: { codeHash: "asc" } })).toEqual(batch);
    const dump = JSON.stringify(await prisma.auditLog.findMany({ where: { userId: user.id } }));
    expect(dump).not.toContain("000000");
    expect(dump).not.toContain("AAAABBBBCCCCDDDD");
  });

  it("disable com o codigo do app: desliga e apaga tudo (incluindo os desafios pendentes)", async () => {
    const { user, secret } = await userWith2fa();
    await passwordStep(user.email);
    const res = await disablePOST(json("/api/account/2fa/disable", { code: currentCode(secret, 1) }), undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect([row.twoFactorEnabledAt, row.totpSecret]).toEqual([null, null]);
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(0);
    await settle();
    expect(await prisma.auditLog.count({ where: { userId: user.id, action: "TWO_FACTOR_DISABLED" } })).toBe(1);
  });

  it("recovery-codes com o codigo do app: lote novo; reusar o mesmo codigo do app e recusado (anti-replay)", async () => {
    const { user, secret, recoveryCodes } = await userWith2fa();
    const code = currentCode(secret, 1);
    const res = await recoveryPOST(json("/api/account/2fa/recovery-codes", { code }), undefined);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const fresh = (await res.json()).recoveryCodes as string[];
    expect(fresh).toHaveLength(10);
    expect(fresh.some((c) => recoveryCodes.includes(c))).toBe(false);

    const replay = await recoveryPOST(json("/api/account/2fa/recovery-codes", { code }), undefined);
    expect(replay.status).toBe(400);
    expect((await replay.json()).code).toBe("INVALID_CODE");
    expect(await prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } })).toBe(10);
  });

  it("com codigo de recuperacao: aceita, e o codigo gasto nao serve mais para nada", async () => {
    const { user, recoveryCodes } = await userWith2fa();
    const res = await recoveryPOST(json("/api/account/2fa/recovery-codes", { recoveryCode: recoveryCodes[3].toLowerCase() }), undefined);
    expect(res.status).toBe(200);
    const fresh = (await res.json()).recoveryCodes as string[];
    expect(await prisma.recoveryCode.count({ where: { userId: user.id, usedAt: null } })).toBe(10);

    const again = await disablePOST(json("/api/account/2fa/disable", { recoveryCode: recoveryCodes[3] }), undefined);
    expect(again.status).toBe(400);
    const { token } = await passwordStep(user.email);
    expect((await secondStep(token, { recoveryCode: recoveryCodes[3] })).status).toBe(401);
    expect((await secondStep(token, { recoveryCode: fresh[0] })).status).toBe(200);
  });

  it("disable com recoveryCode: desliga", async () => {
    const { user, recoveryCodes } = await userWith2fa();
    const res = await disablePOST(json("/api/account/2fa/disable", { recoveryCode: recoveryCodes[0] }), undefined);
    expect(res.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt).toBeNull();
  });

  it("com o 2FA desligado e um corpo valido: 409 NOT_ENABLED; sem corpo: 400 (o corpo e conferido primeiro)", async () => {
    const user = await newUser();
    await actAs(user.id, true);
    const off = await disablePOST(json("/api/account/2fa/disable", { code: "123456" }), undefined);
    expect(off.status).toBe(409);
    expect((await off.json()).code).toBe("NOT_ENABLED");
    expect((await recoveryPOST(json("/api/account/2fa/recovery-codes", { code: "123456" }), undefined)).status).toBe(409);
    expect((await disablePOST(json("/api/account/2fa/disable", {}), undefined)).status).toBe(400);
  });

  it("limite por usuario em memoria: muitos palpites seguidos viram 429 RATE_LIMITED", async () => {
    const { user } = await userWith2fa();
    let limited = 0;
    for (let i = 0; i < 12; i += 1) {
      const res = await disablePOST(json("/api/account/2fa/disable", { code: "000000" }), undefined);
      if (res.status === 429) {
        limited += 1;
        expect((await res.json()).code).toBe("RATE_LIMITED");
      }
    }
    expect(limited).toBeGreaterThan(0);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabledAt).not.toBeNull();
  });
});

describe("configuracao do 2FA desligada ate existir a tela (TWO_FACTOR_SETUP_ENABLED)", () => {
  it.each(["", "0", "true"])("com a variavel em %j: setup e enable respondem 404 FEATURE_DISABLED e nada e gravado", async (value) => {
    vi.stubEnv("TWO_FACTOR_SETUP_ENABLED", value);
    const user = await newUser();
    await actAs(user.id, true);

    const setup = await setupPOST(json("/api/account/2fa/setup", {}), undefined);
    expect(setup.status).toBe(404);
    expect(await setup.json()).toEqual({ error: expect.any(String), code: "FEATURE_DISABLED" });
    const enable = await enablePOST(json("/api/account/2fa/enable", { code: "123456" }), undefined);
    expect(enable.status).toBe(404);
    expect((await enable.json()).code).toBe("FEATURE_DISABLED");

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect([row.totpPendingSecret, row.twoFactorEnabledAt]).toEqual([null, null]);
    const status = await (await statusGET(new Request("http://localhost/api/account/2fa"), undefined)).json();
    expect(status.setupAvailable).toBe(false);
  });

  it("ligada (=1): setup funciona e o status diz setupAvailable: true", async () => {
    vi.stubEnv("TWO_FACTOR_SETUP_ENABLED", "1");
    const user = await newUser();
    await actAs(user.id, true);
    expect((await setupPOST(json("/api/account/2fa/setup", {}), undefined)).status).toBe(200);
    expect((await (await statusGET(new Request("http://localhost/api/account/2fa"), undefined)).json()).setupAvailable).toBe(true);
  });

  it("quem ja ligou o 2FA nao fica sem saida com a configuracao desligada: login em duas etapas, recovery-codes e disable funcionam", async () => {
    const { user, secret, recoveryCodes } = await userWith2fa();
    vi.stubEnv("TWO_FACTOR_SETUP_ENABLED", "");

    const first = await passwordStep(user.email);
    expect(await first.res.json()).toEqual({ twoFactorRequired: true });
    expect((await secondStep(first.token, { code: currentCode(secret, 1) })).status).toBe(200);

    const regen = await recoveryPOST(json("/api/account/2fa/recovery-codes", { recoveryCode: recoveryCodes[0] }), undefined);
    expect(regen.status).toBe(200);
    const fresh = (await regen.json()).recoveryCodes as string[];
    const status = await (await statusGET(new Request("http://localhost/api/account/2fa"), undefined)).json();
    expect(status).toMatchObject({ enabled: true, setupAvailable: false });

    expect((await disablePOST(json("/api/account/2fa/disable", { recoveryCode: fresh[0] }), undefined)).status).toBe(200);
  });
});

describe("enable atomico", () => {
  it("se derrubar as outras sessoes falhar, o 2FA NAO fica ligado e nenhum codigo e gravado; sem a falha, liga e derruba", async () => {
    const user = await newUser();
    const { sessionId } = await actAs(user.id, true);
    const other = await createSession(user.id, false);
    const otherId = crypto.createHash("sha256").update(other.token).digest("hex");
    const setup = await (await setupPOST(json("/api/account/2fa/setup", {}), undefined)).json();

    // Falha simulada so na exclusao de sessoes DENTRO da transacao do enable.
    const real = prisma.$transaction.bind(prisma) as unknown as (fn: (tx: object) => Promise<unknown>) => Promise<unknown>;
    const spy = vi.spyOn(prisma, "$transaction").mockImplementation(((fn: (tx: object) => Promise<unknown>) =>
      real((tx) =>
        fn(
          new Proxy(tx, {
            get: (target, prop) =>
              prop === "session"
                ? { deleteMany: () => Promise.reject(new Error("falha simulada ao derrubar sessoes")) }
                : Reflect.get(target, prop),
          })
        )
      )) as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await enablePOST(json("/api/account/2fa/enable", { code: currentCode(setup.secret) }), undefined);
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
      errors.mockRestore();
    }

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.twoFactorEnabledAt).toBeNull();
    expect(row.totpSecret).toBeNull();
    expect(row.totpPendingSecret).not.toBeNull();
    expect(row.totpLastUsedStep).toBeNull();
    expect(await prisma.recoveryCode.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.session.count({ where: { id: { in: [sessionId, otherId] } } })).toBe(2);

    // Tentando de novo (sem a falha): liga, grava os codigos e derruba so a outra sessao.
    const ok = await enablePOST(json("/api/account/2fa/enable", { code: currentCode(setup.secret) }), undefined);
    expect(ok.status).toBe(200);
    expect((await ok.json()).recoveryCodes).toHaveLength(10);
    expect(await prisma.session.count({ where: { id: sessionId } })).toBe(1);
    expect(await prisma.session.count({ where: { id: otherId } })).toBe(0);
  });
});

describe("troca de senha e desafios pendentes", () => {
  it("change-password apaga os desafios de login pendentes (e o 2FA continua ligado)", async () => {
    const { user } = await userWith2fa();
    const { token } = await passwordStep(user.email);
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(1);

    const { sessionId } = await actAs(user.id, false);
    const res = await changePasswordPOST(
      json("/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "NovaSenhaValida456", confirmNewPassword: "NovaSenhaValida456" })
    );
    expect(res.status).toBe(200);
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.session.count({ where: { id: sessionId } })).toBe(1);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.passwordHash).not.toBe(passwordHash);
    expect(row.twoFactorEnabledAt).not.toBeNull();

    const late = await secondStep(token, { code: "000000" });
    expect(late.status).toBe(401);
    expect((await late.json()).code).toBe("CHALLENGE_EXPIRED");
  });

  it("senha atual errada NAO mexe nos desafios", async () => {
    const { user } = await userWith2fa();
    await passwordStep(user.email);
    await actAs(user.id, false);
    const res = await changePasswordPOST(
      json("/api/auth/change-password", { currentPassword: "SenhaErrada999", newPassword: "NovaSenhaValida456", confirmNewPassword: "NovaSenhaValida456" })
    );
    expect(res.status).toBe(400);
    expect(await prisma.loginChallenge.count({ where: { userId: user.id } })).toBe(1);
  });
});

describe("segredo amarrado ao usuario", () => {
  it("o contexto da cifra inclui o id: o segredo de um usuario nao decifra na linha de outro", async () => {
    const a = await userWith2fa();
    const b = await userWith2fa();
    const rowA = await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } });
    expect(decryptField(rowA.totpSecret as string, totpSecretContext(a.user.id))).toBe(a.secret);
    expect(() => decryptField(rowA.totpSecret as string, totpSecretContext(b.user.id))).toThrow();
    expect(() => decryptField(rowA.totpSecret as string, "user.totpSecret")).toThrow();

    // Segredo de A copiado para a linha de B: a conferencia de B nao o decifra (falha, nao entra).
    await prisma.user.update({ where: { id: b.user.id }, data: { totpSecret: rowA.totpSecret } });
    await expect(verifyTwoFactorProof(b.user.id, { code: currentCode(a.secret, 1) })).rejects.toThrow();
    const { token } = await passwordStep(b.user.email);
    mocks.createUserSession.mockClear();
    await expect(secondStep(token, { code: currentCode(a.secret, 1) })).rejects.toThrow();
    expect(mocks.createUserSession).not.toHaveBeenCalled();
  });

  it("o segredo pendente tambem e amarrado ao usuario e ao contexto pendente", async () => {
    const a = await newUser();
    const b = await newUser();
    await actAs(a.id, true);
    await setupPOST(json("/api/account/2fa/setup", {}), undefined);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: a.id } });
    expect(() => decryptField(row.totpPendingSecret as string, totpPendingSecretContext(b.id))).toThrow();
    expect(() => decryptField(row.totpPendingSecret as string, totpSecretContext(a.id))).toThrow();
    expect(decryptField(row.totpPendingSecret as string, totpPendingSecretContext(a.id))).toMatch(/^[A-Z2-7]{32}$/);
  });
});
