import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import * as period from "@/lib/finance/period";

// GUARDA: as listas de periodo (valores, rotulos, ordem) so existem em src/lib/finance/period.ts. Qualquer outra definicao
// em src/ faz este teste falhar. As "Vencimento" de Contas a pagar/receber (Vencendo hoje, Proximos 7/30 dias) nao sao um
// filtro de periodo: olham para a frente e ficam em lib/finance/bills/options.ts - os padroes abaixo nao as alcancam.
const SRC = resolve(__dirname, "../../../src");
const SOURCE_OF_TRUTH = "lib/finance/period.ts";

const VALUES = "THIS_MONTH|LAST_MONTH|LAST_\\d+_(?:DAYS|MONTHS)|THIS_YEAR|LAST_YEAR";
const LABELS = "Hoje|Este mês|Mês passado|Mês anterior|Últimos \\d+ (?:dias|meses)|Este ano|Ano passado|Ano anterior|Personalizado";

const PATTERNS: { name: string; regex: RegExp }[] = [
  { name: "opcao { value: <periodo> }", regex: new RegExp(`\\bvalue\\s*:\\s*["'](?:${VALUES})["']`) },
  // "Hoje" fica fora dos rotulos de objeto/<option>: e uma palavra comum (botoes "Hoje" da Agenda).
  { name: "opcao { label: <periodo> }", regex: new RegExp(`\\blabel\\s*:\\s*["'](?:${LABELS.replace("Hoje|", "")})["']`) },
  { name: "<option value=<periodo>>", regex: new RegExp(`<option[^>]*\\bvalue\\s*=\\s*\\{?["'](?:${VALUES})["']`) },
  { name: "<option>rotulo de periodo", regex: new RegExp(`<option\\b[^>]*>\\s*(?:${LABELS.replace("Hoje|", "")})\\s*<`) },
  { name: "lista derivada com itens a mais ou a menos", regex: /\[\s*\.\.\.\s*(?:CASH_)?PERIOD_OPTIONS|\b(?:CASH_)?PERIOD_OPTIONS\s*\.\s*(?:filter|concat|slice|splice|push|unshift)\b/ },
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []));
}

function offenses(source: string): string[] {
  return PATTERNS.filter((pattern) => pattern.regex.test(source)).map((pattern) => pattern.name);
}

describe("guarda: uma unica fonte das opcoes de periodo", () => {
  it("sanidade: os padroes reconhecem os jeitos de declarar uma opcao", () => {
    expect(offenses(`const X = [{ value: "LAST_7_DAYS", label: "Semana" }];`)).toContain("opcao { value: <periodo> }");
    expect(offenses(`const X = [{ value: "x", label: "Últimos 7 dias" }];`)).toContain("opcao { label: <periodo> }");
    expect(offenses(`<option value="THIS_YEAR">x</option>`)).toContain("<option value=<periodo>>");
    expect(offenses(`<option value="x">Mês anterior</option>`)).toContain("<option>rotulo de periodo");
    expect(offenses(`{PERIOD_OPTIONS.filter((o) => o.value !== "CUSTOM").map(f)}`)).toHaveLength(1);
    expect(offenses(`const mine = [...PERIOD_OPTIONS, extra];`)).toHaveLength(1);
    expect(offenses(`<button>Hoje</button> // "Este mês" no comentario; { value: "TODAY", label: "Vencendo hoje" }`)).toEqual([]);
  });

  it("nenhum outro arquivo de src/ define opcoes de periodo", () => {
    const found = files(SRC)
      .map((file) => ({ file: relative(SRC, file).replaceAll("\\", "/"), source: readFileSync(file, "utf8") }))
      .filter(({ file }) => file !== SOURCE_OF_TRUTH && !file.startsWith("content/"))
      .flatMap(({ file, source }) => offenses(source).map((name) => `${file}: ${name}`));
    expect(found).toEqual([]);
  });

  it("a fonte declara exatamente duas listas: a padrao e a do Caixa", () => {
    const lists = Object.keys(period).filter((name) => /PERIOD_OPTIONS$/.test(name)).sort();
    expect(lists).toEqual(["CASH_PERIOD_OPTIONS", "PERIOD_OPTIONS"]);
    expect(period.PERIOD_OPTIONS.map((o) => `${o.value}=${o.label}`)).toEqual([
      "THIS_MONTH=Este mês",
      "LAST_MONTH=Mês passado",
      "LAST_3_MONTHS=Últimos 3 meses",
      "THIS_YEAR=Este ano",
      "LAST_YEAR=Ano passado",
      "CUSTOM=Personalizado",
    ]);
    expect(period.CASH_PERIOD_OPTIONS.map((o) => `${o.value}=${o.label}`)).toEqual([
      "LAST_3_MONTHS=Últimos 3 meses",
      "LAST_6_MONTHS=Últimos 6 meses",
      "THIS_YEAR=Este ano",
      "LAST_YEAR=Ano passado",
      "CUSTOM=Personalizado",
    ]);
    expect([period.DEFAULT_PERIOD, period.DEFAULT_CASH_PERIOD]).toEqual(["THIS_MONTH", "LAST_6_MONTHS"]);
  });
});
