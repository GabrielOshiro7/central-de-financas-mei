import { createHash, randomBytes } from "node:crypto";
import { base32Encode } from "@/lib/auth/totp";

// Codigos de recuperacao do 2FA (para quem perdeu o celular). Funcoes puras; quem grava e consome
// no banco e src/lib/auth/twoFactor.ts.
//
// - 10 por lote, mostrados UMA unica vez; o banco guarda so o SHA-256 (hex) do codigo normalizado.
// - 10 bytes aleatorios (80 bits) em base32 = 16 caracteres, exibidos em 4 grupos de 4
//   ("ABCD-EFGH-IJKL-MNOP"). 80 bits tornam inviavel adivinhar a partir do hash (um SHA-256 sem sal
//   so e seguro para segredo com entropia alta; uma senha escolhida por gente nao seria).
// - Normalizar = maiusculas, sem espacos nem hifens: quem digita "abcd efgh..." ou cola com hifen acerta.

export const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_BYTES = 10;
const RECOVERY_CODE_LENGTH = 16;
const NORMALIZED_PATTERN = /^[A-Z2-7]{16}$/;

export function formatRecoveryCode(normalized: string): string {
  return normalized.match(/.{1,4}/g)?.join("-") ?? normalized;
}

// Devolve o codigo normalizado ou null quando nao tem o formato de um codigo (nem consulta o banco).
export function normalizeRecoveryCode(input: string): string | null {
  const normalized = input.replace(/[\s-]/g, "").toUpperCase();
  return normalized.length === RECOVERY_CODE_LENGTH && NORMALIZED_PATTERN.test(normalized) ? normalized : null;
}

export function hashRecoveryCode(normalized: string): string {
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

// Lote novo: o texto para mostrar ao usuario e o hash para gravar, na mesma ordem.
export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): { display: string[]; hashes: string[] } {
  const display: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const normalized = base32Encode(randomBytes(RECOVERY_CODE_BYTES));
    display.push(formatRecoveryCode(normalized));
    hashes.push(hashRecoveryCode(normalized));
  }
  return { display, hashes };
}
