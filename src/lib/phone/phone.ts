// Telefone NO NAVEGADOR (metadata "min" da libphonenumber-js: o menor). So o PhoneInputField importa este arquivo, e ele e
// carregado sob demanda (ao abrir o cadastro de cliente ou o popup da agenda). Serve a mascara, a conversao para o valor
// salvo e uma checagem enquanto o usuario digita, que so barra o claramente invalido; quem valida de verdade e o servidor
// (phoneServer.ts, metadata "max"). "min" e nao "mobile": o "mobile" recusa os fixos japoneses.
//
// O usuario escolhe o pais (codigo +55, +81...) e digita o numero; o valor salvo e o internacional legivel
// ("+55 11 91234 5678"), para o atalho WhatsApp sempre funcionar.
import { AsYouType, getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";
// O MESMO modulo de metadata que "libphonenumber-js/min" ja carrega (nao duplica): so para o pais principal de um codigo.
import metadata from "libphonenumber-js/min/metadata";
import { MAX_NATIONAL_DIGITS, PHONE_TEXT, legacyPhoneCountry, onlyDigits } from "@/lib/phone/rules";
import { createPhoneRules } from "@/lib/phone/shared";

export type { CountryCode };

function typingCallingCode(text: string): string | undefined {
  const typing = new AsYouType();
  typing.input(text);
  return typing.getCallingCode();
}

const rules = createPhoneRules({
  parse: (text, country) => parsePhoneNumberFromString(text, country),
  typingCallingCode,
  countries: getCountries,
  callingCodeOf: getCountryCallingCode,
  callingCodes: (metadata as unknown as { country_calling_codes: Record<string, string[]> }).country_calling_codes,
});

export const { isCountryCode, countryName, mainCountryForCallingCode, invalidPhoneMessage, displayPhone } = rules;

// Checagem enquanto o usuario digita (frouxa: o servidor tem a palavra final).
export const checkTypedPhone = rules.checkInternational;

export function callingCodeOf(country: CountryCode): string {
  return getCountryCallingCode(country);
}

// --- Opcoes do select ----------------------------------------------------------------------------------------------

export type CountryOption = { code: CountryCode; name: string; callingCode: string; label: string };

// "Brasil +55".
export function countryOption(country: CountryCode): CountryOption {
  const name = rules.countryName(country);
  const callingCode = callingCodeOf(country);
  return { code: country, name, callingCode, label: `${name} +${callingCode}` };
}

let allOptions: CountryOption[] | null = null;

// Todos os paises que a biblioteca suporta, em ordem alfabetica (pt-BR). Montadas so no navegador (o PhoneInputField
// nunca e renderizado no servidor), entao nao ha diferenca de texto entre servidor e cliente.
export function allCountryOptions(): CountryOption[] {
  allOptions ??= getCountries()
    .map(countryOption)
    .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  return allOptions;
}

// --- Mascara e valor salvo ------------------------------------------------------------------------------------------

// Parte nacional com mascara para o pais (AsYouType): BR "(11) 91234-5678", JP "090-1234-5678", Toyohashi "0532-12-3456".
export function formatNationalDigits(country: CountryCode, text: string): string {
  const digits = onlyDigits(text).slice(0, MAX_NATIONAL_DIGITS);
  return digits ? new AsYouType(country).input(digits) : "";
}

// Valor a salvar para (pais, parte nacional digitada): vazio -> ""; numero valido -> formato internacional legivel
// ("+55 11 91234 5678"); incompleto/invalido -> "+<ddi><digitos>" (a checagem recusa). Interpretado como "+<ddi><digitos>"
// (nunca como numero nacional): o prefixo de discagem internacional do pais ("010" no Japao) jamais e confundido com
// digitos do numero, e o zero inicial nacional ("090") e aceito.
export function phoneValueFor(country: CountryCode, national: string): string {
  const digits = onlyDigits(national).slice(0, MAX_NATIONAL_DIGITS);
  if (!digits) return "";
  const international = `+${callingCodeOf(country)}${digits}`;
  const parsed = parsePhoneNumberFromString(international);
  return parsed?.isValid() ? parsed.formatInternational() : international;
}

export type PhoneState = { country: CountryCode; national: string };

// "+55 11 91234-5678" (colado ou digitado com "+") -> pais do numero e a parte nacional com mascara; null se nao da para
// saber o pais. `preferred` desempata codigos compartilhados (+1) com o pais ja selecionado.
export function splitInternational(text: string, preferred?: CountryCode): PhoneState | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("+") || !PHONE_TEXT.test(trimmed)) return null;
  const sameCode = (callingCode: string) => (preferred && callingCodeOf(preferred) === callingCode ? preferred : undefined);
  const parsed = parsePhoneNumberFromString(trimmed);
  if (parsed) {
    // Codigo compartilhado (+1): se o numero nao diz o pais, vale o ja selecionado (se for do mesmo codigo).
    const country = parsed.country ?? sameCode(parsed.countryCallingCode) ?? rules.mainCountryForCallingCode(parsed.countryCallingCode);
    if (country) return { country, national: formatNationalDigits(country, parsed.formatNational()) };
  }
  const callingCode = typingCallingCode(trimmed);
  if (!callingCode) return null;
  const typing = new AsYouType();
  typing.input(trimmed);
  const country = typing.getCountry() ?? sameCode(callingCode) ?? rules.mainCountryForCallingCode(callingCode);
  if (!country) return null;
  return { country, national: formatNationalDigits(country, onlyDigits(trimmed).slice(callingCode.length)) };
}

// Estado inicial do campo para o valor salvo (pais selecionado + o que aparece no campo):
//  - vazio -> o pais padrao (1o recente, ou o da empresa);  - com "+" -> o pais desse numero;
//  - antigo sem "+" -> o pais da empresa (ou Brasil pela regra do DDD, numa empresa japonesa), formatado se valido.
export function initialPhoneState(value: string, businessCountry: string, defaultCountry: CountryCode): PhoneState {
  const trimmed = value.trim();
  if (!trimmed) return { country: defaultCountry, national: "" };
  if (trimmed.startsWith("+")) return splitInternational(trimmed, defaultCountry) ?? { country: defaultCountry, national: trimmed };
  const legacy = legacyPhoneCountry(trimmed, businessCountry);
  return { country: rules.isCountryCode(legacy) ? legacy : defaultCountry, national: rules.displayPhone(trimmed, businessCountry) };
}
