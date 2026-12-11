import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createWorld, destroyWorlds, globalCategories, type World } from "../../helpers/crossBusinessFixture";

// Segunda camada do isolamento entre empresas: os triggers da migracao 20261210100000_cross_business_guards.
// Aqui NADA passa pelo codigo da aplicacao (nenhuma checagem de src/lib): grava-se direto pelo Prisma/SQL uma
// linha da empresa A apontando para um registro da empresa B, e o BANCO tem que recusar (mensagem fixa
// 'cross_business_reference', SQLSTATE CB001). Ligacoes validas (mesma empresa, categoria global, NULL) e o
// ON DELETE SET NULL continuam funcionando.
const { Decimal } = Prisma;

let A: World;
let B: World;
let global: { revenueId: string; expenseId: string };
let seq = 100;

beforeAll(async () => {
  A = await createWorld("GA");
  B = await createWorld("GB");
  global = await globalCategories();
});

afterAll(async () => {
  await destroyWorlds([A, B]);
});

// O erro do banco que o Prisma repassa (model: P2039; raw: P2010) com SQLSTATE, mensagem e DETAIL do trigger.
type GuardError = { meta?: { driverAdapterError?: { cause?: { code?: string; message?: string; detail?: string } } } };

// A recusa do trigger: SQLSTATE CB001 e mensagem fixa 'cross_business_reference'. `where` ("tabela.coluna"), quando
// dado, confere tambem o DETAIL.
async function expectGuard(run: () => Promise<unknown>, where?: string) {
  const error = await run().then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "o banco deveria ter recusado").not.toBeNull();
  const cause = (error as GuardError).meta?.driverAdapterError?.cause;
  expect(cause?.code).toBe("CB001");
  expect(cause?.message).toBe("cross_business_reference");
  if (where) expect(cause?.detail).toBe(`${where} points to a record of another business`);
}

const day = new Date("2026-12-05T00:00:00Z");

const entryData = (over: Record<string, unknown> = {}) => ({
  businessId: A.businessId,
  userId: A.userId,
  type: "EXPENSE" as const,
  categoryId: A.expenseCategoryId,
  amount: new Decimal(1),
  occurredOn: day,
  description: "guarda",
  ...over,
});

const recurringEntryData = (over: Record<string, unknown> = {}) => ({
  businessId: A.businessId,
  type: "EXPENSE" as const,
  categoryId: A.expenseCategoryId,
  amount: new Decimal(1),
  description: "guarda",
  frequency: "MONTHLY" as const,
  dayOfMonth: 1,
  startOn: day,
  ...over,
});

const billData = (over: Record<string, unknown> = {}) => ({
  businessId: A.businessId,
  categoryId: A.expenseCategoryId,
  description: "guarda",
  amount: new Decimal(1),
  dueOn: day,
  ...over,
});

const recurringBillData = (over: Record<string, unknown> = {}) => ({
  businessId: A.businessId,
  categoryId: A.expenseCategoryId,
  description: "guarda",
  amount: new Decimal(1),
  frequency: "MONTHLY" as const,
  dayOfMonth: 1,
  startOn: day,
  isActive: false,
  ...over,
});

const saleData = (over: Record<string, unknown> = {}) => {
  seq += 1;
  return {
    businessId: A.businessId,
    userId: A.userId,
    clientId: A.clientId,
    categoryId: A.revenueCategoryId,
    saleNumber: seq,
    saleOn: day,
    subtotal: new Decimal(1),
    total: new Decimal(1),
    clientRequestId: randomUUID(),
    ...over,
  };
};

const appointmentData = (over: Record<string, unknown> = {}) => ({
  businessId: A.businessId,
  kind: "DAY" as const,
  title: "guarda",
  scheduledOn: day,
  ...over,
});

describe("erro reconhecivel", () => {
  it("o DETAIL aponta tabela.coluna de cada guarda (INSERT, UPDATE e SQL direto)", async () => {
    await expectGuard(() => prisma.financialEntry.create({ data: entryData({ categoryId: B.expenseCategoryId }) }), "financial_entries.category_id");
    await expectGuard(() => prisma.financialEntry.update({ where: { id: A.entryId }, data: { billId: B.billId } }), "financial_entries.bill_id");
    await expectGuard(() => prisma.bill.update({ where: { id: A.billId }, data: { saleId: B.saleId } }), "bills.sale_id");
    await expectGuard(() => prisma.sale.create({ data: saleData({ clientId: B.clientId }) }), "sales.client_id");
    await expectGuard(
      () => prisma.saleItem.create({ data: { saleId: A.saleId, productId: B.productId, description: "x", quantity: new Decimal(1), unitPrice: new Decimal(1), lineTotal: new Decimal(1) } }),
      "sale_items.product_id"
    );
    await expectGuard(
      () => prisma.appointmentService.create({ data: { appointmentId: A.dayAppointmentId, productId: B.serviceId, nameSnapshot: "x", position: 70 } }),
      "appointment_services.product_id"
    );
    await expectGuard(
      () => prisma.$executeRaw`UPDATE recurring_bills SET category_id = ${B.expenseCategoryId} WHERE id = ${A.recurringBillId}`,
      "recurring_bills.category_id"
    );
  });
});

describe("financial_entries", () => {
  it("INSERT/UPDATE com categoria, recorrencia ou conta de B sao recusados", async () => {
    const before = await prisma.financialEntry.count({ where: { businessId: A.businessId } });
    await expectGuard(() => prisma.financialEntry.create({ data: entryData({ categoryId: B.expenseCategoryId }) }));
    await expectGuard(() => prisma.financialEntry.create({ data: entryData({ recurringEntryId: B.recurringEntryId, occurrenceDate: day }) }));
    await expectGuard(() => prisma.financialEntry.create({ data: entryData({ billId: B.billId, source: "BILL" }) }));
    expect(await prisma.financialEntry.count({ where: { businessId: A.businessId } })).toBe(before);

    await expectGuard(() => prisma.financialEntry.update({ where: { id: A.entryId }, data: { categoryId: B.expenseCategoryId } }));
    await expectGuard(() => prisma.financialEntry.update({ where: { id: A.entryId }, data: { recurringEntryId: B.recurringEntryId } }));
    await expectGuard(() => prisma.financialEntry.update({ where: { id: A.entryId }, data: { billId: B.billId } }));
    const unchanged = await prisma.financialEntry.findUniqueOrThrow({ where: { id: A.entryId } });
    expect(unchanged.categoryId).toBe(A.expenseCategoryId);
    expect(unchanged.recurringEntryId).toBeNull();
    expect(unchanged.billId).toBeNull();
  });

  it("mover o lancamento para outra empresa (business_id) com a categoria da antiga e recusado", async () => {
    await expectGuard(
      () => prisma.$executeRaw`UPDATE financial_entries SET business_id = ${B.businessId} WHERE id = ${A.entryId}`
    );
  });

  it("ligacoes validas continuam: categoria propria, global, recorrencia e conta propria, NULL", async () => {
    await prisma.financialEntry.create({ data: entryData() });
    await prisma.financialEntry.create({ data: entryData({ categoryId: global.expenseId }) });
    await prisma.financialEntry.create({ data: entryData({ recurringEntryId: A.recurringEntryId, occurrenceDate: day, source: "RECURRING" }) });
    await prisma.financialEntry.create({ data: entryData({ billId: A.billId, source: "BILL" }) });
    await prisma.financialEntry.update({ where: { id: A.entryId }, data: { categoryId: global.expenseId } });
    await prisma.financialEntry.update({ where: { id: A.entryId }, data: { categoryId: A.expenseCategoryId, recurringEntryId: null, billId: null } });
  });

  it("id inexistente continua caindo na FK de sempre (P2003), nao no guarda", async () => {
    const error = await prisma.financialEntry.create({ data: entryData({ categoryId: randomUUID() }) }).then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toMatchObject({ code: "P2003" });
  });

  it("ON DELETE SET NULL: excluir a recorrencia ou a conta desvincula o lancamento sem o guarda interferir", async () => {
    const recurring = await prisma.recurringEntry.create({ data: recurringEntryData() });
    const bill = await prisma.bill.create({ data: billData() });
    const entry = await prisma.financialEntry.create({
      data: entryData({ recurringEntryId: recurring.id, occurrenceDate: day, billId: bill.id, source: "BILL" }),
    });

    await prisma.recurringEntry.delete({ where: { id: recurring.id } });
    await prisma.bill.delete({ where: { id: bill.id } });

    const after = await prisma.financialEntry.findUniqueOrThrow({ where: { id: entry.id } });
    expect(after.recurringEntryId).toBeNull();
    expect(after.billId).toBeNull();
  });
});

describe("recurring_entries e recurring_bills", () => {
  it("categoria de B e recusada no INSERT e no UPDATE; global e propria passam", async () => {
    await expectGuard(() => prisma.recurringEntry.create({ data: recurringEntryData({ categoryId: B.expenseCategoryId }) }));
    await expectGuard(() => prisma.recurringEntry.update({ where: { id: A.recurringEntryId }, data: { categoryId: B.expenseCategoryId } }));
    await expectGuard(() => prisma.recurringBill.create({ data: recurringBillData({ categoryId: B.expenseCategoryId }) }));
    await expectGuard(() => prisma.recurringBill.update({ where: { id: A.recurringBillId }, data: { categoryId: B.expenseCategoryId } }));

    await prisma.recurringEntry.create({ data: recurringEntryData({ categoryId: global.expenseId }) });
    await prisma.recurringBill.create({ data: recurringBillData({ categoryId: global.expenseId }) });
    await prisma.recurringEntry.update({ where: { id: A.recurringEntryId }, data: { description: "outra" } });
  });
});

describe("bills", () => {
  it("INSERT/UPDATE com categoria, molde ou venda de B sao recusados", async () => {
    const before = await prisma.bill.count({ where: { businessId: A.businessId } });
    await expectGuard(() => prisma.bill.create({ data: billData({ categoryId: B.expenseCategoryId }) }));
    await expectGuard(() => prisma.bill.create({ data: billData({ recurringBillId: B.recurringBillId, occurrenceDate: day }) }));
    await expectGuard(() => prisma.bill.create({ data: billData({ saleId: B.saleId }) }));
    expect(await prisma.bill.count({ where: { businessId: A.businessId } })).toBe(before);

    await expectGuard(() => prisma.bill.update({ where: { id: A.billId }, data: { categoryId: B.expenseCategoryId } }));
    await expectGuard(() => prisma.bill.update({ where: { id: A.billId }, data: { recurringBillId: B.recurringBillId } }));
    await expectGuard(() => prisma.bill.update({ where: { id: A.billId }, data: { saleId: B.saleId } }));
    const unchanged = await prisma.bill.findUniqueOrThrow({ where: { id: A.billId } });
    expect(unchanged.categoryId).toBe(A.expenseCategoryId);
    expect(unchanged.recurringBillId).toBeNull();
    expect(unchanged.saleId).toBeNull();
  });

  it("ligacoes validas continuam; ON DELETE SET NULL (molde e venda) desvincula a conta", async () => {
    await prisma.bill.create({ data: billData({ categoryId: global.expenseId }) });
    await prisma.bill.create({ data: billData({ recurringBillId: A.recurringBillId, occurrenceDate: day }) });
    await prisma.bill.create({ data: billData({ saleId: A.saleId }) });

    const molde = await prisma.recurringBill.create({ data: recurringBillData() });
    const venda = await prisma.sale.create({ data: saleData() });
    const bill = await prisma.bill.create({ data: billData({ recurringBillId: molde.id, saleId: venda.id, occurrenceDate: day }) });
    await prisma.recurringBill.delete({ where: { id: molde.id } });
    await prisma.sale.delete({ where: { id: venda.id } });
    const after = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(after.recurringBillId).toBeNull();
    expect(after.saleId).toBeNull();
  });
});

describe("sales e sale_items", () => {
  it("INSERT/UPDATE de venda com cliente, categoria ou agendamento de B sao recusados", async () => {
    const before = await prisma.sale.count({ where: { businessId: A.businessId } });
    await expectGuard(() => prisma.sale.create({ data: saleData({ clientId: B.clientId }) }));
    await expectGuard(() => prisma.sale.create({ data: saleData({ categoryId: B.revenueCategoryId }) }));
    await expectGuard(() => prisma.sale.create({ data: saleData({ appointmentId: B.dayAppointmentId }) }));
    expect(await prisma.sale.count({ where: { businessId: A.businessId } })).toBe(before);

    await expectGuard(() => prisma.sale.update({ where: { id: A.saleId }, data: { clientId: B.clientId } }));
    await expectGuard(() => prisma.sale.update({ where: { id: A.saleId }, data: { categoryId: B.revenueCategoryId } }));
    await expectGuard(() => prisma.sale.update({ where: { id: A.saleId }, data: { appointmentId: B.dayAppointmentId } }));
    const unchanged = await prisma.sale.findUniqueOrThrow({ where: { id: A.saleId } });
    expect(unchanged.clientId).toBe(A.clientId);
    expect(unchanged.categoryId).toBe(A.revenueCategoryId);
    expect(unchanged.appointmentId).toBeNull();
  });

  it("vendas validas: categoria global, rastro de agendamento proprio, e ON DELETE SET NULL do rastro", async () => {
    await prisma.sale.create({ data: saleData({ categoryId: global.revenueId }) });
    const appointment = await prisma.appointment.create({ data: appointmentData() });
    const sale = await prisma.sale.create({ data: saleData({ appointmentId: appointment.id }) });
    await prisma.appointment.delete({ where: { id: appointment.id } });
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: sale.id } })).appointmentId).toBeNull();
  });

  it("item de venda com produto de B e recusado (INSERT, UPDATE e mover o item para a venda de B)", async () => {
    const item = (productId: string | null, saleId = A.saleId) => ({
      saleId,
      productId,
      description: "guarda",
      quantity: new Decimal(1),
      unitPrice: new Decimal(1),
      lineTotal: new Decimal(1),
    });
    const before = await prisma.saleItem.count({ where: { saleId: A.saleId } });
    await expectGuard(() => prisma.saleItem.create({ data: item(B.productId) }));
    expect(await prisma.saleItem.count({ where: { saleId: A.saleId } })).toBe(before);

    const own = await prisma.saleItem.create({ data: item(A.productId) });
    await expectGuard(() => prisma.saleItem.update({ where: { id: own.id }, data: { productId: B.productId } }));
    // Mover o item (com produto de A) para a venda de B: o pai passa a ser outra empresa.
    await expectGuard(() => prisma.saleItem.update({ where: { id: own.id }, data: { saleId: B.saleId } }));
    expect((await prisma.saleItem.findUniqueOrThrow({ where: { id: own.id } })).saleId).toBe(A.saleId);

    // Item digitado a mao (sem produto) e produto proprio passam.
    await prisma.saleItem.create({ data: item(null) });
  });

  it("ON DELETE SET NULL: excluir o produto desvincula o item de venda e o servico do agendamento", async () => {
    const product = await prisma.product.create({ data: { businessId: A.businessId, name: "Descartavel", type: "SERVICO", durationMinutes: 10 } });
    const item = await prisma.saleItem.create({
      data: { saleId: A.saleId, productId: product.id, description: "x", quantity: new Decimal(1), unitPrice: new Decimal(1), lineTotal: new Decimal(1) },
    });
    const service = await prisma.appointmentService.create({
      data: { appointmentId: A.dayAppointmentId, productId: product.id, nameSnapshot: "x", position: 50 },
    });
    await prisma.product.delete({ where: { id: product.id } });
    expect((await prisma.saleItem.findUniqueOrThrow({ where: { id: item.id } })).productId).toBeNull();
    expect((await prisma.appointmentService.findUniqueOrThrow({ where: { id: service.id } })).productId).toBeNull();
  });
});

describe("appointments e appointment_services", () => {
  it("INSERT/UPDATE de agendamento com cliente, categoria ou venda de B sao recusados", async () => {
    const before = await prisma.appointment.count({ where: { businessId: A.businessId } });
    await expectGuard(() => prisma.appointment.create({ data: appointmentData({ clientId: B.clientId }) }));
    await expectGuard(() =>
      prisma.appointment.create({ data: appointmentData({ categoryId: B.revenueCategoryId, paymentTiming: "AVISTA" }) })
    );
    await expectGuard(() => prisma.appointment.create({ data: appointmentData({ saleId: B.saleId }) }));
    expect(await prisma.appointment.count({ where: { businessId: A.businessId } })).toBe(before);

    await expectGuard(() => prisma.appointment.update({ where: { id: A.dayAppointmentId }, data: { clientId: B.clientId } }));
    await expectGuard(() => prisma.appointment.update({ where: { id: A.dayAppointmentId }, data: { categoryId: B.revenueCategoryId } }));
    await expectGuard(() => prisma.appointment.update({ where: { id: A.dayAppointmentId }, data: { saleId: B.saleId } }));
    const unchanged = await prisma.appointment.findUniqueOrThrow({ where: { id: A.dayAppointmentId } });
    expect(unchanged.clientId).toBe(A.clientId);
    expect(unchanged.categoryId).toBe(A.revenueCategoryId);
    expect(unchanged.saleId).toBeNull();
  });

  it("agendamentos validos: categoria global, venda propria, sem cliente", async () => {
    await prisma.appointment.create({ data: appointmentData({ categoryId: global.revenueId, paymentTiming: "AVISTA" }) });
    await prisma.appointment.create({ data: appointmentData({ clientId: A.clientId }) });
    const sale = await prisma.sale.create({ data: saleData() });
    const appointment = await prisma.appointment.create({ data: appointmentData() });
    await prisma.appointment.update({ where: { id: appointment.id }, data: { saleId: sale.id } });
  });

  it("servico do agendamento com produto de B e recusado (INSERT, UPDATE e mover para o agendamento de B)", async () => {
    const service = (productId: string | null, appointmentId = A.dayAppointmentId, position = 60) => ({
      appointmentId,
      productId,
      nameSnapshot: "guarda",
      position,
    });
    await expectGuard(() => prisma.appointmentService.create({ data: service(B.serviceId) }));

    const own = await prisma.appointmentService.create({ data: service(A.serviceId, A.dayAppointmentId, 61) });
    await expectGuard(() => prisma.appointmentService.update({ where: { id: own.id }, data: { productId: B.serviceId } }));
    await expectGuard(() => prisma.appointmentService.update({ where: { id: own.id }, data: { appointmentId: B.dayAppointmentId } }));
    expect((await prisma.appointmentService.findUniqueOrThrow({ where: { id: own.id } })).appointmentId).toBe(A.dayAppointmentId);

    await prisma.appointmentService.create({ data: service(null, A.dayAppointmentId, 62) });
  });

  it("parcelas planejadas do agendamento nao tem outra FK de empresa e continuam gravando", async () => {
    await prisma.appointmentInstallment.create({
      data: { appointmentId: A.dayAppointmentId, position: 1, dueOn: day, amount: new Decimal(1) },
    });
  });
});

describe("categorias globais e exclusao de empresa", () => {
  it("excluir uma empresa inteira (CASCADE) com tudo ligado a ela funciona", async () => {
    const C = await createWorld("GC");
    await destroyWorlds([C]);
    expect(await prisma.business.count({ where: { id: C.businessId } })).toBe(0);
  });
});
