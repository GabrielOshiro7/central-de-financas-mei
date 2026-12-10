// Regras que dependem da libphonenumber-js, escritas UMA vez: o navegador as monta com o metadata "min" (phone.ts) e o
// servidor com o "max" (phoneServer.ts). Este arquivo so importa TIPOS da biblioteca (nada vai para o pacote).
import type { CountryCode, PhoneNumber } from "libphonenumber-js/core";
import { INVALID_PHONE_GENERIC, PHONE_TEXT, legacyPhoneCountry, type PhoneCheck } from "@/lib/phone/rules";

export type PhoneLibrary = {
  parse: (text: string, defaultCountry?: CountryCode) => PhoneNumber | undefined;
  // Codigo de discagem de um texto "+..." ainda incompleto.
  typingCallingCode: (text: string) => string | undefined;
  countries: () => CountryCode[];
  callingCodeOf: (country: CountryCode) => string;
  // metadata.country_calling_codes: codigo de discagem -> paises (o primeiro e o principal).
  callingCodes: Record<string, string[]>;
};

export function createPhoneRules(library: PhoneLibrary) {
  const countryCodes = new Set<string>(library.countries());
  let regionNames: Intl.DisplayNames | undefined;

  function isCountryCode(code: string): code is CountryCode {
    return countryCodes.has(code);
  }

  // Nome do pais em portugues (Intl.DisplayNames, sem lista escrita a mao).
  function countryName(country: CountryCode): string {
    try {
      regionNames ??= new Intl.DisplayNames(["pt-BR"], { type: "region" });
      return regionNames.of(country) ?? country;
    } catch {
      return country;
    }
  }

  // Pais principal de um codigo de discagem (+1 -> US, +44 -> GB).
  function mainCountryForCallingCode(callingCode: string): CountryCode | undefined {
    const first = library.callingCodes[callingCode]?.[0];
    return first && isCountryCode(first) ? first : undefined;
  }

  function invalidPhoneMessage(country: CountryCode): string {
    return `Número inválido para ${countryName(country)} (+${library.callingCodeOf(country)}).`;
  }

  // Valor salvo com "+" precisa ser um numero valido; vazio e valor antigo (sem "+", pais desconhecido) passam como estao.
  // A exigencia depende do metadata de quem montou: o "max" (servidor) e rigoroso; o "min" (navegador) so barra o que e
  // claramente invalido - o servidor tem a palavra final.
  function checkInternational(value: string): PhoneCheck {
    const text = value.trim();
    if (!text.startsWith("+")) return { ok: true };
    const parsed = PHONE_TEXT.test(text) ? library.parse(text) : undefined;
    if (parsed?.isValid()) return { ok: true };
    const callingCode = parsed?.countryCallingCode ?? library.typingCallingCode(text);
    const country = parsed?.country ?? (callingCode ? mainCountryForCallingCode(callingCode) : undefined);
    return { ok: false, message: country ? invalidPhoneMessage(country) : INVALID_PHONE_GENERIC };
  }

  // Numero antigo (sem "+") interpretado com o pais da empresa (ou Brasil, pela regra do DDD numa empresa japonesa).
  function parseLegacy(value: string, businessCountry: string): PhoneNumber | undefined {
    const text = value.trim();
    if (!text || text.startsWith("+") || !PHONE_TEXT.test(text)) return undefined;
    const country = legacyPhoneCountry(text, businessCountry);
    return isCountryCode(country) ? library.parse(text, country) : undefined;
  }

  // Como o numero aparece: com "+", como salvo; antigo, formatado se valido; senao como foi digitado.
  function displayPhone(value: string, businessCountry: string): string {
    const text = value.trim();
    const parsed = parseLegacy(text, businessCountry);
    return parsed?.isValid() ? parsed.formatNational() : text;
  }

  return { isCountryCode, countryName, mainCountryForCallingCode, invalidPhoneMessage, checkInternational, parseLegacy, displayPhone };
}
