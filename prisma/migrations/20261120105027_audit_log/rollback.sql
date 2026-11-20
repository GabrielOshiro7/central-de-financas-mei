-- Rollback for 20261120105027_audit_log
-- Not executed automatically by Prisma - run manually (and a corresponding
-- "prisma migrate resolve --rolled-back 20261120105027_audit_log") only if
-- you actually need to revert this migration. The migration is purely
-- additive (one new table and one new enum, no other table depends on
-- them), so dropping them loses only the audit trail itself - take a
-- pg_dump of "audit_logs" first if that history matters.

BEGIN;

DROP TABLE "audit_logs";
DROP TYPE "audit_action";

COMMIT;
