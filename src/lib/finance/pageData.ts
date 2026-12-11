import type { Currency, EntrySource, FinancialEntryType } from "@prisma/client";
import type { PageContext, SearchParams } from "@/lib/pageData/types";
import { paramString } from "@/lib/pageData/types";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { listTransactions } from "@/lib/finance/queries";
import { isBillLinkedEntry } from "@/lib/finance/mutations";
import { listVisibleCategories } from "@/lib/finance/categories";
import { resolvePeriodRange, resolvePeriodParams, type CustomRange, type PeriodKey } from "@/lib/finance/period";
import { NEW_ENTRY_LABELS } from "@/lib/finance/options";
import { decimalToString } from "@/lib/serialize";
import { dbDateToKey, formatDateKey, todayKey } from "@/lib/time/zoned";

const VALID_SOURCES = new Set<string>(["MANUAL", "IMPORT"]);

export type TransactionListPageParams = { type: FinancialEntryType; searchParams: SearchParams };

// Mesmo formato de TransactionRow (components/financeiro/TransactionTable.tsx).
export type TransactionListRow = {
  id: string;
  type: FinancialEntryType;
  // Dia do lancamento ("dd/mm/aaaa") e o mesmo dia como YYYY-MM-DD (valor do <input type="date">).
  occurredAtDisplay: string;
  occurredAtInput: string;
  description: string;
  categoryId: string;
  categoryName: string;
  // Dinheiro como string decimal.
  amount: string;
  notes: string;
  source: EntrySource;
  // Lancamento gerado pelo pagamento de uma conta: somente leitura, com o link de onde reverter.
  billLink: { href: string; label: "Ver conta" | "Ver venda" } | null;
};

export type TransactionListPageData = {
  type: FinancialEntryType;
  currency: Currency;
  // "Hoje" da empresa (YYYY-MM-DD), valor inicial dos formularios.
  todayKey: string;
  // Texto do botao de criar ("Nova receita" / "Nova despesa").
  newEntryLabel: string;
  period: { key: PeriodKey; customRange: CustomRange | null };
  // Categorias visiveis do tipo da aba: servem ao filtro (id, name) e aos modais de criar/editar (id, name, type).
  categories: { id: string; name: string; type: FinancialEntryType }[];
  rows: TransactionListRow[];
};

// Receitas / Despesas: mesma listagem pre-filtrada por tipo. Sincroniza os lancamentos recorrentes e a conclusao
// automatica da Agenda (a venda de um atendimento concluido gera a receita do dia); contas recorrentes nao entram.
export async function getTransactionListPageData(ctx: PageContext, params: TransactionListPageParams): Promise<TransactionListPageData> {
  const { business } = ctx;
  const { type, searchParams } = params;
  // Periodo, datas exibidas e "hoje" do formulario no fuso da empresa (F3a/F4).
  const { clock } = await syncBusinessState(ctx, { bills: false });

  const { effectivePeriod, customRange } = resolvePeriodParams({
    period: paramString(searchParams, "period"),
    start: paramString(searchParams, "start"),
    end: paramString(searchParams, "end"),
  });

  const categoryId = paramString(searchParams, "categoryId");
  const sourceParam = paramString(searchParams, "source");
  const source = sourceParam && VALID_SOURCES.has(sourceParam) ? (sourceParam as EntrySource) : undefined;

  const today = todayKey(clock);
  const range = resolvePeriodRange(effectivePeriod, clock, customRange);

  const [{ items }, categories] = await Promise.all([
    listTransactions(business.id, { type, categoryId, source, range, pageSize: 100 }, clock.timeZone),
    listVisibleCategories(business.id, type),
  ]);

  return {
    type,
    currency: business.currency,
    todayKey: today,
    newEntryLabel: NEW_ENTRY_LABELS[type],
    period: { key: effectivePeriod, customRange: customRange ?? null },
    categories: categories.map((c) => ({ id: c.id, name: c.name, type: c.type })),
    rows: items.map((item) => ({
      id: item.id,
      type: item.type,
      // Dia do lancamento = occurredOn (Etapa F6a-2), sem conversao de fuso.
      occurredAtDisplay: formatDateKey(dbDateToKey(item.occurredOn)),
      occurredAtInput: dbDateToKey(item.occurredOn),
      description: item.description,
      categoryId: item.categoryId,
      categoryName: item.category.name,
      amount: decimalToString(item.amount),
      notes: item.notes ?? "",
      source: item.source,
      billLink: !isBillLinkedEntry(item)
        ? null
        : item.bill?.saleId
          ? { href: `/vendas/${item.bill.saleId}`, label: "Ver venda" }
          : {
              href: `/financeiro/${item.type === "REVENUE" ? "receber" : "pagar"}?${new URLSearchParams({ status: "PAID", q: item.description })}`,
              label: "Ver conta",
            },
    })),
  };
}
