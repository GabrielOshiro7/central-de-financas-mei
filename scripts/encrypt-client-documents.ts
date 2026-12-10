import "dotenv/config";
import { encryptLegacyClientDocuments } from "../src/lib/clients/documentBackfill";
import { assertFieldEncryptionConfigured } from "../src/lib/crypto/fieldCrypto";
import { prisma } from "../src/lib/db";

// `npm run clients:encrypt-documents`: cifra o documento (CPF/CNPJ) dos clientes que ainda estao em texto
// claro e preenche o indice cego usado na busca. Idempotente (pode rodar quantas vezes quiser). Usa o
// DATABASE_URL do ambiente (.env); para outro banco, passe-o na linha de comando. Nunca imprime documento.
async function main() {
  assertFieldEncryptionConfigured();
  const databaseName = new URL(process.env.DATABASE_URL ?? "postgresql://x/(nenhum)").pathname.replace(/^\//, "");
  console.log(`Cifrando documentos de clientes no banco "${databaseName}"...`);
  const result = await encryptLegacyClientDocuments();
  console.log(
    `Concluido: ${result.scanned} linha(s) examinada(s), ${result.updated} atualizada(s), ` +
      `${result.skipped} ignorada(s) por edicao simultanea, ${result.failed} que nao decifram.`
  );
  if (result.skipped > 0) console.log("Rode de novo para pegar as linhas ignoradas.");
  if (result.failed > 0) {
    console.error("Ha documentos cifrados que nao decifram com a FIELD_ENCRYPTION_KEY atual (chave trocada?).");
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    // So o nome do erro: a mensagem de um erro do Prisma pode trazer valores das linhas.
    console.error("Falha ao cifrar os documentos:", error instanceof Error ? error.name : "erro desconhecido");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
