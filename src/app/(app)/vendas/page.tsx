import Link from "next/link";
import { redirect } from "next/navigation";
import type { SaleStatus } from "@prisma/client";
import { requireOnboardedUser } from "@/lib/auth/guards";
import { resolvePeriodRange, resolvePeriodParams } from "@/lib/finance/period";
import { listSales, getSalesSummary, hasAnySalesEver, countSalesByPaymentGroup, type SaleFilters as SaleQueryFilters } from "@/lib/sales/queries";
import { LEGACY_PAYMENT_GROUP_PARAM, SALE_PAYMENT_GROUP_EMPTY, parseSalePaymentGroup } from "@/lib/sales/paymentGroups";
import { deriveSalePaymentStatus } from "@/lib/sales/calculations";
import { formatMoney } from "@/lib/money";
import { MetricCard } from "@/components/dashboard/MetricCard";
import { SaleFilters } from "@/components/vendas/SaleFilters";
import { SalePaymentFilter } from "@/components/vendas/SalePaymentFilter";
import { SaleTable, type SaleRow } from "@/components/vendas/SaleTable";
import { CREATE_BUTTON_CLASS, CreateButtonContent } from "@/components/CreateButton";
import { clockFor, dbDateToKey, formatDateKey, todayKey } from "@/lib/time/zoned";
import { autoCompleteDueAppointments } from "@/lib/agenda/autoComplete";

// Titulo da aba/janela (WCAG 2.4.2): descreve a pagina; o sufixo vem do template do layout raiz.
export const metadata = { title: "Vendas" };

type SearchParams = { [key: string]: string | string[] | undefined };

function paramString(searchParams: SearchParams, key: string): string | undefined {
  const value = searchParams[key];
  return typeof value === "string" ? value : undefined;
}

const VALID_STATUS = new Set<string>(["DRAFT", "CONFIRMED", "CANCELLED", "COMPLETED"]);

const newSaleButtonClass =
  "bg-gray-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-gray-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200";

export default async function VendasPage(props: PageProps<"/vendas">) {
  const searchParams = await props.searchParams;
  const { business } = await requireOnboardedUser();

  // ?pagamento=em-aberto (nome antigo do grupo, hoje "A vencer"): redireciona
  // para o novo valor, mantendo os demais filtros.
  const legacyPayment = paramString(searchParams, "pagamento");
  if (legacyPayment && legacyPayment in LEGACY_PAYMENT_GROUP_PARAM) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (typeof value === "string") params.set(key, value);
      else value?.forEach((item) => params.append(key, item));
    }
    params.set("pagamento", LEGACY_PAYMENT_GROUP_PARAM[legacyPayment as keyof typeof LEGACY_PAYMENT_GROUP_PARAM]);
    redirect(`/vendas?${params.toString()}`);
  }

  const now = new Date();
  // Mesma leitura e mesma validacao de Receitas/Despesas, inclusive o "Personalizado" (inicio <= fim).
  const { effectivePeriod, customRange } = resolvePeriodParams({
    period: paramString(searchParams, "period"),
    start: paramString(searchParams, "start"),
    end: paramString(searchParams, "end"),
  });
  const clock = clockFor(business, now);
  // Agenda A5: conclui os atendimentos de dias ja encerrados antes de ler.
  await autoCompleteDueAppointments(business.id, clock);
  // Datas no fuso da empresa; "Este mes"/"Este ano" cobrem o mes/ano INTEIRO (inclui vendas com data futura).
  const range = resolvePeriodRange(effectivePeriod, clock, customRange);

  const search = paramString(searchParams, "q");
  const statusParam = paramString(searchParams, "status");
  const status = statusParam && VALID_STATUS.has(statusParam) ? (statusParam as SaleStatus) : undefined;

  // Situacao de pagamento (?pagamento=atrasadas): filtrada no servidor sobre as
  // parcelas, com o "hoje" da empresa. As contagens dos grupos respeitam os
  // demais filtros (Pesquisar, Periodo, Status da venda).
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
  const overdueAmount = summary.totalOverdue;

  const rows: SaleRow[] = items.map((sale) => ({
    id: sale.id,
    saleNumber: sale.saleNumber,
    clientName: sale.client.name,
    saleDateDisplay: formatDateKey(dbDateToKey(sale.saleOn)), // dia da venda (F6c)
    total: sale.total.toString(),
    paymentMethod: sale.paymentMethod ?? "",
    status: sale.status,
    paymentStatus: deriveSalePaymentStatus(sale.bills, clock),
  }));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-neutral-100">Vendas</h1>
        {hasAnyEver && (
          <Link href="/vendas/nova" className={CREATE_BUTTON_CLASS}>
            <CreateButtonContent label="Nova venda" />
          </Link>
        )}
      </div>

      {!hasAnyEver ? (
        <div className="flex flex-col items-center justify-center gap-3 border border-dashed border-gray-300 bg-white px-6 py-16 text-center text-sm text-gray-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400">
          <p>Nenhuma venda encontrada.</p>
          <Link href="/vendas/nova" className={newSaleButtonClass}>
            Registrar venda
          </Link>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
            <MetricCard label="Vendas no período" value={String(summary.salesCount)} />
            <MetricCard label="Faturamento" value={formatMoney(summary.totalRevenue, business.currency)} />
            <MetricCard
              label="Ticket médio"
              value={summary.averageTicket ? formatMoney(summary.averageTicket, business.currency) : null}
            />
            <MetricCard label="Recebido no período" value={formatMoney(summary.totalReceived, business.currency)} />
            <MetricCard
              label="A receber"
              value={formatMoney(openAmount, business.currency)}
              note={{ text: `${formatMoney(overdueAmount, business.currency)} atrasado`, attention: overdueAmount.greaterThan(0) }}
            />
          </div>
          <SaleFilters />
          <SalePaymentFilter counts={paymentCounts} />
          <SaleTable
            rows={rows}
            currency={business.currency}
            emptyMessage={paymentGroup ? SALE_PAYMENT_GROUP_EMPTY[paymentGroup] : undefined}
          />
        </>
      )}
    </div>
  );
}
