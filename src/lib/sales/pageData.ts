import type { Currency, SaleStatus } from "@prisma/client";
import type { PageContext, SearchParams } from "@/lib/pageData/types";
import { paramString } from "@/lib/pageData/types";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { resolvePeriodRange, resolvePeriodParams, type CustomRange, type PeriodKey } from "@/lib/finance/period";
import {
  listSales,
  getSalesSummary,
  hasAnySalesEver,
  countSalesByPaymentGroup,
  type SaleFilters as SaleQueryFilters,
  type SalePaymentGroupCounts,
} from "@/lib/sales/queries";
import {
  LEGACY_PAYMENT_GROUP_PARAM,
  SALE_PAYMENT_GROUP_EMPTY,
  parseSalePaymentGroup,
  type SalePaymentGroup,
} from "@/lib/sales/paymentGroups";
import { deriveSalePaymentStatus, type SalePaymentStatus } from "@/lib/sales/calculations";
import { dbDateToKey, formatDateKey, todayKey } from "@/lib/time/zoned";
import { decimalToString } from "@/lib/serialize";

const VALID_STATUS = new Set<string>(["DRAFT", "CONFIRMED", "CANCELLED", "COMPLETED"]);

export type VendasPageParams = { searchParams: SearchParams };

// Mesmo formato de SaleRow (components/vendas/SaleTable.tsx).
export type VendasSaleRow = {
  id: string;
  saleNumber: number;
  clientName: string;
  // Dia da venda ("dd/mm/aaaa") e o mesmo dia como YYYY-MM-DD.
  saleDateDisplay: string;
  saleDay: string;
  // Dinheiro como string decimal.
  total: string;
  paymentMethod: string;
  status: SaleStatus;
  paymentStatus: SalePaymentStatus;
};

export type VendasPageData =
  // ?pagamento=em-aberto (nome antigo): o page.tsx chama redirect(location), mantendo os demais filtros.
  | { kind: "redirect"; location: string }
  | {
      kind: "ok";
      currency: Currency;
      // false: nenhuma venda em toda a historia da empresa (estado vazio real).
      hasAnyEver: boolean;
      period: { key: PeriodKey; customRange: CustomRange | null };
      // Grupo de situacao de pagamento escolhido (?pagamento=) e a mensagem do estado vazio dele.
      paymentGroup: SalePaymentGroup | null;
      emptyMessage: string | null;
      summary: {
        salesCount: number;
        totalRevenue: string;
        // null: nenhuma venda no periodo.
        averageTicket: string | null;
        totalReceived: string;
        // A receber = a vencer + vencido, das vendas do periodo; `overdueAmount` e a parte que ja venceu.
        openAmount: string;
        overdueAmount: string;
        hasOverdue: boolean;
      };
      // Contagem por grupo respeitando Pesquisar, Periodo e Status (nao o proprio grupo).
      paymentCounts: SalePaymentGroupCounts;
      rows: VendasSaleRow[];
    };

export async function getVendasPageData(ctx: PageContext, params: VendasPageParams): Promise<VendasPageData> {
  const { business } = ctx;
  const { searchParams } = params;

  // ?pagamento=em-aberto (nome antigo do grupo, hoje "A vencer"): redireciona
  // para o novo valor, mantendo os demais filtros.
  const legacyPayment = paramString(searchParams, "pagamento");
  if (legacyPayment && legacyPayment in LEGACY_PAYMENT_GROUP_PARAM) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (typeof value === "string") query.set(key, value);
      else value?.forEach((item) => query.append(key, item));
    }
    query.set("pagamento", LEGACY_PAYMENT_GROUP_PARAM[legacyPayment as keyof typeof LEGACY_PAYMENT_GROUP_PARAM]);
    return { kind: "redirect", location: `/vendas?${query.toString()}` };
  }

  // Agenda A5: conclui os atendimentos de dias ja encerrados antes de ler (as vendas deles aparecem aqui).
  const { clock } = await syncBusinessState(ctx, { entries: false, bills: false });

  // Mesma leitura e mesma validacao de Receitas/Despesas, inclusive o "Personalizado" (inicio <= fim).
  const { effectivePeriod, customRange } = resolvePeriodParams({
    period: paramString(searchParams, "period"),
    start: paramString(searchParams, "start"),
    end: paramString(searchParams, "end"),
  });
  // Datas no fuso da empresa; "Este mes"/"Este ano" cobrem o mes/ano INTEIRO (inclui vendas com data futura).
  const range = resolvePeriodRange(effectivePeriod, clock, customRange);

  const search = paramString(searchParams, "q");
  const statusParam = paramString(searchParams, "status");
  const status = statusParam && VALID_STATUS.has(statusParam) ? (statusParam as SaleStatus) : undefined;

  // Situacao de pagamento (?pagamento=atrasadas): filtrada no servidor sobre as
  // parcelas, com o "hoje" da empresa.
  const paymentGroup = parseSalePaymentGroup(paramString(searchParams, "pagamento"));
  const today = todayKey(clock);
  const listFilters: SaleQueryFilters = { period: { start: range.start, end: range.end }, search, status };

  const [{ items }, summary, hasAnyEver, paymentCounts] = await Promise.all([
    listSales(business.id, { ...listFilters, paymentGroup: paymentGroup ? { group: paymentGroup, today } : undefined, pageSize: 100 }, clock.timeZone),
    getSalesSummary(business.id, range, clock),
    hasAnySalesEver(business.id),
    countSalesByPaymentGroup(business.id, listFilters, clock.timeZone, today),
  ]);

  // Card "A receber": o que ainda nao foi recebido das vendas do periodo (a
  // vencer + vencido) e, a parte, quanto ja venceu.
  const openAmount = summary.totalPending.plus(summary.totalOverdue);

  return {
    kind: "ok",
    currency: business.currency,
    hasAnyEver,
    period: { key: effectivePeriod, customRange: customRange ?? null },
    paymentGroup: paymentGroup ?? null,
    emptyMessage: paymentGroup ? SALE_PAYMENT_GROUP_EMPTY[paymentGroup] : null,
    summary: {
      salesCount: summary.salesCount,
      totalRevenue: decimalToString(summary.totalRevenue),
      averageTicket: summary.averageTicket ? decimalToString(summary.averageTicket) : null,
      totalReceived: decimalToString(summary.totalReceived),
      openAmount: decimalToString(openAmount),
      overdueAmount: decimalToString(summary.totalOverdue),
      hasOverdue: summary.totalOverdue.greaterThan(0),
    },
    paymentCounts,
    rows: items.map((sale) => {
      const saleDay = dbDateToKey(sale.saleOn); // dia da venda (F6c)
      return {
        id: sale.id,
        saleNumber: sale.saleNumber,
        clientName: sale.client.name,
        saleDateDisplay: formatDateKey(saleDay),
        saleDay,
        total: decimalToString(sale.total),
        paymentMethod: sale.paymentMethod ?? "",
        status: sale.status,
        paymentStatus: deriveSalePaymentStatus(sale.bills, clock),
      };
    }),
  };
}
