import { describe, expect, it } from "vitest";
import {
  CASH_PERIOD_OPTIONS,
  DEFAULT_CASH_PERIOD,
  DEFAULT_PERIOD,
  PERIOD_OPTIONS,
  parsePeriodParam,
  resolvePeriodParams,
  resolvePeriodRange,
  type PeriodKey,
} from "@/lib/finance/period";
import { toDateKey } from "@/lib/time/zoned";

// Cada opcao oferecida -> intervalo [inicio, fim exclusivo) em dias de calendario NO FUSO DA EMPRESA. O mesmo instante cai
// em dias diferentes em Toquio e em Sao Paulo, entao os dois relogios sao conferidos.
const NOW = new Date("2026-03-31T16:30:00Z"); // Toquio: 01/04/2026 01:30; Sao Paulo: 31/03/2026 13:30
const tokyo = { now: NOW, timeZone: "Asia/Tokyo" };
const saoPaulo = { now: NOW, timeZone: "America/Sao_Paulo" };

function keys(period: PeriodKey, clock: typeof tokyo, custom?: { start: string; end: string }) {
  const range = resolvePeriodRange(period, clock, custom);
  return [toDateKey(range.start, clock.timeZone), toDateKey(range.end, clock.timeZone)];
}

describe("cada opcao em datas, no fuso da empresa (mes/ano inteiro)", () => {
  it.each<[PeriodKey, [string, string], [string, string]]>([
    ["THIS_MONTH", ["2026-04-01", "2026-05-01"], ["2026-03-01", "2026-04-01"]],
    ["LAST_MONTH", ["2026-03-01", "2026-04-01"], ["2026-02-01", "2026-03-01"]],
    ["LAST_3_MONTHS", ["2026-02-01", "2026-05-01"], ["2026-01-01", "2026-04-01"]],
    ["LAST_6_MONTHS", ["2025-11-01", "2026-05-01"], ["2025-10-01", "2026-04-01"]],
    ["THIS_YEAR", ["2026-01-01", "2027-01-01"], ["2026-01-01", "2027-01-01"]],
    ["LAST_YEAR", ["2025-01-01", "2026-01-01"], ["2025-01-01", "2026-01-01"]],
  ])("%s", (period, inTokyo, inSaoPaulo) => {
    expect(keys(period, tokyo)).toEqual(inTokyo);
    expect(keys(period, saoPaulo)).toEqual(inSaoPaulo);
  });

  it("Personalizado: o 'ate' e inclusivo, no fuso da empresa", () => {
    expect(keys("CUSTOM", tokyo, { start: "2026-02-10", end: "2026-02-28" })).toEqual(["2026-02-10", "2026-03-01"]);
    expect(keys("CUSTOM", saoPaulo, { start: "2026-03-31", end: "2026-03-31" })).toEqual(["2026-03-31", "2026-04-01"]);
  });

  it("todas as opcoes das duas listas estao cobertas acima", () => {
    const offered = new Set([...PERIOD_OPTIONS, ...CASH_PERIOD_OPTIONS].map((o) => o.value));
    expect([...offered].sort()).toEqual(["CUSTOM", "LAST_3_MONTHS", "LAST_6_MONTHS", "LAST_MONTH", "LAST_YEAR", "THIS_MONTH", "THIS_YEAR"]);
  });
});

describe("?period= antigo ou desconhecido cai no padrao", () => {
  it("lista padrao", () => {
    for (const option of PERIOD_OPTIONS) expect(parsePeriodParam(option.value)).toBe(option.value);
    for (const old of ["TODAY", "LAST_7_DAYS", "LAST_30_DAYS", "LAST_90_DAYS", "LAST_6_MONTHS", "this_month", "xyz", "", null, undefined]) {
      expect(parsePeriodParam(old), String(old)).toBe(DEFAULT_PERIOD);
    }
  });

  it("lista do Caixa (padrao 'Ultimos 6 meses')", () => {
    for (const option of CASH_PERIOD_OPTIONS) expect(parsePeriodParam(option.value, CASH_PERIOD_OPTIONS, DEFAULT_CASH_PERIOD)).toBe(option.value);
    for (const old of ["TODAY", "THIS_MONTH", "LAST_MONTH", "LAST_90_DAYS", "xyz", null]) {
      expect(parsePeriodParam(old, CASH_PERIOD_OPTIONS, DEFAULT_CASH_PERIOD), String(old)).toBe(DEFAULT_CASH_PERIOD);
    }
  });
});

describe("resolvePeriodParams: o que a pagina filtra", () => {
  it("Personalizado valido (inicio <= fim) filtra o intervalo; um dia so vale", () => {
    expect(resolvePeriodParams({ period: "CUSTOM", start: "2026-01-05", end: "2026-01-20" })).toEqual({ period: "CUSTOM", effectivePeriod: "CUSTOM", customRange: { start: "2026-01-05", end: "2026-01-20" } });
    expect(resolvePeriodParams({ period: "CUSTOM", start: "2026-01-05", end: "2026-01-05" }).effectivePeriod).toBe("CUSTOM");
  });

  it("Personalizado incompleto, invertido ou com data invalida: o seletor continua nele e o filtro usa o padrao", () => {
    for (const params of [
      { period: "CUSTOM" },
      { period: "CUSTOM", start: "2026-01-20", end: "2026-01-05" },
      { period: "CUSTOM", start: "2026-02-31", end: "2026-03-05" },
      { period: "CUSTOM", start: "abc", end: "2026-03-05" },
      { period: "CUSTOM", start: "2026-03-01" },
    ]) {
      expect(resolvePeriodParams(params), JSON.stringify(params)).toEqual({ period: "CUSTOM", effectivePeriod: DEFAULT_PERIOD, customRange: undefined });
    }
    expect(resolvePeriodParams({ period: "CUSTOM" }, CASH_PERIOD_OPTIONS, DEFAULT_CASH_PERIOD).effectivePeriod).toBe(DEFAULT_CASH_PERIOD);
  });

  it("start/end sem Personalizado sao ignorados", () => {
    expect(resolvePeriodParams({ period: "LAST_MONTH", start: "2026-01-01", end: "2026-01-02" })).toEqual({ period: "LAST_MONTH", effectivePeriod: "LAST_MONTH", customRange: undefined });
  });
});
