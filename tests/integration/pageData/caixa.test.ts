import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCaixaPageData } from "@/lib/finance/cash/pageData";
import { dateKeyToDbDate } from "@/lib/time/zoned";
import { addBill, addEntry, cleanupCompanies, createCompany, defaultCategory, expectSerializable, type Company } from "../../helpers/pageData";

const { Decimal } = Prisma;

let revenueCategoryId: string;
let expenseCategoryId: string;
let a: Company;
let b: Company;
let empty: Company;

async function ok(company: Company, searchParams: Record<string, string> = {}) {
  const data = await getCaixaPageData(company.ctx, { searchParams });
  if (data.kind !== "ok") throw new Error(`esperava ok, veio ${data.kind}`);
  return data;
}

beforeAll(async () => {
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  expenseCategoryId = (await defaultCategory("EXPENSE")).id;

  // Saldo inicial de 100 em 01/04; em junho entram 1000 e saem 400.
  a = await createCompany("caixa-a", { openingBalance: new Decimal(100), openingBalanceOn: dateKeyToDbDate("2026-04-01") });
  await addEntry(a, { type: "REVENUE", amount: 1000, day: "2026-06-03", categoryId: revenueCategoryId });
  await addEntry(a, { type: "EXPENSE", amount: 400, day: "2026-06-04", categoryId: expenseCategoryId });
  await addBill(a, { categoryId: revenueCategoryId, amount: 300, dueOn: "2026-06-20" });
  await addBill(a, { categoryId: expenseCategoryId, amount: 120, dueOn: "2026-06-15" });

  b = await createCompany("caixa-b", { openingBalance: new Decimal(99999), openingBalanceOn: dateKeyToDbDate("2026-04-01") });
  await addEntry(b, { type: "REVENUE", amount: 88888, day: "2026-06-03", categoryId: revenueCategoryId });
  await addBill(b, { categoryId: revenueCategoryId, amount: 77777, dueOn: "2026-06-20" });

  empty = await createCompany("caixa-vazia");
});

afterAll(cleanupCompanies);

describe("getCaixaPageData", () => {
  it("saldo atual, previsao e serie mensal (padrao: ultimos 6 meses)", async () => {
    const data = await ok(a);

    expect(data.currency).toBe("BRL");
    expect(data.period).toEqual({ key: "LAST_6_MONTHS", customRange: null });
    expect(data.cash).toEqual({ balance: "700", asOfDay: "2026-04-01", configured: true });
    expect(data.forecast).toEqual({ upcomingReceivables: "300", upcomingPayables: "120", projectedNet: "180" });
    // A serie comeca no mes da base (abril): 100, 100 e 700 ao final de abril, maio e junho.
    expect(data.trendPoints).toEqual([
      { label: "Abr", value: 100 },
      { label: "Mai", value: 100 },
      { label: "Jun", value: 700 },
    ]);
  });

  it("o filtro so recorta o grafico; o saldo atual nao muda", async () => {
    const lastYear = await ok(a, { period: "LAST_YEAR" });
    expect(lastYear.period.key).toBe("LAST_YEAR");
    expect(lastYear.trendPoints).toEqual([]);
    expect(lastYear.cash.balance).toBe("700");

    const thisYear = await ok(a, { period: "THIS_YEAR" });
    expect(thisYear.trendPoints.map((p) => p.label)).toEqual(["Abr", "Mai", "Jun"]);

    // Periodo que a tela do Caixa nao oferece (um mes so viraria um ponto): volta ao padrao.
    const unknown = await ok(a, { period: "THIS_MONTH" });
    expect(unknown.period.key).toBe("LAST_6_MONTHS");
  });

  it("personalizado valido recorta pelos meses; invalido volta ao padrao", async () => {
    const custom = await ok(a, { period: "CUSTOM", start: "2026-04-01", end: "2026-05-31" });
    expect(custom.period).toEqual({ key: "CUSTOM", customRange: { start: "2026-04-01", end: "2026-05-31" } });
    expect(custom.trendPoints.map((p) => p.label)).toEqual(["Abr", "Mai"]);

    const invalid = await ok(a, { period: "CUSTOM", start: "2026-05-31", end: "2026-04-01" });
    expect(invalid.period).toEqual({ key: "LAST_6_MONTHS", customRange: null });
  });

  it("sem lancamento e sem saldo inicial: estado vazio", async () => {
    expect(await getCaixaPageData(empty.ctx, { searchParams: {} })).toEqual({ kind: "empty", currency: "BRL" });
  });

  it("empresa sem saldo configurado usa o primeiro lancamento como base (configured=false)", async () => {
    const company = await createCompany("caixa-implicita");
    await addEntry(company, { type: "REVENUE", amount: 50, day: "2026-05-10", categoryId: revenueCategoryId });
    await addEntry(company, { type: "REVENUE", amount: 25, day: "2026-05-12", categoryId: revenueCategoryId });

    const data = await ok(company);
    expect(data.cash).toEqual({ balance: "25", asOfDay: "2026-05-10", configured: false });
  });

  it("sincroniza antes de ler: lancamento recorrente ja entra no saldo", async () => {
    const company = await createCompany("caixa-sync", { openingBalance: new Decimal(0), openingBalanceOn: dateKeyToDbDate("2026-06-01") });
    await prisma.recurringEntry.create({
      data: {
        businessId: company.business.id,
        type: "REVENUE",
        categoryId: revenueCategoryId,
        amount: new Decimal(60),
        description: "Mensalidade",
        frequency: "MONTHLY",
        dayOfMonth: 5,
        startOn: dateKeyToDbDate("2026-06-01"),
      },
    });
    expect((await ok(company)).cash.balance).toBe("60");
  });

  it("nao enxerga a outra empresa", async () => {
    const dataA = await ok(a);
    const dataB = await ok(b);
    expect(dataB.cash.balance).toBe("188887"); // 99999 + 88888
    expect(dataB.forecast.upcomingReceivables).toBe("77777");
    expect(JSON.stringify(dataA)).not.toMatch(/88888|77777|99999|188887/);
  });

  it("o DTO e serializavel", async () => {
    for (const company of [a, b, empty]) expectSerializable(await getCaixaPageData(company.ctx, { searchParams: {} }));
  });
});
