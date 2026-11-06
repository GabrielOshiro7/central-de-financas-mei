import { isIP } from "net";

// IP do cliente para os limites de tentativas (seguranca, fase 1).
//
// Headers como X-Forwarded-For podem ser preenchidos pelo proprio cliente;
// so um header que o proxy da hospedagem SOBRESCREVE e confiavel. Por isso o
// header e escolhido pela variavel de ambiente TRUSTED_IP_HEADER (no Railway:
// "x-real-ip"), e trocar de hospedagem e trocar a variavel, nao o codigo.
//
// - Variavel definida: usa SO esse header, o valor inteiro (sem cortar por
//   virgula) e so se for um IP valido; senao "unknown".
// - Nao definida em producao: "unknown" - nunca confia num header forjavel.
//   Os limites por conta continuam valendo; o limite por IP vira um balde
//   unico para todos ate a variavel ser configurada.
// - Nao definida fora de producao (dev e testes): primeiro valor de
//   X-Forwarded-For, para poder simular IPs diferentes.
export const UNKNOWN_IP = "unknown";

function validIpOrUnknown(value: string | null | undefined): string {
  const candidate = value?.trim();
  return candidate && isIP(candidate) !== 0 ? candidate : UNKNOWN_IP;
}

export function getClientIp(request: Request): string {
  const trustedHeader = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();

  if (trustedHeader) {
    return validIpOrUnknown(request.headers.get(trustedHeader));
  }

  if (process.env.NODE_ENV === "production") {
    return UNKNOWN_IP;
  }

  return validIpOrUnknown(request.headers.get("x-forwarded-for")?.split(",")[0]);
}
