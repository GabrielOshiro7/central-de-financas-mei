import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import {
  createWorld,
  destroyWorlds,
  globalCategories,
  type World,
} from "../../helpers/crossBusinessFixture";
import { createTransaction, updateTransaction, deleteTransaction, type TransactionInput } from "@/lib/finance/mutations";
import {
  createRecurringEntry,
  updateRecurringEntry,
  setRecurringEntryActive,
  deleteRecurringEntry,
  type RecurringEntryInput,
} from "@/lib/finance/recurring/mutations";
import {
  createBill,
  updateBill,
  cancelBill,
  settleBill,
  revertBillSettlement,
  createRecurringBill,
  updateRecurringBill,
  setRecurringBillActive,
  deleteRecurringBill,
  type BillInput,
  type RecurringBillInput,
} from "@/lib/finance/bills/mutations";
import { materializeRecurringEntries } from "@/lib/finance/recurring/materialize";
import { materializeRecurringBills } from "@/lib/finance/bills/materialize";
import { confirmImport } from "@/lib/finance/importConfirm";
import {
  createSale,
  updateSale,
  confirmSale,
  cancelSale,
  setSaleCompleted,
  updateSaleNotes,
  type CreateSaleInput,
  type SaleUpdateInput,
} from "@/lib/sales/mutations";
import {
  createDayAppointment,
  updateDayAppointment,
  updateAppointment,
  changeAppointmentStatus,
  completeAppointment,
  type CompleteAppointmentInput,
} from "@/lib/agenda/mutations";
import { completeDayAppointment } from "@/lib/agenda/dayCompletion";
import { undoAppointmentCompletion } from "@/lib/agenda/undoCompletion";
import { autoCompleteDueAppointments } from "@/lib/agenda/autoComplete";
import { dayAppointmentInputSchema } from "@/lib/agenda/schema";
import { updateClient, setClientActive, type ClientInput } from "@/lib/clients/mutations";
import { getBusinessClock } from "@/lib/time/businessClock";
import { POST as postSale } from "@/app/api/vendas/route";
import { PATCH as patchSale } from "@/app/api/vendas/[id]/route";
import { POST as postAgenda } from "@/app/api/agenda/route";
import { POST as postAgendaStatus } from "@/app/api/agenda/[id]/status/route";
import { POST as postTransaction } from "@/app/api/financeiro/transactions/route";
import { POST as postImportConfirm } from "@/app/api/financeiro/import/confirm/route";

// Isolamento entre empresas (seguranca fase 3). As rotas pegam a empresa da SESSAO, mas o corpo traz ids de
// outras tabelas (clientId, productId, categoryId, appointmentId...). Aqui a empresa A tenta, em cada caminho de
// escrita, usar ids da empresa B. Para cada ataque o teste confirma tres coisas:
//   1. a recusa (ok: false / status de erro);
//   2. que a resposta e IDENTICA a de um id que nao existe em lugar nenhum (nao revela que o id existe em B);
//   3. que NADA mudou no banco (nem em A nem em B): contagens e linhas-chave, inclusive updatedAt.
// Categoria global do sistema (business_id NULL) e permitida; a de outra empresa nao.
const session = vi.hoisted(() => ({ user: null as null | { id: string; name: string; email: string } }));
vi.mock("@/lib/auth/cookies", () => ({ getCurrentUser: async () => session.user }));

let A: World;
let B: World;
let global: { revenueId: string; expenseId: string };
const GHOST = randomUUID();
const TZ = "Asia/Tokyo";

beforeAll(async () => {
  A = await createWorld("A");
  B = await createWorld("B");
  global = await globalCategories();
  const userA = await prisma.user.findUniqueOrThrow({ where: { id: A.userId } });
  session.user = { id: userA.id, name: userA.name, email: userA.email };
});

afterAll(async () => {
  await destroyWorlds([A, B]);
});

// Estado completo das duas empresas: contagens + as linhas-chave com filhos. Comparado como texto antes e depois.
async function worldState(w: World) {
  const where = { businessId: w.businessId };
  const [business, entries, recurringEntries, recurringBills, bills, sales, appointments, products, clients, categories] = await Promise.all([
    prisma.business.findUniqueOrThrow({ where: { id: w.businessId } }),
    prisma.financialEntry.findMany({ where, orderBy: { id: "asc" } }),
    prisma.recurringEntry.findMany({ where, orderBy: { id: "asc" } }),
    prisma.recurringBill.findMany({ where, orderBy: { id: "asc" } }),
    prisma.bill.findMany({ where, orderBy: { id: "asc" } }),
    prisma.sale.findMany({ where, orderBy: { id: "asc" }, include: { items: { orderBy: { id: "asc" } } } }),
    prisma.appointment.findMany({
      where,
      orderBy: { id: "asc" },
      include: { services: { orderBy: { position: "asc" } }, installments: { orderBy: { position: "asc" } } },
    }),
    prisma.product.findMany({ where, orderBy: { id: "asc" } }),
    prisma.client.findMany({ where, orderBy: { id: "asc" } }),
    prisma.category.findMany({ where, orderBy: { id: "asc" } }),
  ]);
  return { business, entries, recurringEntries, recurringBills, bills, sales, appointments, products, clients, categories };
}

async function state() {
  return JSON.stringify({ a: await worldState(A), b: await worldState(B) });
}

type Refusable = { ok: boolean; error?: string };

// Roda o ataque (com ids de B) e o "ataque fantasma" (mesmo pedido com um id que nao existe em lugar nenhum):
// as duas respostas tem que ser recusas IGUAIS, e o banco nao pode mudar em nenhuma das duas.
async function expectRefusedLikeGhost(attack: () => Promise<Refusable>, ghost: () => Promise<Refusable>) {
  const before = await state();
  const attacked = await attack();
  const ghosted = await ghost();
  expect(attacked.ok).toBe(false);
  expect(attacked.error).toBeTruthy();
  expect(attacked.error).toBe(ghosted.error);
  expect(await state()).toBe(before);
}

describe("lancamentos e recorrentes", () => {
  const tx = (categoryId: string): TransactionInput => ({
    type: "EXPENSE",
    description: "Ataque",
    categoryId,
    amount: 5,
    occurredOn: "2026-12-01",
  });

  it("criar lancamento com categoria de outra empresa e recusado; categoria global e a propria passam", async () => {
    await expectRefusedLikeGhost(
      () => createTransaction(A.businessId, A.userId, tx(B.expenseCategoryId)),
      () => createTransaction(A.businessId, A.userId, tx(GHOST))
    );
    expect((await createTransaction(A.businessId, A.userId, tx(global.expenseId))).ok).toBe(true);
    expect((await createTransaction(A.businessId, A.userId, tx(A.expenseCategoryId))).ok).toBe(true);
  });

  it("editar lancamento proprio com categoria de B, ou editar/excluir o lancamento de B, e recusado", async () => {
    await expectRefusedLikeGhost(
      () => updateTransaction(A.businessId, A.entryId, tx(B.expenseCategoryId)),
      () => updateTransaction(A.businessId, A.entryId, tx(GHOST))
    );
    await expectRefusedLikeGhost(
      () => updateTransaction(A.businessId, B.entryId, tx(A.expenseCategoryId)),
      () => updateTransaction(A.businessId, GHOST, tx(A.expenseCategoryId))
    );
    await expectRefusedLikeGhost(
      () => deleteTransaction(A.businessId, B.entryId),
      () => deleteTransaction(A.businessId, GHOST)
    );
  });

  const recurring = (categoryId: string): RecurringEntryInput => ({
    type: "EXPENSE",
    categoryId,
    description: "Ataque",
    amount: 5,
    frequency: "MONTHLY",
    dayOfMonth: 5,
    startOn: "2026-12-01",
  });

  it("recorrencia (lancamento): criar/editar com categoria de B e mexer na recorrencia de B sao recusados", async () => {
    await expectRefusedLikeGhost(
      () => createRecurringEntry(A.businessId, recurring(B.expenseCategoryId)),
      () => createRecurringEntry(A.businessId, recurring(GHOST))
    );
    await expectRefusedLikeGhost(
      () => updateRecurringEntry(A.businessId, A.recurringEntryId, recurring(B.expenseCategoryId)),
      () => updateRecurringEntry(A.businessId, A.recurringEntryId, recurring(GHOST))
    );
    await expectRefusedLikeGhost(
      () => updateRecurringEntry(A.businessId, B.recurringEntryId, recurring(A.expenseCategoryId)),
      () => updateRecurringEntry(A.businessId, GHOST, recurring(A.expenseCategoryId))
    );
    await expectRefusedLikeGhost(
      () => setRecurringEntryActive(A.businessId, B.recurringEntryId, false),
      () => setRecurringEntryActive(A.businessId, GHOST, false)
    );
    await expectRefusedLikeGhost(
      () => deleteRecurringEntry(A.businessId, B.recurringEntryId),
      () => deleteRecurringEntry(A.businessId, GHOST)
    );
  });

  it("a materializacao de A nunca gera lancamentos a partir do molde de B", async () => {
    const beforeB = await prisma.financialEntry.count({ where: { businessId: B.businessId } });
    await materializeRecurringEntries(A.businessId, A.userId, new Date("2026-12-10T00:00:00Z"));
    expect(await prisma.financialEntry.count({ where: { businessId: B.businessId } })).toBe(beforeB);
    expect(await prisma.financialEntry.count({ where: { recurringEntryId: B.recurringEntryId } })).toBe(0);

    // Tudo o que A gerou aponta para molde e categoria dela.
    const generated = await prisma.financialEntry.findMany({ where: { businessId: A.businessId, source: "RECURRING" } });
    expect(generated.length).toBeGreaterThan(0);
    expect(generated.every((e) => e.recurringEntryId === A.recurringEntryId && e.categoryId === A.expenseCategoryId)).toBe(true);
  });
});

describe("contas a pagar/receber", () => {
  const bill = (categoryId: string): BillInput => ({ categoryId, description: "Ataque", amount: 5, dueOn: "2026-12-30" });
  const recurringBill = (categoryId: string): RecurringBillInput => ({
    categoryId,
    description: "Ataque",
    amount: 5,
    frequency: "MONTHLY",
    dayOfMonth: 5,
    startOn: "2026-12-01",
  });

  it("criar/editar conta com categoria de B e recusado; global e propria passam", async () => {
    await expectRefusedLikeGhost(
      () => createBill(A.businessId, "PAYABLE", bill(B.expenseCategoryId)),
      () => createBill(A.businessId, "PAYABLE", bill(GHOST))
    );
    await expectRefusedLikeGhost(
      () => updateBill(A.businessId, A.billId, "PAYABLE", bill(B.expenseCategoryId)),
      () => updateBill(A.businessId, A.billId, "PAYABLE", bill(GHOST))
    );
    expect((await createBill(A.businessId, "PAYABLE", bill(global.expenseId))).ok).toBe(true);
    expect((await createBill(A.businessId, "PAYABLE", bill(A.expenseCategoryId))).ok).toBe(true);
  });

  it("editar, cancelar, pagar e reverter a conta de B e recusado e nada de A/B muda (nenhum lancamento nasce)", async () => {
    await expectRefusedLikeGhost(
      () => updateBill(A.businessId, B.billId, "PAYABLE", bill(A.expenseCategoryId)),
      () => updateBill(A.businessId, GHOST, "PAYABLE", bill(A.expenseCategoryId))
    );
    await expectRefusedLikeGhost(
      () => cancelBill(A.businessId, B.billId),
      () => cancelBill(A.businessId, GHOST)
    );
    await expectRefusedLikeGhost(
      () => settleBill(A.businessId, A.userId, B.billId),
      () => settleBill(A.businessId, A.userId, GHOST)
    );
    await expectRefusedLikeGhost(
      () => revertBillSettlement(A.businessId, B.billId),
      () => revertBillSettlement(A.businessId, GHOST)
    );
  });

  it("conta recorrente: criar/editar com categoria de B e mexer na de B sao recusados", async () => {
    await expectRefusedLikeGhost(
      () => createRecurringBill(A.businessId, "PAYABLE", recurringBill(B.expenseCategoryId)),
      () => createRecurringBill(A.businessId, "PAYABLE", recurringBill(GHOST))
    );
    await expectRefusedLikeGhost(
      () => updateRecurringBill(A.businessId, A.recurringBillId, "PAYABLE", recurringBill(B.expenseCategoryId)),
      () => updateRecurringBill(A.businessId, A.recurringBillId, "PAYABLE", recurringBill(GHOST))
    );
    await expectRefusedLikeGhost(
      () => updateRecurringBill(A.businessId, B.recurringBillId, "PAYABLE", recurringBill(A.expenseCategoryId)),
      () => updateRecurringBill(A.businessId, GHOST, "PAYABLE", recurringBill(A.expenseCategoryId))
    );
    await expectRefusedLikeGhost(
      () => setRecurringBillActive(A.businessId, B.recurringBillId, true),
      () => setRecurringBillActive(A.businessId, GHOST, true)
    );
    await expectRefusedLikeGhost(
      () => deleteRecurringBill(A.businessId, B.recurringBillId),
      () => deleteRecurringBill(A.businessId, GHOST)
    );
  });

  it("a materializacao de contas de A nunca gera contas a partir do molde de B", async () => {
    await prisma.recurringBill.update({ where: { id: B.recurringBillId }, data: { isActive: true } });
    const beforeB = await prisma.bill.count({ where: { businessId: B.businessId } });
    await materializeRecurringBills(A.businessId, await getBusinessClock(A.businessId, new Date("2026-12-10T00:00:00Z")));
    expect(await prisma.bill.count({ where: { businessId: B.businessId } })).toBe(beforeB);
    expect(await prisma.bill.count({ where: { recurringBillId: B.recurringBillId } })).toBe(0);
    await prisma.recurringBill.update({ where: { id: B.recurringBillId }, data: { isActive: false } });
  });
});

describe("importacao", () => {
  const row = (overrides: Record<string, string> = {}) => ({
    rowNumber: 2,
    data: "2026-12-01",
    tipo: "receita",
    categoria: "Frete Ataque",
    descricao: "Linha importada",
    valor: "50",
    observacao: "",
    ...overrides,
  });

  it("decisao 'map' para a categoria de B nao e aceita: a categoria e criada na empresa A", async () => {
    const result = await confirmImport(
      A.businessId,
      A.userId,
      "BRL",
      TZ,
      [row()],
      "import_anyway",
      [{ key: "REVENUE:frete ataque", action: "map", mapToCategoryId: B.revenueCategoryId }]
    );
    expect(result.inserted).toBe(1);
    expect(result.categoriesCreated).toBe(1);

    const entry = await prisma.financialEntry.findFirstOrThrow({ where: { businessId: A.businessId, description: "Linha importada" } });
    expect(entry.categoryId).not.toBe(B.revenueCategoryId);
    const category = await prisma.category.findUniqueOrThrow({ where: { id: entry.categoryId } });
    expect(category.businessId).toBe(A.businessId);
  });

  it("linha que cita pelo nome a categoria propria de B nao a usa: nasce uma categoria de A", async () => {
    const bName = (await prisma.category.findUniqueOrThrow({ where: { id: B.expenseCategoryId } })).name;
    const result = await confirmImport(A.businessId, A.userId, "BRL", TZ, [row({ tipo: "despesa", categoria: bName, descricao: "Cita B" })], "import_anyway");
    expect(result.inserted).toBe(1);

    const entry = await prisma.financialEntry.findFirstOrThrow({ where: { businessId: A.businessId, description: "Cita B" } });
    expect(entry.categoryId).not.toBe(B.expenseCategoryId);
    expect((await prisma.category.findUniqueOrThrow({ where: { id: entry.categoryId } })).businessId).toBe(A.businessId);
  });

  it("pela rota: decisao 'map' para a categoria de B nao liga o lancamento a B", async () => {
    const res = await postImportConfirm(
      json("http://test/api/financeiro/import/confirm", {
        duplicateAction: "import_anyway",
        categoryDecisions: [{ key: "REVENUE:frete rota", action: "map", mapToCategoryId: B.revenueCategoryId }],
        rows: [row({ categoria: "Frete Rota", descricao: "Importada pela rota" })],
      }),
      {}
    );
    expect(res.status).toBe(200);
    const entry = await prisma.financialEntry.findFirstOrThrow({ where: { businessId: A.businessId, description: "Importada pela rota" } });
    expect((await prisma.category.findUniqueOrThrow({ where: { id: entry.categoryId } })).businessId).toBe(A.businessId);
  });
});

describe("vendas", () => {
  const saleInput = (over: Partial<CreateSaleInput> = {}): CreateSaleInput => ({
    clientRequestId: randomUUID(),
    status: "CONFIRMED",
    clientId: A.clientId,
    categoryId: A.revenueCategoryId,
    saleOn: "2026-12-01",
    items: [{ productId: A.productId, description: "Item", quantity: 1, unitPrice: 100 }],
    discount: null,
    installments: [{ dueOn: "2026-12-01", amount: 100, paidNow: true }],
    ...over,
  });

  const updateInput = (over: Partial<SaleUpdateInput> = {}): SaleUpdateInput => ({
    clientId: A.clientId,
    categoryId: A.revenueCategoryId,
    saleOn: "2026-12-02",
    items: [{ productId: A.productId, description: "Item", quantity: 1, unitPrice: 100 }],
    discount: null,
    installments: [{ dueOn: "2026-12-02", amount: 100 }],
    ...over,
  });

  const withProduct = (productId: string) => [{ productId, description: "Item", quantity: 1, unitPrice: 100 }];

  it("criar venda com cliente, categoria, produto ou agendamento de B e recusado (sem gastar numero de venda)", async () => {
    const cases: Array<[string, (id: string) => Partial<CreateSaleInput>, string]> = [
      ["cliente", (id) => ({ clientId: id }), B.clientId],
      ["categoria", (id) => ({ categoryId: id }), B.revenueCategoryId],
      ["produto", (id) => ({ items: withProduct(id) }), B.productId],
      ["agendamento (rastro)", (id) => ({ appointmentId: id }), B.dayAppointmentId],
    ];
    for (const [, over, bId] of cases) {
      await expectRefusedLikeGhost(
        () => createSale(A.businessId, A.userId, saleInput(over(bId))),
        () => createSale(A.businessId, A.userId, saleInput(over(GHOST)))
      );
    }
  });

  it("criar venda com categoria global e itens/cliente proprios funciona", async () => {
    const created = await createSale(A.businessId, A.userId, saleInput({ categoryId: global.revenueId }));
    expect(created.ok).toBe(true);
  });

  it("editar venda propria com cliente, categoria ou produto de B e recusado", async () => {
    const cases: Array<[(id: string) => Partial<SaleUpdateInput>, string]> = [
      [(id) => ({ clientId: id }), B.clientId],
      [(id) => ({ categoryId: id }), B.revenueCategoryId],
      [(id) => ({ items: withProduct(id) }), B.productId],
    ];
    for (const [over, bId] of cases) {
      await expectRefusedLikeGhost(
        () => updateSale(A.businessId, A.saleId, updateInput(over(bId))),
        () => updateSale(A.businessId, A.saleId, updateInput(over(GHOST)))
      );
    }
  });

  it("editar, confirmar, cancelar, concluir e anotar a venda de B e recusado", async () => {
    await expectRefusedLikeGhost(
      () => updateSale(A.businessId, B.saleId, updateInput()),
      () => updateSale(A.businessId, GHOST, updateInput())
    );
    await expectRefusedLikeGhost(
      () => confirmSale(A.businessId, B.draftSaleId, { installments: [{ dueOn: "2026-12-20", amount: 100 }] }),
      () => confirmSale(A.businessId, GHOST, { installments: [{ dueOn: "2026-12-20", amount: 100 }] })
    );
    await expectRefusedLikeGhost(
      () => cancelSale(A.businessId, B.saleId),
      () => cancelSale(A.businessId, GHOST)
    );
    await expectRefusedLikeGhost(
      () => setSaleCompleted(A.businessId, B.saleId),
      () => setSaleCompleted(A.businessId, GHOST)
    );
    await expectRefusedLikeGhost(
      () => updateSaleNotes(A.businessId, B.saleId, "invadido"),
      () => updateSaleNotes(A.businessId, GHOST, "invadido")
    );
  });
});

describe("clientes", () => {
  const input: ClientInput = { name: "Invadido", clientType: "PESSOA_FISICA" };

  it("editar ou inativar o cliente de B e recusado", async () => {
    await expectRefusedLikeGhost(
      () => updateClient(A.businessId, B.clientId, input),
      () => updateClient(A.businessId, GHOST, input)
    );
    await expectRefusedLikeGhost(
      () => setClientActive(A.businessId, B.clientId, false),
      () => setClientActive(A.businessId, GHOST, false)
    );
  });
});

describe("agenda", () => {
  // Monta a entrada do fluxo DAY pelo mesmo schema da rota (o que o app entrega a createDayAppointment).
  const dayInput = (over: Record<string, unknown> = {}) =>
    dayAppointmentInputSchema("BRL").parse({
      clientId: A.clientId,
      scheduledOn: "2099-03-01",
      services: [{ productId: A.serviceId, quantity: 1, unitPrice: 60 }],
      categoryId: A.revenueCategoryId,
      paymentTiming: "AVISTA",
      paymentMethod: "PIX",
      installments: [],
      ...over,
    });

  // Funcao (e nao constante) porque A/B so existem depois do beforeAll.
  function cases() {
    return [
      ["cliente", (id: string) => ({ clientId: id }), B.clientId],
      ["servico", (id: string) => ({ services: [{ productId: id, quantity: 1, unitPrice: 60 }] }), B.serviceId],
      ["categoria", (id: string) => ({ categoryId: id }), B.revenueCategoryId],
    ] as Array<[string, (id: string) => Record<string, unknown>, string]>;
  }

  it("criar atendimento DAY com cliente, servico ou categoria de B e recusado", async () => {
    for (const [, over, bId] of cases()) {
      await expectRefusedLikeGhost(
        () => createDayAppointment(A.businessId, dayInput(over(bId))),
        () => createDayAppointment(A.businessId, dayInput(over(GHOST)))
      );
    }
  });

  it("criar atendimento DAY com categoria global e dados proprios funciona", async () => {
    expect((await createDayAppointment(A.businessId, dayInput({ categoryId: global.revenueId }))).ok).toBe(true);
  });

  it("editar atendimento DAY proprio com ids de B, ou editar o de B, e recusado", async () => {
    for (const [, over, bId] of cases()) {
      await expectRefusedLikeGhost(
        () => updateDayAppointment(A.businessId, A.dayAppointmentId, dayInput(over(bId))),
        () => updateDayAppointment(A.businessId, A.dayAppointmentId, dayInput(over(GHOST)))
      );
    }
    await expectRefusedLikeGhost(
      () => updateDayAppointment(A.businessId, B.dayAppointmentId, dayInput()),
      () => updateDayAppointment(A.businessId, GHOST, dayInput())
    );
  });

  it("editar atendimento TIMED proprio com cliente/servico de B, ou editar o de B, e recusado", async () => {
    const timed = (clientId: string, productId: string) => ({
      clientId,
      startAt: new Date("2099-02-02T10:00:00Z"),
      services: [{ productId }],
    });
    await expectRefusedLikeGhost(
      () => updateAppointment(A.businessId, A.timedAppointmentId, timed(B.clientId, A.serviceId)),
      () => updateAppointment(A.businessId, A.timedAppointmentId, timed(GHOST, A.serviceId))
    );
    await expectRefusedLikeGhost(
      () => updateAppointment(A.businessId, A.timedAppointmentId, timed(A.clientId, B.serviceId)),
      () => updateAppointment(A.businessId, A.timedAppointmentId, timed(A.clientId, GHOST))
    );
    await expectRefusedLikeGhost(
      () => updateAppointment(A.businessId, B.timedAppointmentId, timed(A.clientId, A.serviceId)),
      () => updateAppointment(A.businessId, GHOST, timed(A.clientId, A.serviceId))
    );
  });

  it("mudar o status do atendimento de B e recusado", async () => {
    for (const id of [B.dayAppointmentId, B.timedAppointmentId]) {
      await expectRefusedLikeGhost(
        () => changeAppointmentStatus(A.businessId, id, "CANCELADO"),
        () => changeAppointmentStatus(A.businessId, GHOST, "CANCELADO")
      );
    }
  });

  const completion = (over: Partial<CompleteAppointmentInput> = {}): CompleteAppointmentInput => ({
    categoryId: A.revenueCategoryId,
    items: [{ productId: A.serviceId, description: "Servico", quantity: 1, unitPrice: 60 }],
    installments: [{ dueDate: "2099-02-01", amount: 60, paidNow: true }],
    ...over,
  });

  it("concluir atendimento TIMED proprio com categoria/produto de B e recusado e desfeito por inteiro (rollback)", async () => {
    await expectRefusedLikeGhost(
      () => completeAppointment(A.businessId, A.userId, A.timedAppointmentId, completion({ categoryId: B.revenueCategoryId }), TZ),
      () => completeAppointment(A.businessId, A.userId, A.timedAppointmentId, completion({ categoryId: GHOST }), TZ)
    );
    await expectRefusedLikeGhost(
      () =>
        completeAppointment(
          A.businessId,
          A.userId,
          A.timedAppointmentId,
          completion({ items: [{ productId: B.productId, description: "Servico", quantity: 1, unitPrice: 60 }] }),
          TZ
        ),
      () =>
        completeAppointment(
          A.businessId,
          A.userId,
          A.timedAppointmentId,
          completion({ items: [{ productId: GHOST, description: "Servico", quantity: 1, unitPrice: 60 }] }),
          TZ
        )
    );
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: A.timedAppointmentId } })).status).toBe("AGENDADO");
  });

  it("concluir, desfazer e concluir automaticamente o atendimento de B e recusado", async () => {
    await expectRefusedLikeGhost(
      () => completeAppointment(A.businessId, A.userId, B.timedAppointmentId, completion(), TZ),
      () => completeAppointment(A.businessId, A.userId, GHOST, completion(), TZ)
    );
    const clock = await getBusinessClock(A.businessId);
    await expectRefusedLikeGhost(
      () => completeDayAppointment(A.businessId, B.dayAppointmentId, clock),
      () => completeDayAppointment(A.businessId, GHOST, clock)
    );
    await expectRefusedLikeGhost(
      () => undoAppointmentCompletion(A.businessId, B.dayAppointmentId, "AGENDADO"),
      () => undoAppointmentCompletion(A.businessId, GHOST, "AGENDADO")
    );
  });

  it("a conclusao automatica de A nunca conclui atendimento vencido de B", async () => {
    const due = await prisma.appointment.create({
      data: { businessId: B.businessId, kind: "DAY", title: "Reuniao vencida", scheduledOn: new Date("2020-01-01T00:00:00Z"), autoCompleteEligible: true },
    });
    const result = await autoCompleteDueAppointments(A.businessId, await getBusinessClock(A.businessId));
    expect(result.failed).toBe(0);
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: due.id } })).status).toBe("AGENDADO");
  });
});

describe("pelas rotas (empresa da sessao, ids no corpo)", () => {
  async function respond(res: Response) {
    return { status: res.status, body: await res.json() };
  }

  // Mesmo pedido com o id de B e com um fantasma: status e corpo iguais, nada gravado.
  async function expectSameRefusal(attack: () => Promise<Response>, ghost: () => Promise<Response>, status: number) {
    const before = await state();
    const attacked = await respond(await attack());
    const ghosted = await respond(await ghost());
    expect(attacked.status).toBe(status);
    expect(attacked).toEqual(ghosted);
    expect(await state()).toBe(before);
  }

  const saleBody = (over: Record<string, unknown> = {}) => ({
    clientRequestId: randomUUID(),
    status: "CONFIRMED",
    clientId: A.clientId,
    categoryId: A.revenueCategoryId,
    saleDate: "2026-12-01",
    items: [{ productId: A.productId, description: "Item", quantity: 1, unitPrice: 100 }],
    installments: [{ dueDate: "2026-12-01", amount: 100, paidNow: true }],
    ...over,
  });

  it("POST /api/vendas com cliente, categoria ou produto de B responde como id inexistente", async () => {
    const attempts: Array<[(id: string) => Record<string, unknown>, string]> = [
      [(id) => ({ clientId: id }), B.clientId],
      [(id) => ({ categoryId: id }), B.revenueCategoryId],
      [(id) => ({ items: [{ productId: id, description: "Item", quantity: 1, unitPrice: 100 }] }), B.productId],
    ];
    for (const [over, bId] of attempts) {
      await expectSameRefusal(
        () => postSale(json("http://test/api/vendas", saleBody(over(bId))), {}),
        () => postSale(json("http://test/api/vendas", saleBody(over(GHOST))), {}),
        400
      );
    }
  });

  it("PATCH /api/vendas/[id] na venda de B responde 404 como id inexistente", async () => {
    const patch = (id: string) =>
      patchSale(json("http://test/api/vendas/x", { ...saleBody(), status: undefined, clientRequestId: undefined }, "PATCH"), params(id));
    await expectSameRefusal(() => patch(B.saleId), () => patch(GHOST), 404);
  });

  it("POST /api/agenda com cliente, servico ou categoria de B responde como id inexistente", async () => {
    const body = (over: Record<string, unknown>) => ({
      clientId: A.clientId,
      scheduledOn: "2099-03-05",
      services: [{ productId: A.serviceId, quantity: 1, unitPrice: 60 }],
      categoryId: A.revenueCategoryId,
      paymentTiming: "AVISTA",
      paymentMethod: "PIX",
      installments: [],
      ...over,
    });
    const attempts: Array<[(id: string) => Record<string, unknown>, string]> = [
      [(id) => ({ clientId: id }), B.clientId],
      [(id) => ({ services: [{ productId: id, quantity: 1, unitPrice: 60 }] }), B.serviceId],
      [(id) => ({ categoryId: id }), B.revenueCategoryId],
    ];
    for (const [over, bId] of attempts) {
      await expectSameRefusal(
        () => postAgenda(json("http://test/api/agenda", body(over(bId))), {}),
        () => postAgenda(json("http://test/api/agenda", body(over(GHOST))), {}),
        400
      );
    }
  });

  it("POST /api/agenda/[id]/status no atendimento de B responde como id inexistente", async () => {
    const post = (id: string) => postAgendaStatus(json(`http://test/api/agenda/${id}/status`, { status: "CANCELADO" }), params(id));
    await expectSameRefusal(() => post(B.dayAppointmentId), () => post(GHOST), 400);
  });

  it("POST /api/financeiro/transactions com categoria de B responde como id inexistente", async () => {
    const body = (categoryId: string) => ({ type: "EXPENSE", occurredAt: "2026-12-01", description: "Ataque", categoryId, amount: 9 });
    await expectSameRefusal(
      () => postTransaction(json("http://test/api/financeiro/transactions", body(B.expenseCategoryId)), {}),
      () => postTransaction(json("http://test/api/financeiro/transactions", body(GHOST)), {}),
      400
    );
  });
});

function json(url: string, body: unknown, method = "POST") {
  return new Request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
function params(id: string) {
  return { params: Promise.resolve({ id }) };
}
