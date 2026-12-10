-- Documento do cliente cifrado (seguranca, fase 3).
-- Coluna nova com o indice cego (HMAC-SHA256, hex) do documento normalizado: permite busca exata sem
-- guardar o CPF/CNPJ em texto claro. A coluna "document" continua `text` e passa a guardar o texto
-- cifrado ("enc:v1:..."); linhas antigas em texto claro seguem validas ate rodar
-- `npm run clients:encrypt-documents`, que cifra e preenche o hash em lotes.

-- AlterTable
ALTER TABLE "clients" ADD COLUMN     "document_hash" TEXT;

-- CreateIndex
CREATE INDEX "clients_business_id_document_hash_idx" ON "clients"("business_id", "document_hash");
