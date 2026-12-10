-- Guarda no banco contra ligacao entre empresas (seguranca fase 3, isolamento).
--
-- O codigo (assertClientBelongsToBusiness, assertCategoryMatches,
-- assertProductsBelongToBusiness...) ja confere que o id vindo do corpo da
-- requisicao e da empresa da sessao, mas nada no banco impedia uma linha de
-- apontar para um registro de OUTRA empresa: um caminho de escrita novo que
-- esquecesse a checagem (ou uma corrida entre a checagem e a gravacao) ligaria
-- os dados de uma empresa a um cliente/produto/categoria de outra. Estes
-- triggers sao a segunda camada.
--
-- Regra: uma linha com business_id so pode apontar para registros da MESMA
-- empresa. Excecao: categoria global do sistema (categories.business_id NULL),
-- que e de todas. Em tabela filha sem business_id proprio (itens de venda,
-- servicos de agendamento) compara-se a empresa do PAI com a do referenciado.
--
-- Detalhes:
-- - So barra quando o registro referenciado EXISTE e e de outra empresa. Id
--   inexistente passa por aqui e cai na FK de sempre (P2003), sem mudar o
--   comportamento atual.
-- - Dispara em INSERT e em UPDATE OF <colunas FK>: o ON DELETE SET NULL do
--   Postgres e um UPDATE que grava NULL (NULL nao referencia ninguem, passa).
--   Excluir uma empresa (ON DELETE CASCADE) nao dispara nada.
-- - Erro fixo e reconhecivel: mensagem 'cross_business_reference', SQLSTATE
--   'CB001', DETAIL "<tabela>.<coluna>". O codigo da aplicacao nunca devolve
--   isso ao cliente (as checagens de src/lib respondem "nao encontrado" antes);
--   se aparecer, e bug ou ataque e cai no erro generico (toClientErrorMessage).
-- - Nao valida linhas que ja existem. Para auditar o legado, veja as consultas
--   no rollback.sql.
-- - Triggers e funcoes nao aparecem no schema.prisma (o Prisma nao os modela):
--   `prisma migrate dev` nao os enxerga nem os remove.

CREATE FUNCTION "cb_raise"(tbl text, col text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'cross_business_reference'
    USING ERRCODE = 'CB001', DETAIL = format('%s.%s points to a record of another business', tbl, col);
END;
$$;

-- financial_entries: category_id, recurring_entry_id, bill_id
CREATE FUNCTION "cb_guard_financial_entries"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "categories" r WHERE r."id" = NEW."category_id" AND r."business_id" IS NOT NULL AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('financial_entries', 'category_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "recurring_entries" r WHERE r."id" = NEW."recurring_entry_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('financial_entries', 'recurring_entry_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "bills" r WHERE r."id" = NEW."bill_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('financial_entries', 'bill_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_financial_entries"
  BEFORE INSERT OR UPDATE OF "business_id", "category_id", "recurring_entry_id", "bill_id" ON "financial_entries"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_financial_entries"();

-- recurring_entries: category_id
CREATE FUNCTION "cb_guard_recurring_entries"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "categories" r WHERE r."id" = NEW."category_id" AND r."business_id" IS NOT NULL AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('recurring_entries', 'category_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_recurring_entries"
  BEFORE INSERT OR UPDATE OF "business_id", "category_id" ON "recurring_entries"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_recurring_entries"();

-- bills: category_id, recurring_bill_id, sale_id
CREATE FUNCTION "cb_guard_bills"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "categories" r WHERE r."id" = NEW."category_id" AND r."business_id" IS NOT NULL AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('bills', 'category_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "recurring_bills" r WHERE r."id" = NEW."recurring_bill_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('bills', 'recurring_bill_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "sales" r WHERE r."id" = NEW."sale_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('bills', 'sale_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_bills"
  BEFORE INSERT OR UPDATE OF "business_id", "category_id", "recurring_bill_id", "sale_id" ON "bills"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_bills"();

-- recurring_bills: category_id
CREATE FUNCTION "cb_guard_recurring_bills"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "categories" r WHERE r."id" = NEW."category_id" AND r."business_id" IS NOT NULL AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('recurring_bills', 'category_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_recurring_bills"
  BEFORE INSERT OR UPDATE OF "business_id", "category_id" ON "recurring_bills"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_recurring_bills"();

-- sales: client_id, category_id, appointment_id (rastro do agendamento)
CREATE FUNCTION "cb_guard_sales"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "clients" r WHERE r."id" = NEW."client_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('sales', 'client_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "categories" r WHERE r."id" = NEW."category_id" AND r."business_id" IS NOT NULL AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('sales', 'category_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "appointments" r WHERE r."id" = NEW."appointment_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('sales', 'appointment_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_sales"
  BEFORE INSERT OR UPDATE OF "business_id", "client_id", "category_id", "appointment_id" ON "sales"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_sales"();

-- sale_items (sem business_id proprio): a empresa e a da venda (sale_id)
CREATE FUNCTION "cb_guard_sale_items"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "products" r JOIN "sales" p ON p."id" = NEW."sale_id"
    WHERE r."id" = NEW."product_id" AND r."business_id" <> p."business_id"
  ) THEN
    PERFORM "cb_raise"('sale_items', 'product_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_sale_items"
  BEFORE INSERT OR UPDATE OF "sale_id", "product_id" ON "sale_items"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_sale_items"();

-- appointments: client_id, category_id, sale_id
CREATE FUNCTION "cb_guard_appointments"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "clients" r WHERE r."id" = NEW."client_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('appointments', 'client_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "categories" r WHERE r."id" = NEW."category_id" AND r."business_id" IS NOT NULL AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('appointments', 'category_id');
  END IF;
  IF EXISTS (SELECT 1 FROM "sales" r WHERE r."id" = NEW."sale_id" AND r."business_id" <> NEW."business_id") THEN
    PERFORM "cb_raise"('appointments', 'sale_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_appointments"
  BEFORE INSERT OR UPDATE OF "business_id", "client_id", "category_id", "sale_id" ON "appointments"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_appointments"();

-- appointment_services (sem business_id proprio): a empresa e a do agendamento.
-- appointment_installments nao tem FK para nenhuma outra tabela de empresa
-- alem do proprio agendamento (pai), entao nao precisa de guarda.
CREATE FUNCTION "cb_guard_appointment_services"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "products" r JOIN "appointments" p ON p."id" = NEW."appointment_id"
    WHERE r."id" = NEW."product_id" AND r."business_id" <> p."business_id"
  ) THEN
    PERFORM "cb_raise"('appointment_services', 'product_id');
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "cb_guard_appointment_services"
  BEFORE INSERT OR UPDATE OF "appointment_id", "product_id" ON "appointment_services"
  FOR EACH ROW EXECUTE FUNCTION "cb_guard_appointment_services"();
