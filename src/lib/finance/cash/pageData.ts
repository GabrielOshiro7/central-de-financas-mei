import type { Currency } from "@prisma/client";
import type { PageContext, SearchParams } from "@/lib/pageData/types";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { getCurrentCashBalance, getMonthlyCashSeries } from "@/lib/finance/cash/queries";
import { getForecastBalance } from "@/lib/finance/bills/queries";
import {
  CASH_PERIOD_OPTIONS,
  DEFAULT_CASH_PERIOD,
  resolvePeriodRange,
  resolvePeriodParams,
  type CustomRange,
  type PeriodKey,
} from "@/lib/finance/period";
import { serializeForClient, type Serialized } from "@/lib/serialize";
import type { CashBalance } from "@/lib/finance/cash/queries";
import type { ForecastBalance } from "@/lib/finance/bills/queries";

export type CaixaPageParams = { searchParams: SearchParams };

// Ponto do grafico: `value` e `number` de proposito (alimenta o SVG, nao e exibido como dinheiro).
export type CaixaTrendPoint = { label: string; value: number };

export type CaixaPageData =
  // Nenhum lancamento E nenhum saldo inicial configurado: nao ha base para calcular nada.
  | { kind: "empty"; currency: Currency }
  | {
      kind: "ok";
      currency: Currency;
      // Filtro efetivo do grafico (o card de saldo atual nunca muda com ele).
      period: { key: PeriodKey; customRange: CustomRange | null };
      // `balance` string decimal; `asOfDay` YYYY-MM-DD.
      cash: Serialized<CashBalance>;
      forecast: Serialized<ForecastBalance>;
      // Saldo acumulado ao final de cada mes visivel no filtro, incluindo o saldo inicial.
      trendPoints: CaixaTrendPoint[];
    };

// Caixa (Etapa 5.1): posicao HISTORICA/REALIZADA, nunca o "saldo previsto". Sincroniza tudo antes de ler.
export async function getCaixaPageData(ctx: PageContext, params: CaixaPageParams): Promise<CaixaPageData> {
  const { business } = ctx;
  const { searchParams } = params;
  const { clock } = await syncBusinessState(ctx);

  const { effectivePeriod, customRange } = resolvePeriodParams(
    {
      period: typeof searchParams.period === "string" ? searchParams.period : null,
      start: typeof searchParams.start === "string" ? searchParams.start : null,
      end: typeof searchParams.end === "string" ? searchParams.end : null,
    },
    CASH_PERIOD_OPTIONS,
    DEFAULT_CASH_PERIOD
  );

  const [current, monthlySeries, forecast] = await Promise.all([
    getCurrentCashBalance(business.id, business),
    getMonthlyCashSeries(business.id, business, clock),
    getForecastBalance(business.id, clock),
  ]);

  if (!current) return { kind: "empty", currency: business.currency };

  // O filtro de periodo SO recorta quais meses da serie ja calculada aparecem no grafico.
  const range = resolvePeriodRange(effectivePeriod, clock, customRange);
  const visibleMonthKeys = new Set(range.months.map((m) => `${m.year}-${m.month}`));
  const visibleSeries = monthlySeries.filter((p) => visibleMonthKeys.has(`${p.year}-${p.month}`));

  return {
    kind: "ok",
    currency: business.currency,
    period: { key: effectivePeriod, customRange: customRange ?? null },
    cash: serializeForClient(current),
    forecast: serializeForClient(forecast),
    trendPoints: visibleSeries.map((p) => ({ label: p.label, value: p.balance.toNumber() })),
  };
}
