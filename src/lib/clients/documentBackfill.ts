import { prisma } from "@/lib/db";
import { blindIndex, decryptField, encryptField, isEncryptedField } from "@/lib/crypto/fieldCrypto";
import { clientDocumentContext, normalizeClientDocument } from "@/lib/clients/document";

// Migra os documentos de clientes que ainda estao em TEXTO CLARO (gravados antes da cifra) e preenche
// o indice cego das linhas que ficaram sem ele. Chamado por `npm run clients:encrypt-documents`
// (scripts/encrypt-client-documents.ts). Regras:
// - IDEMPOTENTE: rodar de novo nao muda linha ja migrada (nao regrava o texto cifrado, que mudaria a cada
//   vez por causa do IV aleatorio); so processa o que falta.
// - EM LOTES, paginando por `id > ultimo` (nao por cursor do Prisma: a linha do cursor deixa de casar com o filtro
//   depois de migrada; e uma linha que nao muda nao pode prender o laco).
// - SEGURO CONTRA EDICAO SIMULTANEA: o update so vale se o `document` ainda for o que foi lido
//   (updateMany com a condicao); se o usuario editou no meio, a linha fica para a proxima rodada.
// - NAO loga documento: o resultado so tem contagens.

export type BackfillResult = {
  /** Linhas examinadas (com documento e algo a corrigir). */
  scanned: number;
  /** Linhas atualizadas (cifradas e/ou com hash preenchido). */
  updated: number;
  /** Linhas cifradas que nao decifram com a chave atual (nao alteradas). */
  failed: number;
  /** Linhas editadas por outra requisicao durante a leitura (ficam para a proxima rodada). */
  skipped: number;
};

export const BACKFILL_BATCH_SIZE = 500;

// `options.businessIds` restringe a empresas especificas (uso dos testes: outros testes em paralelo criam
// clientes em texto claro e nao podem ser migrados no meio). Sem ele, migra o banco todo (o script).
export async function encryptLegacyClientDocuments(
  batchSize: number = BACKFILL_BATCH_SIZE,
  options: { businessIds?: string[] } = {}
): Promise<BackfillResult> {
  const result: BackfillResult = { scanned: 0, updated: 0, failed: 0, skipped: 0 };
  let cursor: string | undefined;

  for (;;) {
    const rows = await prisma.client.findMany({
      where: {
        ...(cursor ? { id: { gt: cursor } } : {}),
        ...(options.businessIds ? { businessId: { in: options.businessIds } } : {}),
        document: { not: null },
        OR: [{ NOT: { document: { startsWith: "enc:v1:" } } }, { documentHash: null }],
      },
      select: { id: true, businessId: true, document: true, documentHash: true },
      orderBy: { id: "asc" },
      take: batchSize,
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    for (const row of rows) {
      result.scanned += 1;
      const stored = row.document as string;
      // Contexto e indice sao por empresa: usa o businessId da propria linha.
      const context = clientDocumentContext(row.businessId);

      let plain: string;
      if (isEncryptedField(stored)) {
        try {
          plain = decryptField(stored, context);
        } catch {
          result.failed += 1;
          continue;
        }
      } else {
        plain = stored;
      }

      const trimmed = plain.trim();
      const normalized = trimmed ? normalizeClientDocument(trimmed) : "";
      const nextHash = normalized ? blindIndex(normalized, context) : null;
      const nextDocument = !trimmed ? null : isEncryptedField(stored) ? stored : encryptField(trimmed, context);

      if (nextDocument === stored && nextHash === row.documentHash) continue;

      const { count } = await prisma.client.updateMany({
        where: { id: row.id, document: stored },
        data: { document: nextDocument, documentHash: nextHash },
      });
      if (count === 1) result.updated += 1;
      else result.skipped += 1;
    }

    if (rows.length < batchSize) break;
  }

  return result;
}
