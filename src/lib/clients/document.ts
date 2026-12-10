import { blindIndex, decryptField, encryptField, isEncryptedField } from "@/lib/crypto/fieldCrypto";

// Documento do cliente (CPF/CNPJ ou equivalente de outro pais) - seguranca, fase 3.
//
// - GRAVACAO: a coluna `clients.document` guarda o texto CIFRADO (AES-256-GCM, "enc:v1:...") e
//   `clients.document_hash` guarda o indice cego (HMAC) do documento NORMALIZADO, para busca exata.
//   Toda escrita passa por `documentColumns` - nunca grave `document` direto.
// - LEITURA: toda leitura passa por `readClientDocument`/`withReadableDocument` (camada src/lib), nunca
//   no componente. Linha antiga em texto claro (sem o prefixo "enc:v1:") e devolvida como esta ate o
//   script `npm run clients:encrypt-documents` cifra-la. Texto cifrado que nao decifra (chave errada,
//   dado adulterado) LANCA: devolver vazio faria o proximo "salvar" apagar o documento do cliente.
// - BUSCA: so igualdade exata do documento normalizado (`documentSearchClause`). Busca por pedaco nao
//   existe mais (nao da para fazer sobre texto cifrado).

export const CLIENT_DOCUMENT_CONTEXT = "client.document";

// Forma canonica para comparar documentos: letras e digitos, em maiusculas. "123.456.789-09",
// "12345678909" e "123 456 789 09" viram o mesmo valor; o CNPJ alfanumerico ("12.ABC.345/01DE-35")
// tambem. Sem validar o numero (o cadastro aceita documento de qualquer pais).
export function normalizeClientDocument(value: string): string {
  return value.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export type DocumentColumns = { document: string | null; documentHash: string | null };

// Colunas a gravar para o documento recebido do formulario. Vazio (ou so espacos) grava null nos dois.
// Um valor sem nenhuma letra/digito (ex.: "---") e guardado cifrado, mas sem hash (nao ha o que buscar).
export function documentColumns(value: string | null | undefined): DocumentColumns {
  const trimmed = value?.trim();
  if (!trimmed) return { document: null, documentHash: null };
  const normalized = normalizeClientDocument(trimmed);
  return {
    document: encryptField(trimmed, CLIENT_DOCUMENT_CONTEXT),
    documentHash: normalized ? blindIndex(normalized, CLIENT_DOCUMENT_CONTEXT) : null,
  };
}

// Valor guardado -> texto claro. null continua null; texto claro antigo passa como esta.
export function readClientDocument(stored: string | null): string | null {
  if (stored === null) return null;
  return isEncryptedField(stored) ? decryptField(stored, CLIENT_DOCUMENT_CONTEXT) : stored;
}

// Mesma linha, com `document` legivel. Use em toda consulta que devolve clientes para uma pagina/rota.
export function withReadableDocument<T extends { document: string | null }>(client: T): T {
  return { ...client, document: readClientDocument(client.document) };
}

// Condicao de busca por documento para o `OR` de `listClients`: igualdade do hash do termo normalizado.
// null quando o termo nao tem letra nem digito (nada a buscar).
export function documentSearchClause(term: string): { documentHash: string } | null {
  const normalized = normalizeClientDocument(term);
  return normalized ? { documentHash: blindIndex(normalized, CLIENT_DOCUMENT_CONTEXT) } : null;
}
