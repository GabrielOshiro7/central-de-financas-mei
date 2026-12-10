import { describe, expect, it } from "vitest";
import {
  RECOVERY_CODE_COUNT,
  formatRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
} from "@/lib/auth/recoveryCodes";

describe("codigos de recuperacao", () => {
  it("gera 10 codigos distintos no formato XXXX-XXXX-XXXX-XXXX", () => {
    const { display, hashes } = generateRecoveryCodes();
    expect(display).toHaveLength(RECOVERY_CODE_COUNT);
    expect(hashes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(display).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of display) expect(code).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
  });

  it("o hash e o SHA-256 (hex) do codigo normalizado e nunca contem o codigo", () => {
    const { display, hashes } = generateRecoveryCodes();
    display.forEach((code, i) => {
      const normalized = normalizeRecoveryCode(code);
      expect(normalized).not.toBeNull();
      expect(hashes[i]).toBe(hashRecoveryCode(normalized as string));
      expect(hashes[i]).toMatch(/^[0-9a-f]{64}$/);
      expect(hashes[i]).not.toContain(normalized as string);
    });
  });

  it("normaliza maiusculas, espacos e hifens: digitar como quiser da o mesmo hash", () => {
    const { display } = generateRecoveryCodes(1);
    const canonical = normalizeRecoveryCode(display[0]);
    expect(normalizeRecoveryCode(display[0].toLowerCase())).toBe(canonical);
    expect(normalizeRecoveryCode(display[0].replace(/-/g, " "))).toBe(canonical);
    expect(normalizeRecoveryCode(`  ${display[0].replace(/-/g, "")}  `)).toBe(canonical);
    expect(formatRecoveryCode(canonical as string)).toBe(display[0]);
  });

  it("recusa o que nao tem cara de codigo (sem consultar o banco)", () => {
    for (const input of ["", "123456", "ABCD-EFGH", "ABCD-EFGH-IJKL-MNO1", "ABCD-EFGH-IJKL-MNOPQ", "AAAA-BBBB-CCCC-DDD!"]) {
      expect(normalizeRecoveryCode(input)).toBeNull();
    }
  });
});
