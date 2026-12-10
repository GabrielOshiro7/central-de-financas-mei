import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { GENERIC_ERROR_MESSAGE } from "@/lib/errors";

// Testa o wrapper apiRoute (src/lib/api/route.ts) sem Next nem banco: cookies e prisma sao
// substituidos por dubles; rateLimit, toClientErrorMessage e unstable_rethrow sao os reais.
// O contador do rate limit e global do processo: cada teste usa um id de usuario unico.
const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getCurrentUserWithSession: vi.fn(),
  findBusiness: vi.fn(),
  legalBlock: vi.fn(),
}));

vi.mock("@/lib/auth/cookies", () => ({
  getCurrentUser: mocks.getCurrentUser,
  getCurrentUserWithSession: mocks.getCurrentUserWithSession,
}));
vi.mock("@/lib/db", () => ({ prisma: { business: { findUnique: mocks.findBusiness } } }));
vi.mock("@/lib/legal/apiGate", () => ({ legalReacceptBlock: mocks.legalBlock }));

import { apiRoute } from "@/lib/api/route";
import { API_RATE_LIMITS } from "@/lib/api/rateLimits";

let seq = 0;
function newUser() {
  seq += 1;
  return { id: `user-apiroute-${seq}-${Math.random().toString(36).slice(2)}`, name: "N", email: "e@example.com", themePreference: null };
}

const request = () => new Request("http://localhost/api/teste", { method: "POST" });
const business = (over: Record<string, unknown> = {}) => ({ id: "b1", userId: "x", onboardingCompleted: true, ...over });

let user: ReturnType<typeof newUser>;

beforeEach(() => {
  vi.clearAllMocks();
  user = newUser();
  mocks.getCurrentUser.mockResolvedValue(user);
  mocks.getCurrentUserWithSession.mockResolvedValue({ user, sessionId: "s1", elevatedUntil: null });
  mocks.legalBlock.mockReturnValue(null);
  mocks.findBusiness.mockResolvedValue(business());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("apiRoute: ordem e respostas de erro", () => {
  it("401 sem login, antes de qualquer outra coisa", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const handler = vi.fn();
    const res = await apiRoute({ limit: "write" }, handler)(request(), undefined);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Não autenticado." });
    expect(mocks.legalBlock).not.toHaveBeenCalled();
    expect(mocks.findBusiness).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("401 com session: true usa getCurrentUserWithSession", async () => {
    mocks.getCurrentUserWithSession.mockResolvedValue(null);
    const res = await apiRoute({ limit: "write", session: true }, vi.fn())(request(), undefined);
    expect(res.status).toBe(401);
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it("403 de reaceite legal bloqueia antes do rate limit, da empresa e do handler", async () => {
    mocks.legalBlock.mockReturnValue(NextResponse.json({ error: "x", code: "LEGAL_REACCEPT_REQUIRED" }, { status: 403 }));
    const handler = vi.fn();
    const res = await apiRoute({ limit: "write" }, handler)(request(), undefined);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("LEGAL_REACCEPT_REQUIRED");
    expect(mocks.findBusiness).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("legal: false nao chama o bloqueio de reaceite", async () => {
    mocks.legalBlock.mockReturnValue(NextResponse.json({ error: "x" }, { status: 403 }));
    const res = await apiRoute({ limit: "write", legal: false, business: "none" }, () => NextResponse.json({ ok: true }))(request(), undefined);
    expect(res.status).toBe(200);
    expect(mocks.legalBlock).not.toHaveBeenCalled();
  });

  it("404 quando o usuario nao tem empresa", async () => {
    mocks.findBusiness.mockResolvedValue(null);
    const handler = vi.fn();
    const res = await apiRoute({ limit: "write" }, handler)(request(), undefined);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Empresa não encontrada." });
    expect(handler).not.toHaveBeenCalled();
  });

  it("403 ONBOARDING_REQUIRED quando o onboarding nao foi concluido (padrao onboarded)", async () => {
    mocks.findBusiness.mockResolvedValue(business({ onboardingCompleted: false }));
    const handler = vi.fn();
    const res = await apiRoute({ limit: "write" }, handler)(request(), undefined);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Conclua o cadastro da empresa para continuar.", code: "ONBOARDING_REQUIRED" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("a empresa e buscada pelo id do usuario da sessao", async () => {
    await apiRoute({ limit: "write" }, () => NextResponse.json({ ok: true }))(request(), undefined);
    expect(mocks.findBusiness).toHaveBeenCalledWith({ where: { userId: user.id } });
  });
});

describe("apiRoute: opcao business", () => {
  it('"onboarded" entrega user e business ao handler', async () => {
    const handler = vi.fn(async () => NextResponse.json({ ok: true }));
    const ctx = { params: Promise.resolve({ id: "1" }) };
    const res = await apiRoute({ limit: "read" }, handler)(request(), ctx);
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    const [, receivedCtx, auth] = handler.mock.calls[0] as unknown as [Request, unknown, { user: { id: string }; business: { id: string } }];
    expect(receivedCtx).toBe(ctx);
    expect(auth.user.id).toBe(user.id);
    expect(auth.business.id).toBe("b1");
  });

  it('"any" exige empresa mas nao o onboarding', async () => {
    mocks.findBusiness.mockResolvedValue(business({ onboardingCompleted: false }));
    const handler = vi.fn(async () => NextResponse.json({ ok: true }));
    const res = await apiRoute({ limit: "write", business: "any" }, handler)(request(), undefined);
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);

    mocks.findBusiness.mockResolvedValue(null);
    const missing = await apiRoute({ limit: "write", business: "any" }, handler)(request(), undefined);
    expect(missing.status).toBe(404);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('"none" nao carrega a empresa', async () => {
    const handler = vi.fn(async (_request: Request, _context: unknown, auth: { user: { id: string } }) => NextResponse.json({ id: auth.user.id }));
    const res = await apiRoute({ limit: "write", business: "none" }, handler)(request(), undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: user.id });
    expect(mocks.findBusiness).not.toHaveBeenCalled();
  });

  it("o tipo de auth reflete a opcao (verificado pelo tsc)", () => {
    apiRoute({ limit: "write" }, (_r, _c, auth) => NextResponse.json({ id: auth.business.id, user: auth.user.id }));
    apiRoute({ limit: "write", business: "any" }, (_r, _c, auth) => NextResponse.json({ id: auth.business.id }));
    // @ts-expect-error com business: "none" nao existe auth.business
    apiRoute({ limit: "write", business: "none" }, (_r, _c, auth) => NextResponse.json({ id: auth.business.id }));
    // @ts-expect-error sem session/elevated nao existe auth.sessionId
    apiRoute({ limit: "write" }, (_r, _c, auth) => NextResponse.json({ id: auth.sessionId }));
    apiRoute({ limit: "write", session: true }, (_r, _c, auth) => NextResponse.json({ id: auth.sessionId, until: auth.elevatedUntil }));
    // @ts-expect-error a categoria de limite e obrigatoria
    apiRoute({}, () => NextResponse.json({}));
    expect(true).toBe(true);
  });
});

describe("apiRoute: sessao e reautenticacao", () => {
  it("session: true expoe sessionId/elevatedUntil, mas NAO exige reautenticacao sozinho", async () => {
    const handler = vi.fn(async (_r: Request, _c: unknown, auth: { sessionId: string; elevatedUntil: Date | null }) =>
      NextResponse.json({ sessionId: auth.sessionId, elevatedUntil: auth.elevatedUntil })
    );
    const res = await apiRoute({ limit: "write", session: true }, handler)(request(), undefined);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sessionId: "s1", elevatedUntil: null });
  });

  it("elevated: true responde 403 REAUTH_REQUIRED com a sessao nao elevada (antes da empresa e do handler)", async () => {
    const handler = vi.fn();
    const res = await apiRoute({ limit: "write", elevated: true }, handler)(request(), undefined);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "REAUTH_REQUIRED" });
    expect(mocks.findBusiness).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it("elevated: true deixa passar com a sessao elevada", async () => {
    mocks.getCurrentUserWithSession.mockResolvedValue({ user, sessionId: "s1", elevatedUntil: new Date(Date.now() + 60_000) });
    const res = await apiRoute({ limit: "write", elevated: true }, () => NextResponse.json({ ok: true }))(request(), undefined);
    expect(res.status).toBe(200);
  });

  it("elevated: true com a elevacao vencida responde 403", async () => {
    mocks.getCurrentUserWithSession.mockResolvedValue({ user, sessionId: "s1", elevatedUntil: new Date(Date.now() - 1000) });
    const res = await apiRoute({ limit: "write", elevated: true }, vi.fn())(request(), undefined);
    expect(res.status).toBe(403);
  });
});

describe("apiRoute: rate limit por usuario", () => {
  it("429 depois do limite, com Retry-After em segundos inteiros (minimo 1) e codigo RATE_LIMITED", async () => {
    const route = apiRoute({ limit: "insightsRegenerate" }, () => NextResponse.json({ ok: true }));
    const max = API_RATE_LIMITS.insightsRegenerate.limit;
    for (let i = 0; i < max; i++) {
      expect((await route(request(), undefined)).status).toBe(200);
    }
    const res = await route(request(), undefined);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "Muitas requisições. Aguarde um instante e tente novamente.", code: "RATE_LIMITED" });
    const retryAfter = res.headers.get("Retry-After");
    expect(retryAfter).toMatch(/^\d+$/);
    const seconds = Number(retryAfter);
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(API_RATE_LIMITS.insightsRegenerate.windowMs / 1000);
  });

  it("o limite e contado antes de ler o corpo e antes de carregar a empresa", async () => {
    const route = apiRoute({ limit: "import" }, () => NextResponse.json({ ok: true }));
    for (let i = 0; i < API_RATE_LIMITS.import.limit; i++) await route(request(), undefined);
    mocks.findBusiness.mockClear();
    const body = vi.fn();
    const req = new Request("http://localhost/api/teste", { method: "POST" });
    Object.defineProperty(req, "formData", { value: body });
    const res = await route(req, undefined);
    expect(res.status).toBe(429);
    expect(mocks.findBusiness).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
  });

  it("a chave e por usuario: outro usuario nao e afetado", async () => {
    const route = apiRoute({ limit: "import" }, () => NextResponse.json({ ok: true }));
    for (let i = 0; i < API_RATE_LIMITS.import.limit; i++) await route(request(), undefined);
    expect((await route(request(), undefined)).status).toBe(429);

    const other = newUser();
    mocks.getCurrentUser.mockResolvedValue(other);
    expect((await route(request(), undefined)).status).toBe(200);
  });

  it("a chave e por categoria: esgotar uma nao bloqueia outra do mesmo usuario", async () => {
    const heavy = apiRoute({ limit: "import" }, () => NextResponse.json({ ok: true }));
    const light = apiRoute({ limit: "read" }, () => NextResponse.json({ ok: true }));
    for (let i = 0; i < API_RATE_LIMITS.import.limit; i++) await heavy(request(), undefined);
    expect((await heavy(request(), undefined)).status).toBe(429);
    expect((await light(request(), undefined)).status).toBe(200);
  });

  it("rotas diferentes da mesma categoria dividem o contador do usuario", async () => {
    const a = apiRoute({ limit: "import" }, () => NextResponse.json({ ok: true }));
    const b = apiRoute({ limit: "import" }, () => NextResponse.json({ ok: true }));
    for (let i = 0; i < API_RATE_LIMITS.import.limit; i++) await a(request(), undefined);
    expect((await b(request(), undefined)).status).toBe(429);
  });

  it("requisicoes sem login nao gastam o limite de ninguem", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const route = apiRoute({ limit: "import" }, () => NextResponse.json({ ok: true }));
    for (let i = 0; i < API_RATE_LIMITS.import.limit + 5; i++) {
      expect((await route(request(), undefined)).status).toBe(401);
    }
    mocks.getCurrentUser.mockResolvedValue(user);
    expect((await route(request(), undefined)).status).toBe(200);
  });

  it("DISABLE_RATE_LIMIT=1 desliga o limite (usado pelo servidor do E2E)", async () => {
    vi.stubEnv("DISABLE_RATE_LIMIT", "1");
    try {
      const route = apiRoute({ limit: "import" }, () => NextResponse.json({ ok: true }));
      for (let i = 0; i < API_RATE_LIMITS.import.limit + 3; i++) {
        expect((await route(request(), undefined)).status).toBe(200);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("apiRoute: erros dentro do handler", () => {
  it("erro inesperado vira 500 generico, sem vazar a mensagem, e vai para o log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await apiRoute({ limit: "write" }, () => {
      throw new Error('relation "secret_table" does not exist');
    })(request(), undefined);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("secret_table");
    expect(JSON.parse(text)).toEqual({ error: "Não foi possível concluir a operação. Tente novamente." });
    expect(log).toHaveBeenCalled();
  });

  it("erro assincrono (rejeicao) tambem vira 500 generico", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await apiRoute({ limit: "write" }, async () => {
      throw new Error("boom interno");
    })(request(), undefined);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("boom interno");
  });

  it("falha do banco na carga da empresa tambem vira 500 generico", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.findBusiness.mockRejectedValue(new Error("connection refused 10.0.0.5"));
    const res = await apiRoute({ limit: "write" }, vi.fn())(request(), undefined);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("10.0.0.5");
  });

  it("DomainError que escapa do handler vira 400 com a mensagem (regra de negocio, nao erro do servidor)", async () => {
    const { DomainError } = await import("@/lib/errors");
    const res = await apiRoute({ limit: "write" }, () => {
      throw new DomainError("Horário indisponível.");
    })(request(), undefined);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Horário indisponível." });
  });

  it("um valor lancado que nao e Error tambem vira o 500 generico em JSON, sem vazar o valor", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await apiRoute({ limit: "write" }, () => {
      throw "segredo-interno-123";
    })(request(), undefined);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: GENERIC_ERROR_MESSAGE });
    expect(JSON.stringify(body)).not.toContain("segredo-interno-123");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("redirect() e relancado, nao engolido como 500", async () => {
    const route = apiRoute({ limit: "write" }, () => {
      redirect("/login");
    });
    await expect(route(request(), undefined)).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
  });
});
