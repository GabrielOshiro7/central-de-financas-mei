import { Prisma, type Business } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { PageContext } from "@/lib/pageData/types";
import { dateKeyToDbDate, type DateKey } from "@/lib/time/zoned";

export { expectSerializable } from "./serializable";

// Apoio dos testes dos loaders de pagina (src/lib/**/pageData.ts): empresas de
// teste com onboarding concluido, semeadas direto via Prisma, e a checagem
// generica de que um DTO e serializavel.
const { Decimal } = Prisma;

// "Agora" fixo dos loaders: 12:00 em Sao Paulo de 10/06/2026 (hoje = 2026-06-10).
export const TZ = "America/Sao_Paulo";
export const NOW = new Date("2026-06-10T15:00:00.000Z");
export const TODAY: DateKey = "2026-06-10";

export type Company = { userId: string; business: Business; ctx: PageContext };

const createdUserIds: string[] = [];

export async function createCompany(label: string, overrides: Partial<Prisma.BusinessUncheckedCreateInput> = {}): Promise<Company> {
  const user = await prisma.user.create({
    data: { name: `Teste PageData ${label}`, email: `pd-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, passwordHash: "x" },
  });
  createdUserIds.push(user.id);
  const business = await prisma.business.create({
    data: { userId: user.id, name: `Empresa PageData ${label}`, currency: "BRL", timezone: TZ, country: "BR", onboardingCompleted: true, ...overrides },
  });
  return { userId: user.id, business, ctx: { user: { id: user.id }, business, now: NOW } };
}

export async function cleanupCompanies(): Promise<void> {
  const businesses = await prisma.business.findMany({ where: { userId: { in: createdUserIds } }, select: { id: true } });
  const ids = businesses.map((b) => b.id);
  await prisma.appointment.updateMany({ where: { businessId: { in: ids } }, data: { saleId: null } });
  await prisma.financialEntry.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.bill.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.recurringBill.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.recurringEntry.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.sale.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.appointment.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.insight.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.product.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.client.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.business.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
}

// Categorias padrao do sistema (business_id nulo), por nome.
export async function defaultCategory(type: "REVENUE" | "EXPENSE", name?: string) {
  return prisma.category.findFirstOrThrow({ where: { businessId: null, type, ...(name ? { name } : {}) }, orderBy: { name: "asc" } });
}

export async function addEntry(
  company: Company,
  spec: {
    type: "REVENUE" | "EXPENSE";
    amount: number | string;
    day: DateKey;
    categoryId: string;
    description?: string;
    source?: "MANUAL" | "IMPORT";
  }
) {
  return prisma.financialEntry.create({
    data: {
      businessId: company.business.id,
      userId: company.userId,
      type: spec.type,
      categoryId: spec.categoryId,
      description: spec.description ?? `${spec.type} ${spec.day}`,
      amount: new Decimal(spec.amount),
      occurredOn: dateKeyToDbDate(spec.day),
      source: spec.source ?? "MANUAL",
    },
  });
}

export async function addBill(
  company: Company,
  spec: {
    categoryId: string;
    amount: number | string;
    dueOn: DateKey;
    status?: "PENDING" | "PAID" | "CANCELLED";
    description?: string;
    saleId?: string;
    counterpartyName?: string;
  }
) {
  const status = spec.status ?? "PENDING";
  return prisma.bill.create({
    data: {
      businessId: company.business.id,
      categoryId: spec.categoryId,
      description: spec.description ?? `Conta ${spec.dueOn}`,
      amount: new Decimal(spec.amount),
      dueOn: dateKeyToDbDate(spec.dueOn),
      status,
      saleId: spec.saleId,
      counterpartyName: spec.counterpartyName,
      ...(status === "PAID" ? { paidOn: dateKeyToDbDate(spec.dueOn), paidAt: NOW } : {}),
    },
  });
}

export async function addSale(
  company: Company,
  spec: {
    clientId: string;
    categoryId: string;
    total: number;
    saleOn: DateKey;
    status?: "DRAFT" | "CONFIRMED" | "CANCELLED" | "COMPLETED";
    bills?: { amount: number; dueOn: DateKey; status: "PENDING" | "PAID" | "CANCELLED" }[];
    description?: string;
  }
) {
  // Numeracao sequencial por empresa, pelo mesmo contador que o app usa (a conclusao automatica da Agenda tambem aloca daqui).
  const { lastSaleNumber: saleNumber } = await prisma.business.update({
    where: { id: company.business.id },
    data: { lastSaleNumber: { increment: 1 } },
    select: { lastSaleNumber: true },
  });
  const sale = await prisma.sale.create({
    data: {
      businessId: company.business.id,
      clientId: spec.clientId,
      categoryId: spec.categoryId,
      userId: company.userId,
      saleNumber,
      saleOn: dateKeyToDbDate(spec.saleOn),
      status: spec.status ?? "CONFIRMED",
      subtotal: new Decimal(spec.total),
      total: new Decimal(spec.total),
      paymentMethod: "PIX",
      clientRequestId: `pd-${company.business.id}-${saleNumber}`,
      notes: spec.description,
      items: {
        create: [{ description: spec.description ?? "Item", quantity: new Decimal(1), unitPrice: new Decimal(spec.total), lineTotal: new Decimal(spec.total) }],
      },
    },
  });
  for (const [index, bill] of (spec.bills ?? []).entries()) {
    await addBill(company, {
      categoryId: spec.categoryId,
      amount: bill.amount,
      dueOn: bill.dueOn,
      status: bill.status,
      saleId: sale.id,
      description: `Venda #${saleNumber} (${index + 1})`,
    });
  }
  return sale;
}
