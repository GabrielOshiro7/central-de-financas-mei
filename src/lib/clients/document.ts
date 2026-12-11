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
// - AMARRADO A EMPRESA: o contexto da cifra (AAD) e a finalidade do indice cego levam o id da empresa
//   (`client.document:<businessId>`). Assim o mesmo CPF em duas empresas gera hashes diferentes (quem le o
//   banco nao correlaciona empresas) e um texto cifrado copiado para o cliente de outra empresa nao decifra.
//   Nao ha compatibilidade com o contexto antigo (so "client.document"): nunca houve dado real cifrado com
//   ele, so bancos de teste.

const CLIENT_DOCUMENT_CONTEXT_PREFIX = "client.document";

export function clientDocumentContext(businessId: string): string {
  return `${CLIENT_DOCUMENT_CONTEXT_PREFIX}:${businessId}`;
}

// Forma canonica para comparar documentos: letras e digitos, em maiusculas. "123.456.789-09",
// "12345678909" e "123 456 789 09" viram o mesmo valor; o CNPJ alfanumerico ("12.ABC.345/01DE-35")
// tambem. Sem validar o numero (o cadastro aceita documento de qualquer pais).
export function normalizeClientDocument(value: string): string {
  return value.normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export type DocumentColumns = { document: string | null; documentHash: string | null };

// Colunas a gravar para o documento recebido do formulario. Vazio (ou so espacos) grava null nos dois.
// Um valor sem nenhuma letra/digito (ex.: "---") e guardado cifrado, mas sem hash (nao ha o que buscar).
export function documentColumns(businessId: string, value: string | null | undefined): DocumentColumns {
  const trimmed = value?.trim();
  if (!trimmed) return { document: null, documentHash: null };
  const normalized = normalizeClientDocument(trimmed);
  const context = clientDocumentContext(businessId);
  return {
    document: encryptField(trimmed, context),
    documentHash: normalized ? blindIndex(normalized, context) : null,
  };
}

// Valor guardado -> texto claro. null continua null; texto claro antigo passa como esta.
export function readClientDocument(businessId: string, stored: string | null): string | null {
  if (stored === null) return null;
  return isEncryptedField(stored) ? decryptField(stored, clientDocumentContext(businessId)) : stored;
}

// Mesma linha, com `document` legivel. Use em toda consulta que devolve clientes para uma pagina/rota.
export function withReadableDocument<T extends { document: string | null }>(businessId: string, client: T): T {
  return { ...client, document: readClientDocument(businessId, client.document) };
}

// Condicao de busca por documento para o `OR` de `listClients`: igualdade do hash do termo normalizado.
// null quando o termo nao tem letra nem digito (nada a buscar).
export function documentSearchClause(businessId: string, term: string): { documentHash: string } | null {
  const normalized = normalizeClientDocument(term);
  return normalized ? { documentHash: blindIndex(normalized, clientDocumentContext(businessId)) } : null;
}
