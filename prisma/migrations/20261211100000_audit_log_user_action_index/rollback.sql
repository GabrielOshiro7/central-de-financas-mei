-- Rollback for 20261211100000_audit_log_user_action_index
-- Not executed automatically by Prisma - run manually (and a corresponding
-- "prisma migrate resolve --rolled-back 20261211100000_audit_log_user_action_index")
-- only if you actually need to revert this migration. Only drops the index: no data is
-- touched. The 2FA lock check keeps working (slower) on the other audit_logs indexes.

BEGIN;

DROP INDEX "audit_logs_user_id_action_created_at_idx";

COMMIT;
