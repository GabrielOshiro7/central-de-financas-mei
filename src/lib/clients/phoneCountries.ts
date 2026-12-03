import { prisma } from "@/lib/db";
import { isCountryCode, recentCountriesFrom } from "@/lib/phone/phoneServer";
import { DEFAULT_BUSINESS_COUNTRY, RECENT_COUNTRIES_LIMIT, type PhoneCountriesInfo } from "@/lib/phone/rules";

// Quantos clientes (os mais recentemente alterados) sao olhados para achar os paises usados por ultimo.
const CLIENTS_SCANNED = 200;

// Paises do telefone/WhatsApp para o PhoneInput: os USADOS POR ULTIMO nos clientes da empresa (numeros salvos com "+" em
// phone/whatsapp, do cliente alterado mais recentemente para o mais antigo; paises distintos, ate 5); sem nenhum, o pais
// da empresa. Calculado AQUI, no servidor: ao navegador vai so a lista de CODIGOS DE PAIS (ex.: ["BR","JP"]), nunca os
// numeros. A empresa vem da sessao (quem chama), nunca de parametro do cliente.
export async function getPhoneCountries(businessId: string, businessCountry: string): Promise<PhoneCountriesInfo> {
  const country = isCountryCode(businessCountry) ? businessCountry : DEFAULT_BUSINESS_COUNTRY;
  const clients = await prisma.client.findMany({
    where: { businessId, OR: [{ whatsapp: { startsWith: "+" } }, { phone: { startsWith: "+" } }] },
    orderBy: { updatedAt: "desc" },
    take: CLIENTS_SCANNED,
    select: { whatsapp: true, phone: true },
  });
  // Dentro de um cliente, o WhatsApp vem antes do telefone.
  const values = clients.flatMap((client) => [client.whatsapp, client.phone].filter((value): value is string => Boolean(value)));
  const recent = recentCountriesFrom(values, RECENT_COUNTRIES_LIMIT);
  return { recent: recent.length > 0 ? recent : [country], businessCountry: country };
}
