import { afterEach, describe, expect, it, vi } from "vitest";
import { getClientIp } from "@/lib/http";

function req(headers: Record<string, string>) {
  return new Request("http://localhost/api/x", { headers });
}

describe("getClientIp", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("em producao sem TRUSTED_IP_HEADER ignora X-Forwarded-For e X-Real-IP forjados", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TRUSTED_IP_HEADER", "");
    expect(getClientIp(req({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "7.7.7.7" }))).toBe("unknown");
  });

  it("com TRUSTED_IP_HEADER usa so esse header e ignora o X-Forwarded-For forjado", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TRUSTED_IP_HEADER", "x-real-ip");
    expect(getClientIp(req({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "6.6.6.6" }))).toBe("203.0.113.9");
  });

  it("aceita o nome do header em maiusculas na variavel e IPv6", () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "X-Real-IP");
    expect(getClientIp(req({ "x-real-ip": "2001:db8::1" }))).toBe("2001:db8::1");
  });

  it("header ausente, vazio ou invalido vira unknown", () => {
    vi.stubEnv("TRUSTED_IP_HEADER", "x-real-ip");
    expect(getClientIp(req({}))).toBe("unknown");
    expect(getClientIp(req({ "x-real-ip": "   " }))).toBe("unknown");
    expect(getClientIp(req({ "x-real-ip": "nao-e-um-ip" }))).toBe("unknown");
    expect(getClientIp(req({ "x-real-ip": "1.2.3.4, 5.6.7.8" }))).toBe("unknown");
  });

  it("fora de producao sem a variavel mantem o primeiro X-Forwarded-For", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("TRUSTED_IP_HEADER", "");
    expect(getClientIp(req({ "x-forwarded-for": "10.0.0.5, 10.0.0.6" }))).toBe("10.0.0.5");
    expect(getClientIp(req({}))).toBe("unknown");
  });
});
