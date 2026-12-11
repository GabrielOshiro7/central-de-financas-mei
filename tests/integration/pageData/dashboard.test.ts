import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getDashboardPageData, type DashboardPageData } from "@/lib/dashboard/pageData";
import { addBill, addEntry, addSale, cleanupCompanies, createCompany, defaultCategory, expectSerializable, TODAY, type Company } from "../../helpers/pageData";
import { dateKeyToDbDate } from "@/lib/time/zoned";

const { Decimal } = Prisma;

let revenueCategoryId: string;
let expenseCategoryId: string;
let a: Company;
let b: Company;
let empty: Company;

// Hoje = 2026-06-10. "Este mes" = 01/06 ate hoje; a comparacao = 01/05 ate 10/05.
async function ok(company: Company, searchParams: Record<string, string | string[] | undefined> = {}) {
  const data = await getDashboardPageData(company.ctx, { searchParams });
  if (data.kind !== "ok") throw new Error(`esperava ok, veio ${data.kind}`);
  return data;
}

beforeAll(async () => {
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  expenseCategoryId = (await defaultCategory("EXPENSE")).id;

  a = await createCompany("dash-a");
  b = await createCompany("dash-b");
  empty = await createCompany("dash-vazia");

  // Empresa A: periodo atual (receita 1000, despesa 400) e periodo anterior (receita 500, despesa 100).
  await addEntry(a, { type: "REVENUE", amount: 1000, day: "2026-06-03", categoryId: revenueCategoryId });
  await addEntry(a, { type: "EXPENSE", amount: 400, day: "2026-06-04", categoryId: expenseCategoryId });
  await addEntry(a, { type: "REVENUE", amount: 500, day: "2026-05-05", categoryId: revenueCategoryId });
  await addEntry(a, { type: "EXPENSE", amount: 100, day: "2026-05-06", categoryId: expenseCategoryId });
  // Contas e vendas da empresa A.
  await addBill(a, { categoryId: expenseCategoryId, amount: 120, dueOn: "2026-06-01" }); // a pagar vencida
  await addBill(a, { categoryId: expenseCategoryId, amount: 30, dueOn: TODAY }); // a pagar hoje
  await addBill(a, { categoryId: revenueCategoryId, amount: 300, dueOn: "2026-06-20" }); // a receber
  const client = await prisma.client.create({ data: { businessId: a.business.id, name: "Cliente Dash" } });
  await addSale(a, { clientId: client.id, categoryId: revenueCategoryId, total: 250, saleOn: "2026-06-05", bills: [{ amount: 250, dueOn: "2026-06-05", status: "PAID" }] });

  // Empresa B: valores bem diferentes - nunca podem aparecer para A.
  await addEntry(b, { type: "REVENUE", amount: 7777, day: "2026-06-03", categoryId: revenueCategoryId });
  await addEntry(b, { type: "EXPENSE", amount: 5555, day: "2026-06-04", categoryId: expenseCategoryId });
  await addBill(b, { categoryId: expenseCategoryId, amount: 9999, dueOn: "2026-06-02" });
});

afterAll(cleanupCompanies);

describe("getDashboardPageData", () => {
  it("cards do periodo atual com variacao contra o periodo anterior equivalente", async () => {
    const data = await ok(a);

    expect(data.businessName).toBe(a.business.name);
    expect(data.currency).toBe("BRL");
    expect(data.hasAnyEntriesEver).toBe(true);
    expect(data.comparisonActive).toBe(true);
    expect(data.period).toEqual({ key: "THIS_MONTH", label: "Este mês", customRange: null });
    expect(data.headerPeriodLabel).toBe("Este mês (01/06/2026 — 10/06/2026)");
    expect(data.comparisonLabel).toBe("Comparado com 01/05/2026 — 10/05/2026");
    expect(data.lastUpdatedLabel).toBe("hoje às 12:00");

    // O periodo inclui as vendas/contas da empresa A, mas so os lancamentos financeiros entram nos cards.
    expect(data.cards.revenue).toEqual({ amount: "1000", variation: { text: "+100.0%", direction: "up" } });
    expect(data.cards.expenses).toEqual({ amount: "400", variation: { text: "+300.0%", direction: "up" } });
    expect(data.cards.profit).toEqual({ amount: "600", variation: { text: "+50.0%", direction: "up" } });
    expect(data.cards.netMargin).toEqual({ text: "60.0%", variation: { text: "-20.0 p.p.", direction: "down" } });
    expect(data.indicators).toEqual({ expenseShareText: "40.0%", averageTicket: null });
  });

  it("series, ranking de gastos, saude, alertas e resumo", async () => {
    const data = await ok(a);

    expect(data.evolutionSeries.length).toBeGreaterThan(0);
    const june = data.evolutionSeries.at(-1)!;
    expect(june).toMatchObject({ revenue: 1000, expenses: 400, netProfit: 600, hasAnyEntries: true });
    expect(data.revenueTrend.at(-1)?.value).toBe(1000);
    expect(data.profitTrend.at(-1)?.value).toBe(600);
    expect(data.compareRevenueTrend?.at(-1)?.value).toBe(500);

    expect(data.topCategories.grandTotal).toBe("400");
    expect(data.topCategories.entries).toHaveLength(1);
    expect(data.topCategories.entries[0]).toMatchObject({ amount: "400", percentage: "100" });
    expect(data.topCategories.otherAmount).toBeNull();
    expect(data.expenseBreakdown).toHaveLength(1);

    // Margem de 60% (acima de 10%), mas caiu 20 p.p. contra o periodo anterior: atencao.
    expect(data.health).toBe("WARNING");
    // Despesas +300% e categoria unica com 100% das despesas.
    expect(data.alerts.map((alert) => alert.id)).toEqual(expect.arrayContaining(["expenses_increase", "concentrated_expense_category"]));
    expect(data.summaryText).toContain("lucro");
  });

  it("contas e comercial: dinheiro como string, so da propria empresa", async () => {
    const data = await ok(a);

    expect(data.bills.payable).toMatchObject({ totalOverdueAmount: "120", dueTodayAmount: "30", dueTodayCount: 1, totalOpenAmount: "150" });
    expect(data.bills.receivable).toMatchObject({ totalOpenAmount: "300" });
    expect(data.bills.forecast).toEqual({ upcomingReceivables: "300", upcomingPayables: "150", projectedNet: "150" });

    expect(data.commercial).toMatchObject({ salesCount: 1, totalRevenue: "250", averageTicket: "250", totalReceived: "250" });
    expect(data.commercial.topClients).toEqual([{ clientId: expect.any(String), clientName: "Cliente Dash", totalPurchased: "250", salesCount: 1 }]);
    expect(Array.isArray(data.insights)).toBe(true);
  });

  it("nao enxerga a outra empresa", async () => {
    const dataA = await ok(a);
    const dataB = await ok(b);

    expect(dataB.cards.revenue.amount).toBe("7777");
    expect(dataB.cards.expenses.amount).toBe("5555");
    expect(dataB.bills.payable.totalOverdueAmount).toBe("9999");
    expect(dataB.comparisonActive).toBe(false);
    expect(dataB.cards.revenue.variation).toBeNull();
    expect(dataB.commercial.salesCount).toBe(0);
    expect(JSON.stringify(dataA)).not.toMatch(/7777|5555|9999/);
  });

  it("empresa sem nenhum lancamento: estado vazio real, cards sem dados", async () => {
    const data = await ok(empty);

    expect(data.hasAnyEntriesEver).toBe(false);
    expect(data.comparisonActive).toBe(false);
    expect(data.cards.revenue).toEqual({ amount: null, variation: null });
    expect(data.cards.netMargin).toEqual({ text: null, variation: null });
    expect(data.health).toBe("NO_DATA");
    expect(data.evolutionSeries.every((p) => !p.hasAnyEntries)).toBe(true);
  });

  it("periodo da URL: ano, personalizado valido e personalizado invalido (volta ao padrao)", async () => {
    const year = await ok(a, { period: "THIS_YEAR" });
    expect(year.period.key).toBe("THIS_YEAR");
    expect(year.cards.revenue.amount).toBe("1500");

    const custom = await ok(a, { period: "CUSTOM", start: "2026-05-01", end: "2026-05-31" });
    expect(custom.period).toEqual({ key: "CUSTOM", label: "Personalizado", customRange: { start: "2026-05-01", end: "2026-05-31" } });
    expect(custom.cards.revenue.amount).toBe("500");
    expect(custom.cards.expenses.amount).toBe("100");

    // Fim antes do inicio: cai no padrao (Este mes).
    const invalid = await ok(a, { period: "CUSTOM", start: "2026-05-31", end: "2026-05-01" });
    expect(invalid.period).toEqual({ key: "THIS_MONTH", label: "Este mês", customRange: null });
    expect(invalid.cards.revenue.amount).toBe("1000");
  });

  it("URL fora do padrao vira redirect, sem os parametros descartados", async () => {
    const unknownPeriod = await getDashboardPageData(a.ctx, { searchParams: { period: "LAST_7_DAYS", start: "2026-06-01", foo: "bar" } });
    expect(unknownPeriod).toEqual({ kind: "redirect", location: "/dashboard?foo=bar" });

    const comparison = await getDashboardPageData(a.ctx, { searchParams: { comparison: "previous", period: "THIS_YEAR", multi: ["1", "2"] } });
    expect(comparison).toEqual({ kind: "redirect", location: "/dashboard?period=THIS_YEAR&multi=1&multi=2" });

    expect(await getDashboardPageData(a.ctx, { searchParams: { comparison: "x" } })).toEqual({ kind: "redirect", location: "/dashboard" });
  });

  it("sincroniza tudo antes de ler: recorrente e atendimento vencido entram nos numeros", async () => {
    const company = await createCompany("dash-sync");
    await prisma.recurringEntry.create({
      data: {
        businessId: company.business.id,
        type: "REVENUE",
        categoryId: revenueCategoryId,
        amount: new Decimal(100),
        description: "Mensalidade",
        frequency: "MONTHLY",
        dayOfMonth: 5,
        startOn: dateKeyToDbDate("2026-06-01"),
      },
    });
    await prisma.recurringBill.create({
      data: {
        businessId: company.business.id,
        categoryId: expenseCategoryId,
        amount: new Decimal(40),
        description: "Internet",
        frequency: "MONTHLY",
        dayOfMonth: 20,
        startOn: dateKeyToDbDate("2026-06-01"),
      },
    });

    const data = await ok(company);
    expect(data.cards.revenue.amount).toBe("100");
    // A conta recorrente de 20/06 ja foi materializada: aparece na previsao (a pagar em aberto).
    expect(data.bills.payable.totalOpenAmount).not.toBe("0");
  });

  it("o DTO e serializavel (todos os cenarios)", async () => {
    const results: DashboardPageData[] = [
      await getDashboardPageData(a.ctx, { searchParams: {} }),
      await getDashboardPageData(a.ctx, { searchParams: { period: "THIS_YEAR" } }),
      await getDashboardPageData(a.ctx, { searchParams: { comparison: "1" } }),
      await getDashboardPageData(b.ctx, { searchParams: {} }),
      await getDashboardPageData(empty.ctx, { searchParams: {} }),
    ];
    for (const dto of results) expectSerializable(dto);
  });
});
