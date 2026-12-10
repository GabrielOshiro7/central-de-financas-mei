import { describe, expect, it } from "vitest";
import {
  TOTP_PERIOD_SECONDS,
  TOTP_SECRET_BYTES,
  base32Decode,
  base32Encode,
  buildOtpauthUri,
  generateTotpCode,
  generateTotpSecret,
  totpStepAt,
  verifyTotpCode,
} from "@/lib/auth/totp";
import { BRAND_NAME } from "@/lib/brand";

// Vetores do Apendice B da RFC 6238 (SHA-1, segredo ASCII "12345678901234567890", 8 digitos).
const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");
const RFC_VECTORS: Array<[number, string]> = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

describe("TOTP: vetores da RFC 6238", () => {
  it.each(RFC_VECTORS)("T=%i gera %s (8 digitos)", (seconds, expected) => {
    expect(generateTotpCode(RFC_SECRET, totpStepAt(seconds * 1000), 8)).toBe(expected);
  });

  it("com 6 digitos sao os 6 ultimos do codigo de 8", () => {
    expect(generateTotpCode(RFC_SECRET, totpStepAt(59_000))).toBe("287082");
  });

  it("aceita o segredo em base32 (o formato que o app recebe)", () => {
    const base32 = base32Encode(RFC_SECRET);
    expect(generateTotpCode(base32, totpStepAt(59_000))).toBe("287082");
  });
});

describe("base32", () => {
  it("vetores da RFC 4648 (sem preenchimento)", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Decode("MZXW6YTBOI").toString()).toBe("foobar");
  });

  it("ida e volta de bytes aleatorios; ignora caixa, espacos e hifens", () => {
    const secret = generateTotpSecret();
    expect(base32Decode(secret)).toHaveLength(TOTP_SECRET_BYTES);
    const spaced = secret.toLowerCase().replace(/(.{4})/g, "$1 ");
    expect(base32Decode(spaced).equals(base32Decode(secret))).toBe(true);
  });

  it("segredo gerado tem 20 bytes (32 caracteres) e muda a cada chamada", () => {
    const a = generateTotpSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret()).not.toBe(a);
  });

  it("caractere fora do alfabeto lanca", () => {
    expect(() => base32Decode("ABC1")).toThrow();
  });
});

describe("verifyTotpCode: janela e anti-replay", () => {
  const secret = generateTotpSecret();
  const now = Date.UTC(2026, 11, 10, 12, 0, 10);
  const step = totpStepAt(now);
  const at = (offset: number) => generateTotpCode(secret, step + offset);

  it("aceita o passo atual, o anterior e o seguinte", () => {
    for (const offset of [-1, 0, 1]) {
      expect(verifyTotpCode({ secret, code: at(offset), nowMs: now })).toEqual({ ok: true, step: step + offset });
    }
  });

  it("recusa dois passos para tras ou para frente", () => {
    expect(verifyTotpCode({ secret, code: at(-2), nowMs: now }).ok).toBe(false);
    expect(verifyTotpCode({ secret, code: at(2), nowMs: now }).ok).toBe(false);
  });

  it("recusa o mesmo passo ja usado (replay) e qualquer passo anterior ao usado", () => {
    expect(verifyTotpCode({ secret, code: at(0), nowMs: now, lastUsedStep: step }).ok).toBe(false);
    expect(verifyTotpCode({ secret, code: at(-1), nowMs: now, lastUsedStep: step }).ok).toBe(false);
    expect(verifyTotpCode({ secret, code: at(-1), nowMs: now, lastUsedStep: step - 1 }).ok).toBe(false);
  });

  it("aceita um passo maior que o ultimo usado", () => {
    expect(verifyTotpCode({ secret, code: at(1), nowMs: now, lastUsedStep: step }).ok).toBe(true);
    expect(verifyTotpCode({ secret, code: at(0), nowMs: now, lastUsedStep: step - 1 })).toEqual({ ok: true, step });
  });

  it("recusa formato invalido sem lancar (letras, tamanho errado, vazio)", () => {
    for (const code of ["", "12345", "1234567", "abcdef", "12 34 5x"]) {
      expect(verifyTotpCode({ secret, code, nowMs: now }).ok).toBe(false);
    }
  });

  it("espacos no meio do codigo sao ignorados (123 456)", () => {
    const code = at(0);
    expect(verifyTotpCode({ secret, code: `${code.slice(0, 3)} ${code.slice(3)}`, nowMs: now }).ok).toBe(true);
  });

  it("o passo dura 30 s", () => {
    expect(TOTP_PERIOD_SECONDS).toBe(30);
    expect(totpStepAt(29_999)).toBe(0);
    expect(totpStepAt(30_000)).toBe(1);
  });
});

describe("buildOtpauthUri", () => {
  it("monta a URI com emissor da marca, e-mail, SHA1, 6 digitos e 30 s", () => {
    const uri = buildOtpauthUri({ email: "ana+mei@exemplo.com", secret: "JBSWY3DPEHPK3PXP" });
    const url = new URL(uri);
    expect(url.protocol).toBe("otpauth:");
    expect(url.host).toBe("totp");
    expect(decodeURIComponent(url.pathname)).toBe(`/${BRAND_NAME}:ana+mei@exemplo.com`);
    expect(url.searchParams.get("secret")).toBe("JBSWY3DPEHPK3PXP");
    expect(url.searchParams.get("issuer")).toBe(BRAND_NAME);
    expect(url.searchParams.get("algorithm")).toBe("SHA1");
    expect(url.searchParams.get("digits")).toBe("6");
    expect(url.searchParams.get("period")).toBe("30");
  });
});
