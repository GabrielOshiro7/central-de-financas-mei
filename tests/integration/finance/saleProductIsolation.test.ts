import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { createClient } from "@/lib/clients/mutations";
import { createProduct } from "@/lib/products/mutations";
import { createSale, updateSale, type CreateSaleInput } from "@/lib/sales/mutations";

// Seguranca, fase 2: o productId de um item de venda vem do cliente e nao
// pode apontar para o produto de OUTRA empresa.
describe("venda: productId tem que ser da propria empresa", () => {
  const userIds: string[] = [];
  const businessIds: string[] = [];
  let userA: string;
  let businessA: string;
  let clientA: string;
  let categoryId: string;
  let productOfA: string;
  let productOfB: string;

  async function newBusiness(label: string) {
    const user = await prisma.user.create({
      data: { name: `Iso ${label}`, email: `iso-prod-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, passwordHash: await hashPassword("SenhaValida123") },
    });
    const business = await prisma.business.create({ data: { userId: user.id, name: `Empresa ${label}`, currency: "BRL" } });
    userIds.push(user.id);
    businessIds.push(business.id);
    return { userId: user.id, businessId: business.id };
  }

  beforeAll(async () => {
    categoryId = (await prisma.category.findFirstOrThrow({ where: { businessId: null, type: "REVENUE" } })).id;
    const a = await newBusiness("A");
    const b = await newBusiness("B");
    userA = a.userId;
    businessA = a.businessId;

    const client = await createClient(businessA, { name: "Cliente A", clientType: "PESSOA_FISICA" });
    if (!client.ok) throw new Error("setup do cliente falhou");
    clientA = client.value.id;

    const pa = await createProduct(businessA, { name: "Produto A" });
    const pb = await createProduct(b.businessId, { name: "Produto B (segredo)" });
    if (!pa.ok || !pb.ok) throw new Error("setup dos produtos falhou");
    productOfA = pa.value.id;
    productOfB = pb.value.id;
  });

  afterAll(async () => {
    await prisma.financialEntry.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.bill.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.sale.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.client.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.product.deleteMany({ where: { businessId: { in: businessIds } } });
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  function input(productId: string | null): CreateSaleInput {
    return {
      clientRequestId: randomUUID(),
      status: "CONFIRMED",
      clientId: clientA,
      categoryId,
      saleOn: "2026-06-10",
      items: [{ description: "Item", quantity: 1, unitPrice: 100, productId }],
      discount: null,
      paymentMethod: "PIX",
      installments: [{ dueOn: "2026-06-10", amount: 100, paidNow: true }],
      notes: null,
    };
  }

  it("createSale recusa o produto de outra empresa e nao grava nada", async () => {
    const result = await createSale(businessA, userA, input(productOfB));
    expect(result).toEqual({ ok: false, error: "Produto não encontrado." });
    expect(await prisma.sale.count({ where: { businessId: businessA } })).toBe(0);
  });

  it("createSale aceita o proprio produto e item sem produto", async () => {
    expect((await createSale(businessA, userA, input(productOfA))).ok).toBe(true);
    expect((await createSale(businessA, userA, input(null))).ok).toBe(true);
  });

  it("updateSale recusa trocar um item para o produto de outra empresa", async () => {
    const created = await createSale(businessA, userA, { ...input(null), status: "DRAFT", installments: undefined });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const result = await updateSale(businessA, created.value.id, {
      clientId: clientA,
      categoryId,
      saleOn: "2026-06-10",
      items: [{ description: "Item", quantity: 1, unitPrice: 100, productId: productOfB }],
      discount: null,
    });
    expect(result).toEqual({ ok: false, error: "Produto não encontrado." });

    const items = await prisma.saleItem.findMany({ where: { saleId: created.value.id } });
    expect(items.every((i) => i.productId !== productOfB)).toBe(true);
  });
});
