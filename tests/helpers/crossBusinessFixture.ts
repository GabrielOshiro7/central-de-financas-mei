import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

const { Decimal } = Prisma;

// "Mundo" de uma empresa para os testes de isolamento entre empresas (seguranca fase 3): usuario,
// empresa com onboarding concluido e UM registro de cada tipo que outra tabela pode referenciar por
// id. Cada empresa tem ids proprios; os testes de ataque usam os ids de uma para escrever na outra.
export type World = {
  userId: string;
  businessId: string;
  clientId: string;
  // Produto de catalogo (PRODUTO) e servico (SERVICO, 30 min) - ambos da empresa.
  productId: string;
  serviceId: string;
  // Categorias PROPRIAS da empresa (as globais do sistema vem de globalCategories()).
  revenueCategoryId: string;
  expenseCategoryId: string;
  entryId: string;
  recurringEntryId: string;
  recurringBillId: string;
  // Conta a pagar PENDENTE (categoria de despesa propria).
  billId: string;
  // Venda CONFIRMED (1 item, 1 parcela PENDENTE) e venda DRAFT.
  saleId: string;
  draftSaleId: string;
  // Atendimento DAY AGENDADO com valor (daqui a muito tempo, o automatico nao o pega) e TIMED AGENDADO.
  dayAppointmentId: string;
  timedAppointmentId: string;
};

export async function createWorld(label: string): Promise<World> {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const user = await prisma.user.create({
    data: { name: `Isolamento ${label}`, email: `iso-${label}-${unique}@example.com`, passwordHash: "x" },
  });
  const business = await prisma.business.create({
    data: { userId: user.id, onboardingCompleted: true, name: `Empresa ${label}`, currency: "BRL", timezone: "Asia/Tokyo" },
  });
  const businessId = business.id;

  const client = await prisma.client.create({ data: { businessId, name: `Cliente ${label}` } });
  const [product, service] = await Promise.all([
    prisma.product.create({ data: { businessId, name: `Produto ${label}`, defaultPrice: new Decimal(100) } }),
    prisma.product.create({
      data: { businessId, name: `Servico ${label}`, type: "SERVICO", durationMinutes: 30, defaultPrice: new Decimal(60) },
    }),
  ]);
  const [revenueCategory, expenseCategory] = await Promise.all([
    prisma.category.create({
      data: { businessId, type: "REVENUE", name: `Receita ${label}`, normalizedName: `receita ${label.toLowerCase()} ${unique}` },
    }),
    prisma.category.create({
      data: { businessId, type: "EXPENSE", name: `Despesa ${label}`, normalizedName: `despesa ${label.toLowerCase()} ${unique}` },
    }),
  ]);

  const entry = await prisma.financialEntry.create({
    data: {
      businessId,
      userId: user.id,
      type: "EXPENSE",
      categoryId: expenseCategory.id,
      amount: new Decimal(10),
      occurredOn: new Date("2026-11-01T00:00:00Z"),
      description: `Lancamento ${label}`,
    },
  });
  const recurringEntry = await prisma.recurringEntry.create({
    data: {
      businessId,
      type: "EXPENSE",
      categoryId: expenseCategory.id,
      amount: new Decimal(20),
      description: `Recorrente ${label}`,
      frequency: "MONTHLY",
      dayOfMonth: 5,
      startOn: new Date("2026-01-01T00:00:00Z"),
    },
  });
  const recurringBill = await prisma.recurringBill.create({
    data: {
      businessId,
      categoryId: expenseCategory.id,
      amount: new Decimal(30),
      description: `Conta recorrente ${label}`,
      frequency: "MONTHLY",
      dayOfMonth: 7,
      startOn: new Date("2026-01-01T00:00:00Z"),
      isActive: false,
    },
  });
  const bill = await prisma.bill.create({
    data: {
      businessId,
      categoryId: expenseCategory.id,
      description: `Conta ${label}`,
      amount: new Decimal(40),
      dueOn: new Date("2026-12-20T00:00:00Z"),
    },
  });

  const sale = await createSale(businessId, user.id, client.id, revenueCategory.id, product.id, 1, "CONFIRMED", label);
  const draftSale = await createSale(businessId, user.id, client.id, revenueCategory.id, product.id, 2, "DRAFT", label);
  // Os numeros 1 e 2 ja foram usados acima; a proxima venda criada pelo app recebe o 3.
  await prisma.business.update({ where: { id: businessId }, data: { lastSaleNumber: 2 } });

  const dayAppointment = await prisma.appointment.create({
    data: {
      businessId,
      kind: "DAY",
      clientId: client.id,
      scheduledOn: new Date("2099-01-01T00:00:00Z"),
      categoryId: revenueCategory.id,
      paymentTiming: "AVISTA",
      paymentMethod: "PIX",
      autoCompleteEligible: true,
      services: {
        create: [{ productId: service.id, nameSnapshot: service.name, position: 0, unitPrice: new Decimal(60), quantity: 1 }],
      },
    },
  });
  const timedAppointment = await prisma.appointment.create({
    data: {
      businessId,
      clientId: client.id,
      startAt: new Date("2099-02-01T10:00:00Z"),
      endAt: new Date("2099-02-01T10:30:00Z"),
      services: { create: [{ productId: service.id, nameSnapshot: service.name, durationMinutesSnapshot: 30, position: 0 }] },
    },
  });

  return {
    userId: user.id,
    businessId,
    clientId: client.id,
    productId: product.id,
    serviceId: service.id,
    revenueCategoryId: revenueCategory.id,
    expenseCategoryId: expenseCategory.id,
    entryId: entry.id,
    recurringEntryId: recurringEntry.id,
    recurringBillId: recurringBill.id,
    billId: bill.id,
    saleId: sale.id,
    draftSaleId: draftSale.id,
    dayAppointmentId: dayAppointment.id,
    timedAppointmentId: timedAppointment.id,
  };
}

async function createSale(
  businessId: string,
  userId: string,
  clientId: string,
  categoryId: string,
  productId: string,
  saleNumber: number,
  status: "CONFIRMED" | "DRAFT",
  label: string
) {
  const sale = await prisma.sale.create({
    data: {
      businessId,
      userId,
      clientId,
      categoryId,
      saleNumber,
      saleOn: new Date("2026-12-01T00:00:00Z"),
      status,
      subtotal: new Decimal(100),
      total: new Decimal(100),
      clientRequestId: `iso-${label}-${saleNumber}-${randomUUID()}`,
      items: { create: [{ productId, description: "Item", quantity: new Decimal(1), unitPrice: new Decimal(100), lineTotal: new Decimal(100) }] },
    },
  });
  if (status === "CONFIRMED") {
    await prisma.bill.create({
      data: {
        businessId,
        categoryId,
        saleId: sale.id,
        description: `Venda #${saleNumber}`,
        amount: new Decimal(100),
        dueOn: new Date("2026-12-15T00:00:00Z"),
      },
    });
  }
  return sale;
}

// Categorias globais do sistema (business_id NULL), criadas pelo seed.
export async function globalCategories() {
  const [revenue, expense] = await Promise.all([
    prisma.category.findFirstOrThrow({ where: { businessId: null, type: "REVENUE", active: true } }),
    prisma.category.findFirstOrThrow({ where: { businessId: null, type: "EXPENSE", active: true } }),
  ]);
  return { revenueId: revenue.id, expenseId: expense.id };
}

// Apaga tudo de uma ou mais empresas, na ordem que respeita os RESTRICT (agendamento -> venda/cliente).
export async function destroyWorlds(worlds: World[]) {
  const businessIds = worlds.map((w) => w.businessId);
  const userIds = worlds.map((w) => w.userId);
  const where = { businessId: { in: businessIds } };
  await prisma.appointment.deleteMany({ where });
  await prisma.financialEntry.deleteMany({ where });
  await prisma.bill.deleteMany({ where });
  await prisma.sale.deleteMany({ where });
  await prisma.recurringEntry.deleteMany({ where });
  await prisma.recurringBill.deleteMany({ where });
  await prisma.product.deleteMany({ where });
  await prisma.client.deleteMany({ where });
  await prisma.category.deleteMany({ where });
  await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}

// Contagens por empresa para provar que um ataque recusado nao gravou nada.
export async function countsOf(businessId: string) {
  const where = { businessId };
  const [entries, recurringEntries, bills, recurringBills, sales, saleItems, appointments, appointmentServices, products, clients, categories, business] =
    await Promise.all([
      prisma.financialEntry.count({ where }),
      prisma.recurringEntry.count({ where }),
      prisma.bill.count({ where }),
      prisma.recurringBill.count({ where }),
      prisma.sale.count({ where }),
      prisma.saleItem.count({ where: { sale: where } }),
      prisma.appointment.count({ where }),
      prisma.appointmentService.count({ where: { appointment: where } }),
      prisma.product.count({ where }),
      prisma.client.count({ where }),
      prisma.category.count({ where }),
      prisma.business.findUniqueOrThrow({ where: { id: businessId }, select: { lastSaleNumber: true } }),
    ]);
  return {
    entries,
    recurringEntries,
    bills,
    recurringBills,
    sales,
    saleItems,
    appointments,
    appointmentServices,
    products,
    clients,
    categories,
    lastSaleNumber: business.lastSaleNumber,
  };
}
