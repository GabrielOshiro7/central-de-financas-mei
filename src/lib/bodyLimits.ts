// Teto do tamanho do corpo das requisicoes de escrita (seguranca, fase 2).
// Aplicado no src/proxy.ts, ANTES de a rota ler o corpo. O
// experimental.proxyClientMaxBodySize do Next nao serve: ele so trunca o
// corpo em silencio, nao recusa a requisicao.
const KB = 1024;
const MB = 1024 * KB;

// Padrao generoso para JSON de formularios (a maior venda possivel, com 100
// itens e 120 parcelas, fica muito abaixo disso).
export const DEFAULT_BODY_LIMIT_BYTES = 256 * KB;

// Excecoes: o confirm da importacao reenvia ate MAX_IMPORT_ROWS linhas em
// JSON, e o preview recebe a planilha (limite de 10 MB do arquivo + o
// envelope do multipart).
const BODY_LIMIT_BY_PATH: Record<string, number> = {
  "/api/financeiro/import/confirm": 5 * MB,
  "/api/financeiro/import/preview": 11 * MB,
};

export function bodyLimitFor(pathname: string): number {
  return BODY_LIMIT_BY_PATH[pathname] ?? DEFAULT_BODY_LIMIT_BYTES;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type BodyCheck = { ok: true } | { ok: false; status: 400 | 411 | 413; error: string };

// content-length ausente + transfer-encoding presente = corpo "chunked" de
// tamanho desconhecido: nao da para conferir o teto, entao recusa (411).
// Sem os dois headers (POST sem corpo, como o logout) segue normalmente.
export function checkBodySize(
  method: string,
  pathname: string,
  headers: { get(name: string): string | null }
): BodyCheck {
  if (!WRITE_METHODS.has(method.toUpperCase())) return { ok: true };

  const raw = headers.get("content-length");
  if (raw === null) {
    if (headers.get("transfer-encoding")) {
      return { ok: false, status: 411, error: "Tamanho da requisição não informado." };
    }
    return { ok: true };
  }

  const length = Number(raw);
  if (!Number.isFinite(length) || length < 0) {
    return { ok: false, status: 400, error: "Requisição inválida." };
  }
  if (length > bodyLimitFor(pathname)) {
    return { ok: false, status: 413, error: "Requisição grande demais." };
  }
  return { ok: true };
}
