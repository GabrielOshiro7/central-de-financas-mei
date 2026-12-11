import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

// Cifra de campos sensiveis no banco (seguranca, fase 3): documento do cliente (CPF/CNPJ), segredo
// do 2FA e o que vier depois. O banco guarda so o texto cifrado; quem vaza um dump do banco sem a
// chave nao le nada.
//
// - Uma unica chave mestra, FIELD_ENCRYPTION_KEY (32 bytes em base64), fora do banco: no .env em
//   desenvolvimento e nas variaveis do Railway em producao. Gerar com:
//     node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
//   Perder a chave = perder os dados cifrados. Trocar a chave exige recifrar tudo (o prefixo
//   "enc:v1:" existe para permitir uma v2 no futuro).
// - Da chave mestra saem, por HKDF, duas chaves independentes: uma para cifrar (AES-256-GCM) e uma
//   para o indice cego (HMAC-SHA256). O indice nunca revela a chave de cifra, e vice-versa.
// - `context` e o nome do campo (ex.: "client.document"). Entra como AAD do GCM: um texto cifrado
//   copiado de um campo para outro nao decifra (falha de autenticacao), mesmo com a mesma chave.
// - O indice cego (`blindIndex`) permite busca EXATA sem decifrar: o mesmo valor normalizado gera
//   sempre o mesmo hash, por finalidade (`purpose`). Busca por pedaco do valor nao e possivel.
// - Nunca loga a chave nem o texto claro; as mensagens de erro nao trazem nenhum dos dois.

export const FIELD_ENCRYPTION_KEY_ENV = "FIELD_ENCRYPTION_KEY";
const PREFIX = "enc:v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

type DerivedKeys = { raw: string; encryption: Buffer; index: Buffer };
let cached: DerivedKeys | null = null;

function derive(master: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), info, 32));
}

function keys(): DerivedKeys {
  const raw = process.env[FIELD_ENCRYPTION_KEY_ENV];
  if (!raw) {
    throw new Error(`[fieldCrypto] ${FIELD_ENCRYPTION_KEY_ENV} nao configurada (32 bytes em base64; ver .env.example).`);
  }
  if (cached && cached.raw === raw) return cached;
  const master = Buffer.from(raw, "base64");
  if (master.length !== 32) {
    throw new Error(`[fieldCrypto] ${FIELD_ENCRYPTION_KEY_ENV} precisa ter exatamente 32 bytes em base64.`);
  }
  cached = { raw, encryption: derive(master, "field-encryption:v1"), index: derive(master, "blind-index:v1") };
  return cached;
}

// Falha cedo (ex.: no boot ou num teste) se a chave estiver ausente ou com tamanho errado.
export function assertFieldEncryptionConfigured(): void {
  keys();
}

export function isEncryptedField(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encryptField(plaintext: string, context: string): string {
  const { encryption } = keys();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryption, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

// Lanca se o valor nao estiver no formato, se a chave for outra, se o `context` nao bater ou se o
// texto tiver sido alterado (o GCM autentica tudo). Quem chama decide o que fazer com dado legado.
export function decryptField(stored: string, context: string): string {
  if (!isEncryptedField(stored)) throw new Error("[fieldCrypto] valor nao esta cifrado.");
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) throw new Error("[fieldCrypto] formato de valor cifrado invalido.");
  const [iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, "base64url"));
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("[fieldCrypto] formato de valor cifrado invalido.");
  }
  const { encryption } = keys();
  const decipher = createDecipheriv("aes-256-gcm", encryption, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

// Hash deterministico para busca exata. `normalized` deve vir ja normalizado por quem chama (ex.: so
// os digitos do CPF), senao "123.456" e "123456" geram hashes diferentes. `purpose` separa os
// indices (o mesmo valor em finalidades diferentes gera hashes diferentes).
export function blindIndex(normalized: string, purpose: string): string {
  const { index } = keys();
  return createHmac("sha256", index).update(purpose, "utf8").update("\0").update(normalized, "utf8").digest("hex");
}
