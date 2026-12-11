import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getTransactionListPageData, type TransactionListRow } from "@/lib/finance/pageData";
import type { TransactionRow } from "@/components/financeiro/TransactionTable";
import { dateKeyToDbDate } from "@/lib/time/zoned";
import { addBill, addEntry, addSale, cleanupCompanies, createCompany, defaultCategory, expectSerializable, type Company } from "../../helpers/pageData";

const { Decimal } = Prisma;

let revenueCategoryId: string;
let otherRevenueCategoryId: string;
let expenseCategoryId: string;
let a: Company;
let b: Company;
const ids: Record<string, string> = {};

type SearchParams = Record<string, string | string[] | undefined>;
const list = (company: Company, type: "REVENUE" | "EXPENSE", searchParams: SearchParams = {}) =>
  getTransactionListPageData(company.ctx, { type, searchParams });

// Hoje = 2026-06-10.
beforeAll(async () => {
  const revenues = await prisma.category.findMany({ where: { businessId: null, type: "REVENUE" }, orderBy: { name: "asc" } });
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  otherRevenueCategoryId = revenues.find((c) => c.id !== revenueCategoryId)!.id;
  expenseCategoryId = (await defaultCategory("EXPENSE")).id;

  a = await createCompany("trans-a");
  b = await createCompany("trans-b");

  ids.manual = (await addEntry(a, { type: "REVENUE", amount: "1000.50", day: "2026-06-03", categoryId: revenueCategoryId, description: "Venda balcão" })).id;
  ids.importada = (await addEntry(a, { type: "REVENUE", amount: 200, day: "2026-06-05", categoryId: otherRevenueCategoryId, description: "Importada", source: "IMPORT" })).id;
  ids.maio = (await addEntry(a, { type: "REVENUE", amount: 30, day: "2026-05-20", categoryId: revenueCategoryId, description: "De maio" })).id;
  ids.despesa = (await addEntry(a, { type: "EXPENSE", amount: 400, day: "2026-06-04", categoryId: expenseCategoryId, description: "Aluguel" })).id;

  // Receita gerada pelo recebimento de parcela de uma venda: somente leitura, com link para a venda.
  const client = await prisma.client.create({ data: { businessId: a.business.id, name: "Cliente Trans" } });
  const sale = await addSale(a, { clientId: client.id, categoryId: revenueCategoryId, total: 80, saleOn: "2026-06-06", bills: [{ amount: 80, dueOn: "2026-06-06", status: "PAID" }] });
  ids.saleId = sale.id;
  const saleBill = await prisma.bill.findFirstOrThrow({ where: { saleId: sale.id } });
  ids.deVenda = (
    await prisma.financialEntry.create({
      data: { businessId: a.business.id, userId: a.userId, type: "REVENUE", categoryId: revenueCategoryId, description: "Parcela venda", amount: new Decimal(80), occurredOn: dateKeyToDbDate("2026-06-06"), source: "BILL", billId: saleBill.id },
    })
  ).id;
  // ... e de uma conta avulsa, com link para a conta.
  const standalone = await addBill(a, { categoryId: revenueCategoryId, amount: 15, dueOn: "2026-06-07", status: "PAID", description: "Conta paga" });
  ids.deConta = (
    await prisma.financialEntry.create({
      data: { businessId: a.business.id, userId: a.userId, type: "REVENUE", categoryId: revenueCategoryId, description: "Conta paga", amount: new Decimal(15), occurredOn: dateKeyToDbDate("2026-06-07"), source: "BILL", billId: standalone.id },
    })
  ).id;

  await addEntry(b, { type: "REVENUE", amount: 4321, day: "2026-06-03", categoryId: revenueCategoryId, description: "Segredo da B" });
});

afterAll(cleanupCompanies);

describe("getTransactionListPageData", () => {
  it("receitas do mes: so o tipo da aba, mais recente primeiro, no formato da tabela", async () => {
    const data = await list(a, "REVENUE");

    expect(data).toMatchObject({ type: "REVENUE", currency: "BRL", todayKey: "2026-06-10", newEntryLabel: "Nova receita", period: { key: "THIS_MONTH", customRange: null } });
    expect(data.rows.map((r) => r.id)).toEqual([ids.deConta, ids.deVenda, ids.importada, ids.manual]);

    const manual = data.rows.find((r) => r.id === ids.manual)!;
    expect(manual).toEqual({
      id: ids.manual,
      type: "REVENUE",
      occurredAtDisplay: "03/06/2026",
      occurredAtInput: "2026-06-03",
      description: "Venda balcão",
      categoryId: revenueCategoryId,
      categoryName: "Venda de serviços",
      amount: "1000.5",
      notes: "",
      source: "MANUAL",
      billLink: null,
    });
    expect(data.rows.find((r) => r.id === ids.deVenda)?.billLink).toEqual({ href: `/vendas/${ids.saleId}`, label: "Ver venda" });
    expect(data.rows.find((r) => r.id === ids.deConta)?.billLink).toEqual({
      href: `/financeiro/receber?${new URLSearchParams({ status: "PAID", q: "Conta paga" })}`,
      label: "Ver conta",
    });
  });

  it("as linhas tem o formato de TransactionRow", () => {
    const row = {} as TransactionListRow;
    const asComponentRow: TransactionRow = row;
    expect(asComponentRow).toBeDefined();
  });

  it("categorias: so as do tipo, com id, nome e tipo", async () => {
    const revenue = await list(a, "REVENUE");
    expect(revenue.categories.length).toBeGreaterThan(1);
    expect(revenue.categories.every((c) => c.type === "REVENUE")).toBe(true);
    expect(revenue.categories).toContainEqual({ id: revenueCategoryId, name: "Venda de serviços", type: "REVENUE" });

    const expense = await list(a, "EXPENSE");
    expect(expense.newEntryLabel).toBe("Nova despesa");
    expect(expense.categories.every((c) => c.type === "EXPENSE")).toBe(true);
    expect(expense.rows.map((r) => r.id)).toEqual([ids.despesa]);
    expect(expense.rows[0]).toMatchObject({ amount: "400", categoryName: expect.any(String), description: "Aluguel" });
  });

  it("filtros de categoria, origem e periodo", async () => {
    expect((await list(a, "REVENUE", { categoryId: otherRevenueCategoryId })).rows.map((r) => r.id)).toEqual([ids.importada]);
    expect((await list(a, "REVENUE", { source: "IMPORT" })).rows.map((r) => r.id)).toEqual([ids.importada]);
    expect((await list(a, "REVENUE", { source: "MANUAL" })).rows.map((r) => r.id)).toEqual([ids.manual]);
    // Origem fora das opcoes (BILL nao e filtravel aqui): ignorada.
    expect((await list(a, "REVENUE", { source: "BILL" })).rows).toHaveLength(4);

    const lastMonth = await list(a, "REVENUE", { period: "LAST_MONTH" });
    expect(lastMonth.period.key).toBe("LAST_MONTH");
    expect(lastMonth.rows.map((r) => r.id)).toEqual([ids.maio]);

    const custom = await list(a, "REVENUE", { period: "CUSTOM", start: "2026-06-05", end: "2026-06-06" });
    expect(custom.period).toEqual({ key: "CUSTOM", customRange: { start: "2026-06-05", end: "2026-06-06" } });
    expect(custom.rows.map((r) => r.id)).toEqual([ids.deVenda, ids.importada]);

    const invalid = await list(a, "REVENUE", { period: "CUSTOM", start: "2026-06-06", end: "2026-06-05" });
    expect(invalid.period).toEqual({ key: "THIS_MONTH", customRange: null });
  });

  it("sincroniza so lancamentos recorrentes (e Agenda): materializa o molde, nao as contas recorrentes", async () => {
    const company = await createCompany("trans-sync");
    await prisma.recurringEntry.create({
      data: { businessId: company.business.id, type: "REVENUE", categoryId: revenueCategoryId, amount: new Decimal(60), description: "Mensalidade", frequency: "MONTHLY", dayOfMonth: 5, startOn: dateKeyToDbDate("2026-06-01") },
    });
    await prisma.recurringBill.create({
      data: { businessId: company.business.id, categoryId: expenseCategoryId, amount: new Decimal(40), description: "Internet", frequency: "MONTHLY", dayOfMonth: 20, startOn: dateKeyToDbDate("2026-06-01") },
    });

    const data = await list(company, "REVENUE");
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]).toMatchObject({ description: "Mensalidade", amount: "60", source: "RECURRING", occurredAtInput: "2026-06-05" });
    expect(await prisma.bill.count({ where: { businessId: company.business.id } })).toBe(0);
  });

  it("nao enxerga a outra empresa", async () => {
    const dataB = await list(b, "REVENUE");
    expect(dataB.rows.map((r) => r.description)).toEqual(["Segredo da B"]);
    const all = [...(await list(a, "REVENUE", { period: "THIS_YEAR" })).rows, ...(await list(a, "EXPENSE", { period: "THIS_YEAR" })).rows];
    expect(JSON.stringify(all)).not.toMatch(/Segredo da B|4321/);
  });

  it("o DTO e serializavel", async () => {
    expectSerializable(await list(a, "REVENUE"));
    expectSerializable(await list(a, "EXPENSE", { period: "THIS_YEAR" }));
    expectSerializable(await list(b, "REVENUE"));
  });
});
