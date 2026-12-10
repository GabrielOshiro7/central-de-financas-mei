import type { Currency, RecurringBillFrequency } from "@prisma/client";
import type { PageContext, SearchParams } from "@/lib/pageData/types";
import { paramString } from "@/lib/pageData/types";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { listVisibleCategories } from "@/lib/finance/categories";
import { resolvePeriodRange } from "@/lib/finance/period";
import {
  listBills,
  getBillSummary,
  hasAnyBillsEver,
  startOfBusinessToday,
  type BillFilters as BillQueryFilters,
  type BillSummary,
} from "@/lib/finance/bills/queries";
import { listRecurringBills } from "@/lib/finance/bills/mutations";
import { deriveBillStatus, type BillDirection, type BillDisplayStatus } from "@/lib/finance/bills/status";
import { formatRecurringBillFrequencyLabel } from "@/lib/finance/bills/format";
import { DUE_SOON_OPTIONS } from "@/lib/finance/bills/options";
import { decimalToString, serializeForClient, type Serialized } from "@/lib/serialize";
import { addDays, dbDateToKey, formatDateKey, startOfDayInstant, todayKey } from "@/lib/time/zoned";

const VALID_STATUSES = new Set<string>(["PENDING", "OVERDUE", "PAID", "CANCELLED"]);
const VALID_DUE = new Set<string>(DUE_SOON_OPTIONS.map((o) => o.value));

export type BillListPageParams = { direction: BillDirection; searchParams: SearchParams };

// Mesmo formato de BillRow (components/financeiro/BillTable.tsx).
export type BillListRow = {
  id: string;
  description: string;
  counterpartyName: string;
  categoryId: string;
  categoryName: string;
  // Vencimento, emissao e pagamento sao os dias gravados (F6b-2): "dd/mm/aaaa" para exibir e YYYY-MM-DD para o formulario.
  dueDateDisplay: string;
  dueDateInput: string;
  issueDateInput: string;
  // Dinheiro como string decimal.
  amount: string;
  displayStatus: BillDisplayStatus;
  paidOnDisplay: string | null;
  documentNumber: string;
  paymentMethod: string;
  bankAccount: string;
  costCenter: string;
  notes: string;
};

// Mesmo formato de RecurringBillRow (components/financeiro/RecurringBillTable.tsx).
export type RecurringBillListRow = {
  id: string;
  categoryId: string;
  categoryName: string;
  description: string;
  amount: string;
  frequencyLabel: string;
  frequency: RecurringBillFrequency;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  yearMonth: number | null;
  startDateDisplay: string;
  startDateInput: string;
  endDateDisplay: string | null;
  endDateInput: string;
  documentNumber: string;
  counterpartyName: string;
  paymentMethod: string;
  bankAccount: string;
  costCenter: string;
  notes: string;
  isActive: boolean;
};

export type BillListPageData = {
  direction: BillDirection;
  currency: Currency;
  // "Hoje" da empresa (YYYY-MM-DD), valor inicial dos formularios.
  todayKey: string;
  // false: nenhuma conta dessa direcao em toda a historia (estado vazio real).
  hasAnyEver: boolean;
  // Cartoes do topo: dinheiro como string decimal; vencido/hoje/proximos dias refletem o estado ATUAL, so `totalPaidAmount` segue o mes.
  summary: Serialized<BillSummary>;
  categories: { id: string; name: string }[];
  rows: BillListRow[];
  recurringRows: RecurringBillListRow[];
};

// Contas a pagar / a receber: mesma listagem pre-filtrada por direcao. Sincroniza as contas recorrentes e a conclusao
// automatica da Agenda (a prazo, ela gera parcelas a receber); lancamentos recorrentes nao entram.
export async function getBillListPageData(ctx: PageContext, params: BillListPageParams): Promise<BillListPageData> {
  const { business } = ctx;
  const { direction, searchParams } = params;
  // Relogio da empresa (fuso + agora): "hoje", vencimento e "vencendo em N dias" sao dias de calendario no fuso dela (F3b).
  const { clock } = await syncBusinessState(ctx, { entries: false });

  const statusParam = paramString(searchParams, "status");
  const displayStatus: BillDisplayStatus | undefined =
    statusParam && VALID_STATUSES.has(statusParam) ? (statusParam as BillDisplayStatus) : undefined;

  const categoryId = paramString(searchParams, "categoryId");
  const search = paramString(searchParams, "q");

  const dueParam = paramString(searchParams, "due");
  const dueOption = dueParam && VALID_DUE.has(dueParam) ? DUE_SOON_OPTIONS.find((o) => o.value === dueParam) : undefined;
  const dueRange = dueOption
    ? {
        start: startOfBusinessToday(clock),
        end: startOfDayInstant(addDays(todayKey(clock), dueOption.days + 1), clock.timeZone),
      }
    : undefined;

  const filters: BillQueryFilters = { direction, displayStatus, categoryId, search, dueRange, pageSize: 100 };

  const categoryType = direction === "PAYABLE" ? "EXPENSE" : "REVENUE";
  const paidRange = resolvePeriodRange("THIS_MONTH", clock);

  const [{ items }, hasAnyEver, summary, recurringBills, allCategories] = await Promise.all([
    listBills(business.id, filters, clock),
    hasAnyBillsEver(business.id, direction),
    getBillSummary(business.id, direction, paidRange, clock),
    listRecurringBills(business.id, direction),
    listVisibleCategories(business.id, categoryType),
  ]);

  return {
    direction,
    currency: business.currency,
    todayKey: todayKey(clock),
    hasAnyEver,
    summary: serializeForClient(summary),
    categories: allCategories.map((c) => ({ id: c.id, name: c.name })),
    rows: items.map((item) => ({
      id: item.id,
      description: item.description,
      counterpartyName: item.counterpartyName ?? "",
      categoryId: item.categoryId,
      categoryName: item.category.name,
      dueDateDisplay: formatDateKey(dbDateToKey(item.dueOn)),
      dueDateInput: dbDateToKey(item.dueOn),
      issueDateInput: item.issueOn ? dbDateToKey(item.issueOn) : "",
      amount: decimalToString(item.amount),
      displayStatus: deriveBillStatus(item, clock),
      paidOnDisplay: item.paidOn ? formatDateKey(dbDateToKey(item.paidOn)) : null,
      documentNumber: item.documentNumber ?? "",
      paymentMethod: item.paymentMethod ?? "",
      bankAccount: item.bankAccount ?? "",
      costCenter: item.costCenter ?? "",
      notes: item.notes ?? "",
    })),
    recurringRows: recurringBills.map((entry) => ({
      id: entry.id,
      categoryId: entry.categoryId,
      categoryName: entry.category.name,
      description: entry.description,
      amount: decimalToString(entry.amount),
      frequencyLabel: formatRecurringBillFrequencyLabel(entry),
      frequency: entry.frequency,
      dayOfWeek: entry.dayOfWeek,
      dayOfMonth: entry.dayOfMonth,
      yearMonth: entry.yearMonth,
      startDateDisplay: formatDateKey(dbDateToKey(entry.startOn)),
      startDateInput: dbDateToKey(entry.startOn),
      endDateDisplay: entry.endOn ? formatDateKey(dbDateToKey(entry.endOn)) : null,
      endDateInput: entry.endOn ? dbDateToKey(entry.endOn) : "",
      documentNumber: entry.documentNumber ?? "",
      counterpartyName: entry.counterpartyName ?? "",
      paymentMethod: entry.paymentMethod ?? "",
      bankAccount: entry.bankAccount ?? "",
      costCenter: entry.costCenter ?? "",
      notes: entry.notes ?? "",
      isActive: entry.isActive,
    })),
  };
}
