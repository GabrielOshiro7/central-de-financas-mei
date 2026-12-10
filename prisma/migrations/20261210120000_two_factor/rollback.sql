-- Rollback for 20261210120000_two_factor
-- Not executed automatically by Prisma - run manually (and a corresponding
-- "prisma migrate resolve --rolled-back 20261210120000_two_factor") only if
-- you actually need to revert this migration. Reverting turns OFF the two-factor
-- verification of every account (secrets, recovery codes and pending login
-- challenges are dropped) and deletes the audit rows of the five new actions
-- (PostgreSQL cannot drop a value from an enum, so the type is recreated).
-- Take a pg_dump of "users", "recovery_codes" and "audit_logs" first if that
-- history matters.

BEGIN;

DROP TABLE "login_challenges";
DROP TABLE "recovery_codes";

ALTER TABLE "users"
  DROP COLUMN "totp_last_used_step",
  DROP COLUMN "totp_pending_secret",
  DROP COLUMN "totp_secret",
  DROP COLUMN "two_factor_enabled_at";

DELETE FROM "audit_logs"
WHERE "action" IN ('TWO_FACTOR_ENABLED', 'TWO_FACTOR_DISABLED', 'TWO_FACTOR_FAILED', 'RECOVERY_CODE_USED', 'RECOVERY_CODES_REGENERATED');

ALTER TYPE "audit_action" RENAME TO "audit_action_old";
CREATE TYPE "audit_action" AS ENUM ('LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT', 'REGISTER', 'PASSWORD_CHANGED', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_COMPLETED', 'REAUTH_SUCCESS', 'REAUTH_FAILED', 'PROFILE_UPDATED', 'BUSINESS_UPDATED', 'TRANSACTION_DELETED', 'IMPORT_CONFIRMED');
ALTER TABLE "audit_logs" ALTER COLUMN "action" TYPE "audit_action" USING ("action"::text::"audit_action");
DROP TYPE "audit_action_old";

COMMIT;
