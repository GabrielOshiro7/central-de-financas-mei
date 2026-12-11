-- Rollback for 20261210100000_cross_business_guards
-- Not executed automatically by Prisma - run manually (and a corresponding
-- "prisma migrate resolve --rolled-back 20261210100000_cross_business_guards")
-- only if you actually need to revert this migration. The migration only adds
-- triggers and functions (no table, column or data changes), so dropping them
-- loses nothing; the app-level checks in src/lib keep working on their own.

BEGIN;

DROP TRIGGER "cb_guard_financial_entries" ON "financial_entries";
DROP TRIGGER "cb_guard_recurring_entries" ON "recurring_entries";
DROP TRIGGER "cb_guard_bills" ON "bills";
DROP TRIGGER "cb_guard_recurring_bills" ON "recurring_bills";
DROP TRIGGER "cb_guard_sales" ON "sales";
DROP TRIGGER "cb_guard_sale_items" ON "sale_items";
DROP TRIGGER "cb_guard_appointments" ON "appointments";
DROP TRIGGER "cb_guard_appointment_services" ON "appointment_services";

DROP FUNCTION "cb_guard_financial_entries"();
DROP FUNCTION "cb_guard_recurring_entries"();
DROP FUNCTION "cb_guard_bills"();
DROP FUNCTION "cb_guard_recurring_bills"();
DROP FUNCTION "cb_guard_sales"();
DROP FUNCTION "cb_guard_sale_items"();
DROP FUNCTION "cb_guard_appointments"();
DROP FUNCTION "cb_guard_appointment_services"();
DROP FUNCTION "cb_raise"(text, text);

COMMIT;

-- Auditoria do legado (opcional, so leitura): linhas que JA apontam para outra
-- empresa e que os triggers nao validam. Cada consulta deve devolver 0.
--
--   SELECT count(*) FROM financial_entries f JOIN categories c ON c.id = f.category_id
--     WHERE c.business_id IS NOT NULL AND c.business_id <> f.business_id;
--   SELECT count(*) FROM financial_entries f JOIN recurring_entries r ON r.id = f.recurring_entry_id WHERE r.business_id <> f.business_id;
--   SELECT count(*) FROM financial_entries f JOIN bills b ON b.id = f.bill_id WHERE b.business_id <> f.business_id;
--   SELECT count(*) FROM recurring_entries x JOIN categories c ON c.id = x.category_id
--     WHERE c.business_id IS NOT NULL AND c.business_id <> x.business_id;
--   SELECT count(*) FROM bills x JOIN categories c ON c.id = x.category_id
--     WHERE c.business_id IS NOT NULL AND c.business_id <> x.business_id;
--   SELECT count(*) FROM bills x JOIN recurring_bills r ON r.id = x.recurring_bill_id WHERE r.business_id <> x.business_id;
--   SELECT count(*) FROM bills x JOIN sales s ON s.id = x.sale_id WHERE s.business_id <> x.business_id;
--   SELECT count(*) FROM recurring_bills x JOIN categories c ON c.id = x.category_id
--     WHERE c.business_id IS NOT NULL AND c.business_id <> x.business_id;
--   SELECT count(*) FROM sales x JOIN clients c ON c.id = x.client_id WHERE c.business_id <> x.business_id;
--   SELECT count(*) FROM sales x JOIN categories c ON c.id = x.category_id
--     WHERE c.business_id IS NOT NULL AND c.business_id <> x.business_id;
--   SELECT count(*) FROM sales x JOIN appointments a ON a.id = x.appointment_id WHERE a.business_id <> x.business_id;
--   SELECT count(*) FROM sale_items i JOIN sales s ON s.id = i.sale_id JOIN products p ON p.id = i.product_id WHERE p.business_id <> s.business_id;
--   SELECT count(*) FROM appointments x JOIN clients c ON c.id = x.client_id WHERE c.business_id <> x.business_id;
--   SELECT count(*) FROM appointments x JOIN categories c ON c.id = x.category_id
--     WHERE c.business_id IS NOT NULL AND c.business_id <> x.business_id;
--   SELECT count(*) FROM appointments x JOIN sales s ON s.id = x.sale_id WHERE s.business_id <> x.business_id;
--   SELECT count(*) FROM appointment_services i JOIN appointments a ON a.id = i.appointment_id JOIN products p ON p.id = i.product_id WHERE p.business_id <> a.business_id;
