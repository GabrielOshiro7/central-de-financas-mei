-- Bloqueio persistente do 2FA (seguranca, fase 3): isTwoFactorLocked conta os TWO_FACTOR_FAILED de um
-- usuario nas ultimas 24 h (WHERE user_id = ? AND action = 'TWO_FACTOR_FAILED' AND created_at >= ?).
-- Os indices existentes (user_id, created_at) e (action, created_at) nao cobrem os tres filtros.

-- CreateIndex
CREATE INDEX "audit_logs_user_id_action_created_at_idx" ON "audit_logs"("user_id", "action", "created_at");
