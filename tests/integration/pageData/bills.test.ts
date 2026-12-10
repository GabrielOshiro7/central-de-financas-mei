import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getBillListPageData, type BillListRow, type RecurringBillListRow } from "@/lib/finance/bills/pageData";
import type { BillRow } from "@/components/financeiro/BillTable";
import type { RecurringBillRow } from "@/components/financeiro/RecurringBillTable";
import { dateKeyToDbDate } from "@/lib/time/zoned";
import { addBill, addEntry, cleanupCompanies, createCompany, defaultCategory, expectSerializable, type Company } from "../../helpers/pageData";

const { Decimal } = Prisma;

let revenueCategoryId: string;
let expenseCategoryId: string;
let a: Company;
let b: Company;
let empty: Company;
const ids: Record<string, string> = {};

type SearchParams = Record<string, string | string[] | undefined>;
const list = (company: Company, direction: "PAYABLE" | "RECEIVABLE", searchParams: SearchParams = {}) =>
  getBillListPageData(company.ctx, { direction, searchParams });

// Hoje = 2026-06-10.
beforeAll(async () => {
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  expenseCategoryId = (await defaultCategory("EXPENSE")).id;

  a = await createCompany("bills-a");
  b = await createCompany("bills-b");
  empty = await createCompany("bills-vazia");

  ids.vencida = (await addBill(a, { categoryId: expenseCategoryId, amount: 120, dueOn: "2026-06-01", description: "Luz", counterpartyName: "Companhia de Luz" })).id;
  ids.hoje = (await addBill(a, { categoryId: expenseCategoryId, amount: 30, dueOn: "2026-06-10", description: "Internet" })).id;
  ids.em5 = (await addBill(a, { categoryId: expenseCategoryId, amount: 45.5, dueOn: "2026-06-15", description: "Água" })).id;
  ids.em25 = (await addBill(a, { categoryId: expenseCategoryId, amount: 700, dueOn: "2026-07-05", description: "Aluguel" })).id;
  ids.paga = (await addBill(a, { categoryId: expenseCategoryId, amount: 80, dueOn: "2026-06-03", status: "PAID", description: "Gás" })).id;
  ids.receber = (await addBill(a, { categoryId: revenueCategoryId, amount: 300, dueOn: "2026-06-20", description: "Cliente X" })).id;

  await prisma.recurringBill.create({
    data: {
      businessId: a.business.id,
      categoryId: expenseCategoryId,
      amount: new Decimal(60),
      description: "Mensalidade do contador",
      frequency: "MONTHLY",
      dayOfMonth: 25,
      startOn: dateKeyToDbDate("2026-10-25"), // comeca depois do horizonte de 90 dias: so o molde aparece, sem ocorrencias
      documentNumber: "DOC-1",
    },
  });

  await addBill(b, { categoryId: expenseCategoryId, amount: 6543, dueOn: "2026-06-02", description: "Segredo da B" });
});

afterAll(cleanupCompanies);

describe("getBillListPageData", () => {
  it("contas a pagar: resumo, categorias e linhas por vencimento", async () => {
    const data = await list(a, "PAYABLE");

    expect(data).toMatchObject({ direction: "PAYABLE", currency: "BRL", todayKey: "2026-06-10", hasAnyEver: true });
    expect(data.rows.map((r) => r.id)).toEqual([ids.vencida, ids.paga, ids.hoje, ids.em5, ids.em25]);
    expect(data.categories.length).toBeGreaterThan(1);
    expect(data.categories).toContainEqual({ id: expenseCategoryId, name: expect.any(String) });

    // 120 vencida + 30 hoje + 45.5 + 700 em aberto; pago no mes: 80.
    expect(data.summary).toEqual({
      totalOpenAmount: "895.5",
      totalOverdueAmount: "120",
      totalPendingAmount: "775.5",
      totalPaidAmount: "80",
      dueTodayAmount: "30",
      dueTodayCount: 1,
      dueNext7Amount: "75.5",
      dueNext7Count: 2,
      dueNext30Amount: "775.5",
      dueNext30Count: 3,
    });

    expect(data.rows.find((r) => r.id === ids.vencida)).toEqual({
      id: ids.vencida,
      description: "Luz",
      counterpartyName: "Companhia de Luz",
      categoryId: expenseCategoryId,
      categoryName: expect.any(String),
      dueDateDisplay: "01/06/2026",
      dueDateInput: "2026-06-01",
      issueDateInput: "",
      amount: "120",
      displayStatus: "OVERDUE",
      paidOnDisplay: null,
      documentNumber: "",
      paymentMethod: "",
      bankAccount: "",
      costCenter: "",
      notes: "",
    });
    expect(data.rows.find((r) => r.id === ids.hoje)?.displayStatus).toBe("PENDING");
    const paga = data.rows.find((r) => r.id === ids.paga)!;
    expect(paga).toMatchObject({ displayStatus: "PAID", paidOnDisplay: "03/06/2026", amount: "80" });
  });

  it("contas a receber: so a direcao pedida", async () => {
    const data = await list(a, "RECEIVABLE");
    expect(data.rows.map((r) => r.id)).toEqual([ids.receber]);
    expect(data.summary).toMatchObject({ totalOpenAmount: "300", totalOverdueAmount: "0", totalPaidAmount: "0" });
    expect(data.categories.every((c) => c.id !== expenseCategoryId)).toBe(true);
  });

  it("molde recorrente da direcao vai em recurringRows", async () => {
    const data = await list(a, "PAYABLE");
    expect(data.recurringRows).toEqual([
      {
        id: expect.any(String),
        categoryId: expenseCategoryId,
        categoryName: expect.any(String),
        description: "Mensalidade do contador",
        amount: "60",
        frequencyLabel: "Mensal, dia 25",
        frequency: "MONTHLY",
        dayOfWeek: null,
        dayOfMonth: 25,
        yearMonth: null,
        startDateDisplay: "25/10/2026",
        startDateInput: "2026-10-25",
        endDateDisplay: null,
        endDateInput: "",
        documentNumber: "DOC-1",
        counterpartyName: "",
        paymentMethod: "",
        bankAccount: "",
        costCenter: "",
        notes: "",
        isActive: true,
      },
    ]);
    expect((await list(a, "RECEIVABLE")).recurringRows).toEqual([]);
  });

  it("as linhas tem o formato de BillRow e RecurringBillRow", () => {
    const bill = {} as BillListRow;
    const asBillRow: BillRow = bill;
    const recurring = {} as RecurringBillListRow;
    const asRecurringRow: RecurringBillRow = recurring;
    expect([asBillRow, asRecurringRow]).toBeDefined();
  });

  it("filtros de status, busca, categoria e vencimento", async () => {
    expect((await list(a, "PAYABLE", { status: "OVERDUE" })).rows.map((r) => r.id)).toEqual([ids.vencida]);
    expect((await list(a, "PAYABLE", { status: "PAID" })).rows.map((r) => r.id)).toEqual([ids.paga]);
    expect((await list(a, "PAYABLE", { status: "QUALQUER" })).rows).toHaveLength(5);
    expect((await list(a, "PAYABLE", { q: "luz" })).rows.map((r) => r.id)).toEqual([ids.vencida]);
    expect((await list(a, "PAYABLE", { categoryId: revenueCategoryId })).rows).toEqual([]);

    expect((await list(a, "PAYABLE", { due: "TODAY" })).rows.map((r) => r.id)).toEqual([ids.hoje]);
    expect((await list(a, "PAYABLE", { due: "NEXT_7_DAYS" })).rows.map((r) => r.id)).toEqual([ids.hoje, ids.em5]);
    expect((await list(a, "PAYABLE", { due: "NEXT_30_DAYS" })).rows.map((r) => r.id)).toEqual([ids.hoje, ids.em5, ids.em25]);
    expect((await list(a, "PAYABLE", { due: "OUTRO" })).rows).toHaveLength(5);

    // O resumo do topo nao muda com os filtros da tabela.
    expect((await list(a, "PAYABLE", { status: "PAID" })).summary.totalOverdueAmount).toBe("120");
  });

  it("empresa sem contas: hasAnyEver=false", async () => {
    const data = await list(empty, "PAYABLE");
    expect(data.hasAnyEver).toBe(false);
    expect(data.rows).toEqual([]);
    expect(data.summary.totalOpenAmount).toBe("0");
  });

  it("sincroniza so contas recorrentes (e Agenda): materializa as ocorrencias, nao os lancamentos recorrentes", async () => {
    const company = await createCompany("bills-sync");
    await prisma.recurringBill.create({
      data: { businessId: company.business.id, categoryId: expenseCategoryId, amount: new Decimal(40), description: "Internet", frequency: "MONTHLY", dayOfMonth: 20, startOn: dateKeyToDbDate("2026-06-01") },
    });
    await prisma.recurringEntry.create({
      data: { businessId: company.business.id, type: "EXPENSE", categoryId: expenseCategoryId, amount: new Decimal(10), description: "Recorrente", frequency: "MONTHLY", dayOfMonth: 5, startOn: dateKeyToDbDate("2026-06-01") },
    });

    const data = await list(company, "PAYABLE");
    // 20/06, 20/07 e 20/08 (horizonte de 90 dias a partir de 10/06).
    expect(data.rows.map((r) => r.dueDateInput)).toEqual(["2026-06-20", "2026-07-20", "2026-08-20"]);
    expect(data.rows.every((r) => r.description === "Internet" && r.amount === "40")).toBe(true);
    expect(await prisma.financialEntry.count({ where: { businessId: company.business.id } })).toBe(0);
  });

  it("nao enxerga a outra empresa", async () => {
    const dataB = await list(b, "PAYABLE");
    expect(dataB.rows.map((r) => r.description)).toEqual(["Segredo da B"]);
    expect(dataB.summary.totalOverdueAmount).toBe("6543");
    expect(JSON.stringify([await list(a, "PAYABLE"), await list(a, "RECEIVABLE")])).not.toMatch(/Segredo da B|6543/);
  });

  it("o DTO e serializavel", async () => {
    await addEntry(a, { type: "EXPENSE", amount: 1, day: "2026-06-02", categoryId: expenseCategoryId });
    for (const [company, direction] of [[a, "PAYABLE"], [a, "RECEIVABLE"], [b, "PAYABLE"], [empty, "RECEIVABLE"]] as const) {
      expectSerializable(await list(company, direction));
    }
  });
});
