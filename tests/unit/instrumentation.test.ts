import { afterEach, describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";

// Subida do servidor: em producao, sem a chave de cifra o boot aborta (nao espera o primeiro uso).
const VALID_KEY = Buffer.alloc(32, 7).toString("base64");

afterEach(() => {
  vi.unstubAllEnvs();
});

function stubProd(runtime: string | undefined, key: string) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_RUNTIME", runtime);
  vi.stubEnv("FIELD_ENCRYPTION_KEY", key);
}

describe("register (instrumentation)", () => {
  it("producao + runtime node + sem chave: lanca com mensagem clara", async () => {
    stubProd("nodejs", "");
    await expect(register()).rejects.toThrow(/FIELD_ENCRYPTION_KEY nao configurada/);
    await expect(register()).rejects.toThrow(/abortando a subida/);
  });

  it("producao + runtime node + chave com tamanho errado: lanca", async () => {
    stubProd("nodejs", Buffer.alloc(16, 1).toString("base64"));
    await expect(register()).rejects.toThrow(/exatamente 32 bytes/);
  });

  it("a mensagem de erro nunca traz a chave", async () => {
    const wrong = Buffer.alloc(16, 1).toString("base64");
    stubProd("nodejs", wrong);
    await expect(register()).rejects.toSatisfy((e: Error) => !e.message.includes(wrong));
  });

  it("producao + runtime node + chave valida: passa", async () => {
    stubProd("nodejs", VALID_KEY);
    await expect(register()).resolves.toBeUndefined();
  });

  it("producao no runtime edge (ou sem runtime): nao checa", async () => {
    stubProd("edge", "");
    await expect(register()).resolves.toBeUndefined();
    stubProd(undefined, "");
    await expect(register()).resolves.toBeUndefined();
  });

  it("fora de producao: nao faz nada, mesmo sem chave", async () => {
    for (const env of ["development", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      vi.stubEnv("NEXT_RUNTIME", "nodejs");
      vi.stubEnv("FIELD_ENCRYPTION_KEY", "");
      await expect(register()).resolves.toBeUndefined();
    }
  });
});
