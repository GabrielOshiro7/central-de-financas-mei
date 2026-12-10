import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import {
  FIELD_ENCRYPTION_KEY_ENV,
  assertFieldEncryptionConfigured,
  blindIndex,
  decryptField,
  encryptField,
  isEncryptedField,
} from "@/lib/crypto/fieldCrypto";

const keyA = randomBytes(32).toString("base64");
const keyB = randomBytes(32).toString("base64");

beforeEach(() => {
  vi.stubEnv(FIELD_ENCRYPTION_KEY_ENV, keyA);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("cifra de campos", () => {
  it("cifra e decifra de volta, com prefixo de versao e sem o texto claro", () => {
    const stored = encryptField("123.456.789-09", "client.document");
    expect(isEncryptedField(stored)).toBe(true);
    expect(stored.startsWith("enc:v1:")).toBe(true);
    expect(stored).not.toContain("123.456.789-09");
    expect(stored).not.toContain("12345678909");
    expect(decryptField(stored, "client.document")).toBe("123.456.789-09");
  });

  it("IV aleatorio: o mesmo texto cifrado duas vezes da resultados diferentes", () => {
    expect(encryptField("x", "c")).not.toBe(encryptField("x", "c"));
  });

  it("aceita texto vazio e unicode", () => {
    expect(decryptField(encryptField("", "c"), "c")).toBe("");
    expect(decryptField(encryptField("São João — 東京", "c"), "c")).toBe("São João — 東京");
  });

  it("outro context (campo) nao decifra: o valor nao pode ser trocado de campo", () => {
    const stored = encryptField("segredo", "client.document");
    expect(() => decryptField(stored, "user.totpSecret")).toThrow();
  });

  it("texto alterado nao decifra (GCM autentica)", () => {
    const stored = encryptField("segredo", "c");
    const [, , iv, tag, ct] = stored.split(":");
    const flipped = Buffer.from(ct, "base64url");
    flipped[0] ^= 0x01;
    expect(() => decryptField(`enc:v1:${iv}:${tag}:${flipped.toString("base64url")}`, "c")).toThrow();
    const badTag = Buffer.from(tag, "base64url");
    badTag[0] ^= 0x01;
    expect(() => decryptField(`enc:v1:${iv}:${badTag.toString("base64url")}:${ct}`, "c")).toThrow();
  });

  it("outra chave nao decifra", () => {
    const stored = encryptField("segredo", "c");
    vi.stubEnv(FIELD_ENCRYPTION_KEY_ENV, keyB);
    expect(() => decryptField(stored, "c")).toThrow();
  });

  it("recusa valor sem prefixo ou fora do formato, sem ecoar o valor no erro", () => {
    expect(() => decryptField("12345678909", "c")).toThrow(/nao esta cifrado/);
    expect(() => decryptField("enc:v1:abc", "c")).toThrow(/formato/);
    expect(() => decryptField("enc:v1:a:b:c", "c")).toThrow(/formato/);
    try {
      decryptField("12345678909", "c");
    } catch (error) {
      expect(String(error)).not.toContain("12345678909");
    }
  });
});

describe("chave", () => {
  it("sem chave: erro claro, sem cifrar em texto claro por engano", () => {
    vi.stubEnv(FIELD_ENCRYPTION_KEY_ENV, "");
    expect(() => assertFieldEncryptionConfigured()).toThrow(/nao configurada/);
    expect(() => encryptField("x", "c")).toThrow(/nao configurada/);
    expect(() => blindIndex("x", "p")).toThrow(/nao configurada/);
  });

  it("chave com tamanho errado e recusada, sem ecoar a chave", () => {
    const short = randomBytes(16).toString("base64");
    vi.stubEnv(FIELD_ENCRYPTION_KEY_ENV, short);
    expect(() => encryptField("x", "c")).toThrow(/32 bytes/);
    try {
      encryptField("x", "c");
    } catch (error) {
      expect(String(error)).not.toContain(short);
    }
  });
});

describe("indice cego", () => {
  it("deterministico para o mesmo valor e finalidade, e nao contem o valor", () => {
    const a = blindIndex("12345678909", "client.document");
    expect(a).toBe(blindIndex("12345678909", "client.document"));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain("12345678909");
  });

  it("muda com o valor, com a finalidade e com a chave", () => {
    const base = blindIndex("12345678909", "client.document");
    expect(blindIndex("12345678908", "client.document")).not.toBe(base);
    expect(blindIndex("12345678909", "outra.finalidade")).not.toBe(base);
    vi.stubEnv(FIELD_ENCRYPTION_KEY_ENV, keyB);
    expect(blindIndex("12345678909", "client.document")).not.toBe(base);
  });

  it("finalidade e valor nao se confundem na concatenacao", () => {
    expect(blindIndex("b", "a")).not.toBe(blindIndex("", "ab"));
  });
});
