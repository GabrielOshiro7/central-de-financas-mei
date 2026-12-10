import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { BRAND_NAME } from "@/lib/brand";

// TOTP (RFC 6238) para o 2FA por app autenticador, so com node:crypto (sem dependencia). Funcoes
// puras: nao tocam no banco nem no Next. O que persiste (segredo cifrado, anti-replay) fica em
// src/lib/auth/twoFactor.ts.
//
// Parametros fixos, os que Google Authenticator, Authy, 1Password etc. aceitam: HMAC-SHA1, passo
// de 30 s, 6 digitos, segredo de 20 bytes (160 bits, o tamanho da saida do SHA-1) em base32.

export const TOTP_SECRET_BYTES = 20;
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
// Tolerancia a relogio desencontrado e a digitar devagar: aceita o passo anterior e o seguinte.
export const TOTP_WINDOW_STEPS = 1;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

// Aceita minusculas, espacos e hifens (o app mostra o segredo em grupos); lanca em caractere invalido.
export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error("[totp] base32 invalido.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

// Segredo novo, em base32 (o formato que o usuario digita a mao e que vai na URI otpauth).
export function generateTotpSecret(): string {
  return base32Encode(randomBytes(TOTP_SECRET_BYTES));
}

// Passo de tempo (T da RFC): quantos periodos de 30 s se passaram desde 1970.
export function totpStepAt(nowMs: number, periodSeconds: number = TOTP_PERIOD_SECONDS): number {
  return Math.floor(nowMs / 1000 / periodSeconds);
}

// Codigo do passo `step` (HOTP da RFC 4226 com o passo como contador).
export function generateTotpCode(secret: Buffer | string, step: number, digits: number = TOTP_DIGITS): string {
  const key = typeof secret === "string" ? base32Decode(secret) : secret;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export type TotpVerification = { ok: true; step: number } | { ok: false };

// Confere `code` contra os passos de now-1 a now+1. Duas travas:
// - tempo constante: os tres candidatos sao sempre calculados e comparados com timingSafeEqual
//   (sem `return` no primeiro acerto), entao o tempo nao diz qual passo bateu nem quantos digitos.
// - anti-replay: so vale um passo MAIOR que `lastUsedStep` (o ultimo aceito para este usuario). O
//   mesmo codigo, ou o de um passo anterior ao ja usado, e recusado mesmo estando na janela. Quem
//   chama persiste o `step` devolvido (twoFactor.ts faz isso de forma atomica).
export function verifyTotpCode(params: {
  secret: Buffer | string;
  code: string;
  nowMs: number;
  lastUsedStep?: number | null;
  digits?: number;
}): TotpVerification {
  const digits = params.digits ?? TOTP_DIGITS;
  const submitted = params.code.replace(/\s/g, "");
  const wellFormed = submitted.length === digits && /^\d+$/.test(submitted);
  // Mesmo malformado, calcula e compara algo do mesmo tamanho: o caminho de execucao nao muda.
  const candidate = Buffer.from(wellFormed ? submitted : "0".repeat(digits));
  const current = totpStepAt(params.nowMs);
  const last = params.lastUsedStep ?? -1;

  let accepted: number | null = null;
  for (let offset = -TOTP_WINDOW_STEPS; offset <= TOTP_WINDOW_STEPS; offset += 1) {
    const step = current + offset;
    const expected = Buffer.from(generateTotpCode(params.secret, step, digits));
    const matches = timingSafeEqual(candidate, expected) && wellFormed;
    if (matches && step > last && (accepted === null || step > accepted)) accepted = step;
  }
  return accepted === null ? { ok: false } : { ok: true, step: accepted };
}

// URI otpauth:// (formato do Google Authenticator, lido por todos os apps) que o frontend
// transforma em QR code. O emissor e o nome da marca; o e-mail identifica a conta no app.
// O rotulo vai codificado (encodeURIComponent) e os dois pontos entre emissor e conta sao literais.
export function buildOtpauthUri(params: { email: string; secret: string; issuer?: string }): string {
  const issuer = params.issuer ?? BRAND_NAME;
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(params.email)}`;
  const query = new URLSearchParams({
    secret: params.secret,
    issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}
