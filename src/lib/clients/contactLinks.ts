import { displayPhone, validE164 } from "@/lib/phone/phoneServer";
import { PHONE_TEXT } from "@/lib/phone/rules";

// Atalhos de contato do cliente ("Ligar" e "WhatsApp") a partir do telefone/WhatsApp salvo. Funcoes puras, sem rede, usadas
// SO NO SERVIDOR (o cartao da agenda e componente de servidor): o sistema so monta o link; quem liga ou conversa e o usuario.
//
// O valor novo e salvo com o codigo do pais ("+55 11 91234 5678", escolhido no PhoneInput); o antigo e texto livre sem "+".

function digitsOf(raw: string): string | null {
  const text = raw.trim();
  if (!PHONE_TEXT.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  return digits ? digits : null;
}

// "tel:" so com digitos; o "+" inicial e preservado. Vale para QUALQUER numero (de qualquer pais).
//   "090-1234-5678" -> tel:09012345678   |   "+55 11 91234 5678" -> tel:+5511912345678
export function telHref(raw: string): string | null {
  const digits = digitsOf(raw);
  if (!digits) return null;
  return `tel:${raw.trim().startsWith("+") ? "+" : ""}${digits}`;
}

// Digitos internacionais (E.164 sem o "+") para o wa.me, ou null quando nao ha certeza do numero (isValid, metadata "max"):
//  - valor com "+": qualquer pais;
//  - valor antigo, sem "+": pelo pais da empresa (`country`); numa empresa japonesa, um numero de 10/11 digitos sem 0 e com
//    DDD brasileiro e tratado como Brasil (rules.ts).
// Letras ou outros simbolos ("ramal 12") deixam o numero ambiguo: sem atalho.
export function whatsappDigits(raw: string, country: string): string | null {
  return validE164(raw, country)?.slice(1) ?? null;
}

export function whatsappHref(raw: string, country: string): string | null {
  const digits = whatsappDigits(raw, country);
  return digits ? `https://wa.me/${digits}` : null;
}

export type ClientContact = { display: string; telHref: string | null; whatsappHref: string | null };

// O que o cartao do agendamento mostra: com WhatsApp, o numero dele e os dois atalhos; sem WhatsApp mas com telefone, o
// telefone so com "Ligar"; sem nenhum dos dois (ou sem cliente), nada. O numero aparece como salvo (com "+", legivel); um
// numero antigo, sem "+", aparece formatado para o pais da empresa se for valido, senao como foi digitado.
export function contactFor(client: { whatsapp: string | null; phone: string | null } | null, country: string): ClientContact | null {
  if (!client) return null;
  const whatsapp = client.whatsapp?.trim();
  if (whatsapp) return { display: displayPhone(whatsapp, country), telHref: telHref(whatsapp), whatsappHref: whatsappHref(whatsapp, country) };
  const phone = client.phone?.trim();
  if (phone) return { display: displayPhone(phone, country), telHref: telHref(phone), whatsappHref: null };
  return null;
}
