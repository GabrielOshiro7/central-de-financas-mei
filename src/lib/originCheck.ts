// Checagem de Origin nas rotas de escrita (CSRF em profundidade, seguranca
// fase 2). Hoje o cookie de sessao e sameSite=lax, o que ja barra a maioria
// dos POST entre sites; isto e a segunda camada: um navegador SEMPRE manda o
// header Origin em requisicoes cross-origin de escrita e o site atacante nao
// consegue forja-lo, entao um Origin diferente do host que recebeu a
// requisicao e recusado.
//
// - Sem Origin (curl, testes, chamadas servidor-a-servidor): passa - nao e
//   navegador, e a protecao continua sendo o sameSite do cookie.
// - "Origin: null" (iframe sandbox, alguns redirects): recusa em escrita.
// - Compara com Host e com X-Forwarded-Host (o proxy da hospedagem pode
//   reescrever o Host); nenhum dos dois e controlavel por uma pagina de
//   outro site.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export type OriginCheck = { ok: true } | { ok: false; error: string };

type HeaderReader = { get(name: string): string | null };

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
}

export function checkSameOrigin(method: string, headers: HeaderReader): OriginCheck {
  if (SAFE_METHODS.has(method.toUpperCase())) return { ok: true };

  const origin = headers.get("origin");
  if (origin === null) return { ok: true };

  const originHost = hostOf(origin);
  const allowedHosts = [headers.get("host"), headers.get("x-forwarded-host")?.split(",")[0]]
    .map((h) => h?.trim().toLowerCase())
    .filter((h): h is string => Boolean(h));

  if (originHost && allowedHosts.includes(originHost)) return { ok: true };
  return { ok: false, error: "Origem da requisição não permitida." };
}
