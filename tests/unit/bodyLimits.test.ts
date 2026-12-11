import { describe, expect, it } from "vitest";
import { checkBodySize, DEFAULT_BODY_LIMIT_BYTES, bodyLimitFor } from "@/lib/bodyLimits";

const headers = (h: Record<string, string>) => new Headers(h);

describe("checkBodySize (proxy)", () => {
  it("GET nunca e limitado", () => {
    expect(checkBodySize("GET", "/api/agenda", headers({ "content-length": "999999999" })).ok).toBe(true);
  });

  it("escrita acima do teto padrao recebe 413", () => {
    const res = checkBodySize("POST", "/api/clientes", headers({ "content-length": String(DEFAULT_BODY_LIMIT_BYTES + 1) }));
    expect(res).toMatchObject({ ok: false, status: 413 });
  });

  it("escrita no teto exato passa", () => {
    expect(checkBodySize("PATCH", "/api/clientes/1", headers({ "content-length": String(DEFAULT_BODY_LIMIT_BYTES) })).ok).toBe(true);
  });

  it("importacao tem teto proprio, maior", () => {
    expect(bodyLimitFor("/api/financeiro/import/confirm")).toBeGreaterThan(DEFAULT_BODY_LIMIT_BYTES);
    expect(checkBodySize("POST", "/api/financeiro/import/preview", headers({ "content-length": String(10 * 1024 * 1024) })).ok).toBe(true);
    expect(checkBodySize("POST", "/api/financeiro/import/preview", headers({ "content-length": String(12 * 1024 * 1024) }))).toMatchObject({ status: 413 });
  });

  it("POST sem corpo (logout) passa; corpo chunked sem tamanho recebe 411", () => {
    expect(checkBodySize("POST", "/api/auth/logout", headers({})).ok).toBe(true);
    expect(checkBodySize("POST", "/api/clientes", headers({ "transfer-encoding": "chunked" }))).toMatchObject({ ok: false, status: 411 });
  });

  it("content-length invalido recebe 400", () => {
    expect(checkBodySize("POST", "/api/clientes", headers({ "content-length": "abc" }))).toMatchObject({ ok: false, status: 400 });
  });
});
