-- Rollback for 20261210110000_client_document_encryption
-- Not executed automatically by Prisma - run manually (and a corresponding
-- "prisma migrate resolve --rolled-back 20261210110000_client_document_encryption")
-- only if you actually need to revert this migration.
--
-- ATENCAO: este rollback so remove o indice e a coluna do hash. Se o codigo novo
-- ou o script clients:encrypt-documents ja gravou documentos cifrados
-- ("enc:v1:..."), eles CONTINUAM cifrados em "clients.document" - o codigo
-- antigo nao os decifra e mostraria o texto cifrado. Antes de voltar o codigo,
-- decifre-os (com a FIELD_ENCRYPTION_KEY) ou restaure os documentos de um backup.

BEGIN;

DROP INDEX "clients_business_id_document_hash_idx";
ALTER TABLE "clients" DROP COLUMN "document_hash";

COMMIT;
