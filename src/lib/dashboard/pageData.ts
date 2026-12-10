import type { Currency, InsightCategory, InsightMetric, InsightPriority } from "@prisma/client";
import type { PageContext, SearchParams } from "@/lib/pageData/types";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { getDashboardData } from "@/lib/finance/dashboardService";
import {
  PERIOD_OPTIONS,
  DEFAULT_PERIOD,
  parseCustomRangeParams,
  type CustomRange,
  type PeriodKey,
} from "@/lib/finance/period";
import {
  marginPointsDelta,
  type AverageTicketResult,
  type CategoryBreakdownEntry,
  type TopCategoriesRanking,
} from "@/lib/finance/calculations";
import { formatPercent, formatVariation, formatPercentagePoints, formatDateRange } from "@/lib/finance/format";
import { formatSignedGrowthText, type FinancialAlert, type FinancialHealth } from "@/lib/finance/insights";
import type { BillDashboardIndicators, CommercialDashboardIndicators } from "@/lib/finance/dashboardService";
import { decimalToString, serializeForClient, type Serialized } from "@/lib/serialize";
import { formatInstant } from "@/lib/time/zoned";

const VALID_PERIODS = new Set<string>(PERIOD_OPTIONS.map((o) => o.value));

export type DashboardPageParams = { searchParams: SearchParams };

export type DashboardCardVariation = { text: string; direction: "up" | "down" | "flat" };

// Ponto das series: `value` e `number` de proposito (alimenta o grafico SVG, nao e exibido como dinheiro).
export type DashboardTrendPoint = { label: string; value: number };
export type DashboardEvolutionPoint = {
  key: string;
  label: string;
  revenue: number;
  expenses: number;
  netProfit: number;
  hasAnyEntries: boolean;
};

export type DashboardInsight = {
  id: string;
  category: InsightCategory;
  metric: InsightMetric;
  priority: InsightPriority;
  title: string;
  description: string;
  recommendation: string | null;
};

export type DashboardPageData =
  // A URL precisa ser normalizada (?comparison= ou ?period= que a Visao Geral nao oferece): o page.tsx chama redirect(location).
  | { kind: "redirect"; location: string }
  | {
      kind: "ok";
      businessName: string;
      currency: Currency;
      // Periodo EFETIVO (um "Personalizado" sem intervalo valido cai no padrao).
      period: { key: PeriodKey; label: string; customRange: CustomRange | null };
      // Textos do cabecalho, ja no fuso da empresa.
      headerPeriodLabel: string;
      comparisonLabel: string;
      lastUpdatedLabel: string;
      // false: a empresa nunca lancou nada (estado vazio real, nao "periodo vazio").
      hasAnyEntriesEver: boolean;
      // Ha periodo anterior com dado para comparar.
      comparisonActive: boolean;
      // Valor null = "Sem dados" no card. Dinheiro como string decimal; margem e variacoes ja como texto.
      cards: {
        revenue: { amount: string | null; variation: DashboardCardVariation | null };
        expenses: { amount: string | null; variation: DashboardCardVariation | null };
        profit: { amount: string | null; variation: DashboardCardVariation | null };
        netMargin: { text: string | null; variation: DashboardCardVariation | null };
      };
      indicators: {
        // "12.3%" ou "—".
        expenseShareText: string;
        // null: indisponivel (hoje sempre, ver calculateAverageTicket).
        averageTicket: string | null;
      };
      evolutionSeries: DashboardEvolutionPoint[];
      revenueTrend: DashboardTrendPoint[];
      profitTrend: DashboardTrendPoint[];
      compareRevenueTrend: DashboardTrendPoint[] | null;
      compareProfitTrend: DashboardTrendPoint[] | null;
      topCategories: Serialized<TopCategoriesRanking>;
      expenseBreakdown: Serialized<CategoryBreakdownEntry[]>;
      health: FinancialHealth;
      summaryText: string;
      alerts: FinancialAlert[];
      bills: Serialized<BillDashboardIndicators>;
      commercial: Serialized<CommercialDashboardIndicators>;
      insights: DashboardInsight[];
    };

function directionFor(value: { isZero: () => boolean; isPositive: () => boolean } | null): "up" | "down" | "flat" {
  if (value === null || value.isZero()) return "flat";
  return value.isPositive() ? "up" : "down";
}

// Mesma interpretacao de filtros e mesma montagem que o page.tsx fazia. Sincroniza tudo (recorrentes,
// contas recorrentes e atendimentos vencidos) antes de ler.
export async function getDashboardPageData(ctx: PageContext, params: DashboardPageParams): Promise<DashboardPageData> {
  const { business } = ctx;
  const { searchParams } = params;

  // Normaliza a URL: ?comparison= nao existe mais (a comparacao e sempre com o
  // periodo anterior equivalente) e um ?period= que a Visao Geral nao oferece mais
  // (ex.: TODAY, LAST_7_DAYS, LAST_30_DAYS, LAST_90_DAYS, LAST_6_MONTHS) abre em
  // "Este mes" - sem erro, ja com a URL limpa. Antes de sincronizar: a pagina
  // redirecionada sincroniza na proxima carga.
  const rawPeriod = typeof searchParams.period === "string" ? searchParams.period : undefined;
  const hasUnknownPeriod = rawPeriod !== undefined && !VALID_PERIODS.has(rawPeriod);
  if (hasUnknownPeriod || searchParams.comparison !== undefined) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (key === "comparison" || value === undefined) continue;
      if (hasUnknownPeriod && (key === "period" || key === "start" || key === "end")) continue;
      for (const item of Array.isArray(value) ? value : [value]) query.append(key, item);
    }
    const text = query.toString();
    return { kind: "redirect", location: text ? `/dashboard?${text}` : "/dashboard" };
  }

  // Materializacao preguicosa (Etapa 4.1) + conclusao automatica da Agenda (A5): antes de qualquer leitura financeira.
  const { clock } = await syncBusinessState(ctx);

  const period: PeriodKey = rawPeriod ? (rawPeriod as PeriodKey) : DEFAULT_PERIOD;
  const startParam = typeof searchParams.start === "string" ? searchParams.start : null;
  const endParam = typeof searchParams.end === "string" ? searchParams.end : null;
  const customRange = period === "CUSTOM" ? parseCustomRangeParams(startParam, endParam) : undefined;
  const effectivePeriod: PeriodKey = period === "CUSTOM" && !customRange ? DEFAULT_PERIOD : period;
  const periodLabel = PERIOD_OPTIONS.find((o) => o.value === effectivePeriod)?.label ?? "Este mês";

  const currency = business.currency ?? "BRL";
  const businessName = business.name ?? "Minha empresa";
  const lastUpdatedLabel = `hoje às ${formatInstant(clock.now, clock.timeZone, { hour: "2-digit", minute: "2-digit" })}`;

  const data = await getDashboardData(business.id, currency, periodLabel, { period: effectivePeriod, customRange }, clock);

  const headerPeriodLabel = `${periodLabel} (${formatDateRange(data.range.start, data.range.end, clock.timeZone)})`;
  // Intervalo com que o periodo esta sendo comparado (sempre o anterior equivalente).
  const comparisonLabel = `Comparado com ${formatDateRange(data.comparisonRange.start, data.comparisonRange.end, clock.timeZone)}`;

  const { summary, previousSummary } = data;
  const comparisonActive = previousSummary !== null;

  const revenueVariation: DashboardCardVariation | null = comparisonActive
    ? { text: formatVariation(data.revenueGrowth), direction: directionFor(data.revenueGrowth) }
    : null;
  const expensesVariation: DashboardCardVariation | null = comparisonActive
    ? { text: formatVariation(data.expensesGrowth), direction: directionFor(data.expensesGrowth) }
    : null;
  const profitVariation: DashboardCardVariation | null = comparisonActive
    ? {
        text: formatSignedGrowthText(data.profitGrowth, currency),
        direction:
          data.profitGrowth.kind === "percent"
            ? directionFor(data.profitGrowth.value)
            : data.profitGrowth.kind === "sign_flip"
              ? data.profitGrowth.fromNegative
                ? "up"
                : "down"
              : "flat",
      }
    : null;

  const netMarginDelta = previousSummary ? marginPointsDelta(summary.netMargin, previousSummary.netMargin) : null;
  const netMarginVariation: DashboardCardVariation | null = comparisonActive
    ? { text: formatPercentagePoints(netMarginDelta), direction: directionFor(netMarginDelta) }
    : null;

  const averageTicket: AverageTicketResult = data.averageTicket;

  return {
    kind: "ok",
    businessName,
    currency,
    period: { key: effectivePeriod, label: periodLabel, customRange: customRange ?? null },
    headerPeriodLabel,
    comparisonLabel,
    lastUpdatedLabel,
    hasAnyEntriesEver: data.hasAnyEntriesEver,
    comparisonActive,
    cards: {
      revenue: { amount: summary.hasRevenueEntries ? decimalToString(summary.revenue) : null, variation: revenueVariation },
      expenses: { amount: summary.hasExpenseEntries ? decimalToString(summary.expenses) : null, variation: expensesVariation },
      profit: { amount: summary.hasAnyEntries ? decimalToString(summary.netProfit) : null, variation: profitVariation },
      netMargin: { text: summary.hasAnyEntries ? formatPercent(summary.netMargin) : null, variation: netMarginVariation },
    },
    indicators: {
      expenseShareText: formatPercent(data.expenseShare),
      averageTicket: averageTicket.status === "ok" ? decimalToString(averageTicket.amount) : null,
    },
    evolutionSeries: data.evolutionSeries,
    revenueTrend: data.revenueTrend,
    profitTrend: data.profitTrend,
    compareRevenueTrend: data.compareRevenueTrend,
    compareProfitTrend: data.compareProfitTrend,
    topCategories: serializeForClient(data.topCategories),
    expenseBreakdown: serializeForClient(data.expenseBreakdown),
    health: data.health,
    summaryText: data.summaryText,
    alerts: data.alerts,
    bills: serializeForClient(data.bills),
    commercial: serializeForClient(data.commercial),
    // So os campos que o card mostra (a linha do banco traz tambem Decimal e datas).
    insights: data.insights.map((i) => ({
      id: i.id,
      category: i.category,
      metric: i.metric,
      priority: i.priority,
      title: i.title,
      description: i.description,
      recommendation: i.recommendation,
    })),
  };
}
