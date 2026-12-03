// SO NO SERVIDOR (metadata "max" da libphonenumber-js, o rigoroso): validacao ao salvar, atalho do WhatsApp, formatacao
// do cartao da agenda (componente de servidor) e paises usados recentemente. NUNCA importar de um componente "use client":
// tests/unit/phone/bundleBoundaries.test.ts garante isso.
import { AsYouType, getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";
import metadata from "libphonenumber-js/max/metadata";
import { PHONE_TEXT, RECENT_COUNTRIES_LIMIT, type PhoneCheck } from "@/lib/phone/rules";
import { createPhoneRules } from "@/lib/phone/shared";

export type { CountryCode };

const rules = createPhoneRules({
  parse: (text, country) => parsePhoneNumberFromString(text, country),
  typingCallingCode: (text) => {
    const typing = new AsYouType();
    typing.input(text);
    return typing.getCallingCode();
  },
  countries: getCountries,
  callingCodeOf: getCountryCallingCode,
  callingCodes: (metadata as unknown as { country_calling_codes: Record<string, string[]> }).country_calling_codes,
});

export const { isCountryCode, countryName, mainCountryForCallingCode, invalidPhoneMessage, displayPhone, parseLegacy } = rules;

// Validacao rigorosa de um valor com "+" ("Numero invalido para <Pais> (+codigo)."); vazio e antigo (sem "+") passam.
export const checkSavedPhone = rules.checkInternational;

// So o que MUDOU e validado: um numero antigo ou estranho ja salvo nunca impede editar o resto do cadastro.
export function checkChangedPhone(next: string | null | undefined, stored: string | null | undefined): PhoneCheck {
  const value = (next ?? "").trim();
  if (value === (stored ?? "").trim()) return { ok: true };
  return rules.checkInternational(value);
}

// Numero salvo -> pais e numero E.164 SE for valido; com "+" qualquer pais; antigo (sem "+") pelo pais da empresa (ou
// Brasil pela regra do DDD numa empresa japonesa). Letras: nunca.
export function validE164(value: string, businessCountry: string): string | null {
  const text = value.trim();
  const parsed = text.startsWith("+") ? (PHONE_TEXT.test(text) ? parsePhoneNumberFromString(text) : undefined) : rules.parseLegacy(text, businessCountry);
  return parsed?.isValid() ? parsed.number : null;
}

// Paises dos numeros salvos com "+", na ordem recebida (do mais recente), sem repetir, ate o limite.
export function recentCountriesFrom(values: string[], limit = RECENT_COUNTRIES_LIMIT): CountryCode[] {
  const out: CountryCode[] = [];
  for (const value of values) {
    const text = value.trim();
    if (!text.startsWith("+")) continue;
    const parsed = PHONE_TEXT.test(text) ? parsePhoneNumberFromString(text) : undefined;
    const country = parsed ? (parsed.country ?? rules.mainCountryForCallingCode(parsed.countryCallingCode)) : undefined;
    if (country && !out.includes(country)) out.push(country);
    if (out.length >= limit) break;
  }
  return out;
}
