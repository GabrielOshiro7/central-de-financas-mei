// Regras de telefone SEM biblioteca (nada de libphonenumber aqui): podem ser importadas por qualquer componente sem pesar
// no JavaScript do navegador. A biblioteca entra so em phone.ts (navegador, metadata "min", carregado sob demanda junto com
// o PhoneInput) e em phoneServer.ts (servidor, metadata "max").

// So digitos e a formatacao comum de telefone (espacos, "-", "(", ")", ".", "/" e "+"). Letras tornam o numero ambiguo
// (a biblioteca converte "FLOWERS" em digitos): nenhum atalho nem validacao positiva.
export const PHONE_TEXT = /^[\d\s().\-/+]+$/;

// Maximo de digitos de um numero (E.164): o campo nao aceita mais que isso.
export const MAX_NATIONAL_DIGITS = 15;

export const RECENT_COUNTRIES_LIMIT = 5;

export const DEFAULT_BUSINESS_COUNTRY = "JP" as const;

export const INVALID_PHONE_GENERIC = "Número de telefone inválido.";

export type PhoneCheck = { ok: true } | { ok: false; message: string };

// Campo do formulario/API a que um erro de numero se refere (a mensagem aparece junto dele).
export type PhoneFieldName = "phone" | "whatsapp" | "clientWhatsapp";

// O que vai ao navegador: SO codigos de pais (nunca numeros de telefone).
export type PhoneCountriesInfo = { recent: string[]; businessCountry: string };

export function onlyDigits(text: string): string {
  return text.replace(/\D/g, "");
}

// Codigos Nacionais (DDD) em uso no Brasil - lista oficial da Anatel (Plano Geral de Codigos Nacionais): 67 codigos.
// 20, 23, 25, 26, 29, 30, 36, 39, 40, 50, 52, 56 a 60, 70, 72, 76, 78, 80 e 90 NAO sao DDD.
export const BRAZIL_AREA_CODES: ReadonlySet<string> = new Set([
  "11", "12", "13", "14", "15", "16", "17", "18", "19", // Sao Paulo
  "21", "22", "24", "27", "28", // Rio de Janeiro e Espirito Santo
  "31", "32", "33", "34", "35", "37", "38", // Minas Gerais
  "41", "42", "43", "44", "45", "46", "47", "48", "49", // Parana e Santa Catarina
  "51", "53", "54", "55", // Rio Grande do Sul
  "61", "62", "63", "64", "65", "66", "67", "68", "69", // Centro-Oeste, Tocantins, Acre, Rondonia
  "71", "73", "74", "75", "77", "79", // Bahia e Sergipe
  "81", "82", "83", "84", "85", "86", "87", "88", "89", // Nordeste
  "91", "92", "93", "94", "95", "96", "97", "98", "99", // Norte e Maranhao
]);

// Numero ANTIGO (sem "+") numa empresa do Japao que e, na verdade, brasileiro: 10 ou 11 digitos, NAO comeca com "0" e os
// dois primeiros sao um DDD brasileiro. Nao ha conflito com o Japao: todo numero nacional japones comeca com "0", e um
// celular japones digitado sem o 0 comeca com 90/80/70, que nao sao DDD.
export function isLegacyBrazilianNumber(value: string, businessCountry: string): boolean {
  const text = value.trim();
  if (businessCountry !== "JP" || !text || text.startsWith("+") || !PHONE_TEXT.test(text)) return false;
  const digits = onlyDigits(text);
  return (digits.length === 10 || digits.length === 11) && !digits.startsWith("0") && BRAZIL_AREA_CODES.has(digits.slice(0, 2));
}

// Pais com que um numero antigo (sem "+") e interpretado: Brasil pela regra acima; senao o pais da empresa.
export function legacyPhoneCountry(value: string, businessCountry: string): string {
  return isLegacyBrazilianNumber(value, businessCountry) ? "BR" : businessCountry;
}
