import { afterEach, describe, expect, it, vi } from "vitest";
import { checkBootConfiguration, register } from "@/instrumentation";

// Subida do servidor: em producao, sem a chave de cifra o boot aborta (nao espera o primeiro uso).
const VALID_KEY = Buffer.alloc(32, 7).toString("base64");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function stubProd(runtime: string | undefined, key: string) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_RUNTIME", runtime);
  vi.stubEnv("FIELD_ENCRYPTION_KEY", key);
}

describe("checkBootConfiguration", () => {
  it("producao + runtime node + sem chave: lanca com mensagem clara", async () => {
    stubProd("nodejs", "");
    await expect(checkBootConfiguration()).rejects.toThrow(/FIELD_ENCRYPTION_KEY nao configurada/);
    await expect(checkBootConfiguration()).rejects.toThrow(/abortando a subida/);
  });

  it("producao + runtime node + chave com tamanho errado: lanca", async () => {
    stubProd("nodejs", Buffer.alloc(16, 1).toString("base64"));
    await expect(checkBootConfiguration()).rejects.toThrow(/exatamente 32 bytes/);
  });

  it("a mensagem de erro nunca traz a chave", async () => {
    const wrong = Buffer.alloc(16, 1).toString("base64");
    stubProd("nodejs", wrong);
    await expect(checkBootConfiguration()).rejects.toSatisfy((e: Error) => !e.message.includes(wrong));
  });

  it("producao + runtime node + chave valida: passa", async () => {
    stubProd("nodejs", VALID_KEY);
    await expect(checkBootConfiguration()).resolves.toBeUndefined();
  });

  it("producao no runtime edge (ou sem runtime): nao checa", async () => {
    stubProd("edge", "");
    await expect(checkBootConfiguration()).resolves.toBeUndefined();
    stubProd(undefined, "");
    await expect(checkBootConfiguration()).resolves.toBeUndefined();
  });

  it("fora de producao: nao faz nada, mesmo sem chave", async () => {
    for (const env of ["development", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      vi.stubEnv("NEXT_RUNTIME", "nodejs");
      vi.stubEnv("FIELD_ENCRYPTION_KEY", "");
      await expect(checkBootConfiguration()).resolves.toBeUndefined();
    }
  });
});

describe("register (instrumentation)", () => {
  it("configuracao invalida: loga sem a chave e ENCERRA o processo (exit 1), nao so lanca", async () => {
    const wrong = Buffer.alloc(16, 1).toString("base64");
    stubProd("nodejs", wrong);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await register();
    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("abortando a subida"));
    expect(JSON.stringify(error.mock.calls)).not.toContain(wrong);
  });

  it("configuracao valida: nao encerra", async () => {
    stubProd("nodejs", VALID_KEY);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await register();
    expect(exit).not.toHaveBeenCalled();
  });
});
