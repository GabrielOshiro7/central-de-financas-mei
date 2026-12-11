import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { checkSameOrigin } from "@/lib/originCheck";
import { proxy } from "@/proxy";

const h = (o: Record<string, string>) => new Headers(o);

describe("checkSameOrigin", () => {
  it("leituras nunca sao checadas", () => {
    expect(checkSameOrigin("GET", h({ origin: "https://evil.example", host: "app.example" })).ok).toBe(true);
  });

  it("escrita com Origin de outro site e recusada", () => {
    expect(checkSameOrigin("POST", h({ origin: "https://evil.example", host: "app.example" })).ok).toBe(false);
    expect(checkSameOrigin("DELETE", h({ origin: "http://app.example.evil.com", host: "app.example" })).ok).toBe(false);
  });

  it("Origin: null e recusado em escrita", () => {
    expect(checkSameOrigin("POST", h({ origin: "null", host: "app.example" })).ok).toBe(false);
  });

  it("mesma origem passa (com e sem porta) e sem Origin passa", () => {
    expect(checkSameOrigin("POST", h({ origin: "https://app.example", host: "app.example" })).ok).toBe(true);
    expect(checkSameOrigin("PATCH", h({ origin: "http://localhost:3100", host: "localhost:3100" })).ok).toBe(true);
    expect(checkSameOrigin("POST", h({ host: "app.example" })).ok).toBe(true);
  });

  it("atras de proxy, aceita o X-Forwarded-Host", () => {
    expect(
      checkSameOrigin("POST", h({ origin: "https://app.example", host: "internal:8080", "x-forwarded-host": "app.example" })).ok
    ).toBe(true);
  });

  it("a porta faz parte da origem", () => {
    expect(checkSameOrigin("POST", h({ origin: "http://localhost:4000", host: "localhost:3000" })).ok).toBe(false);
  });
});

describe("proxy: /api/* recusa escrita de outro site", () => {
  const req = (method: string, headers: Record<string, string>) =>
    new NextRequest("http://localhost:3000/api/auth/logout", { method, headers: { host: "localhost:3000", ...headers } });

  it("POST com Origin de outro site recebe 403", async () => {
    const res = proxy(req("POST", { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Origem da requisição não permitida." });
  });

  it("POST da mesma origem segue", () => {
    const res = proxy(req("POST", { origin: "http://localhost:3000" }));
    expect(res.status).not.toBe(403);
  });
});
