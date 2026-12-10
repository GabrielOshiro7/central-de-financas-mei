import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { prisma } from "@/lib/db";
import { getVendasPageData, type VendasSaleRow } from "@/lib/sales/pageData";
import type { SaleRow } from "@/components/vendas/SaleTable";
import { addDays, dateKeyToDbDate } from "@/lib/time/zoned";
import { addSale, cleanupCompanies, createCompany, defaultCategory, expectSerializable, TODAY, type Company } from "../../helpers/pageData";
import { Prisma } from "@prisma/client";

const { Decimal } = Prisma;

let revenueCategoryId: string;
let a: Company;
let b: Company;
let empty: Company;
const ids: Record<string, string> = {};

type SearchParams = Record<string, string | string[] | undefined>;
async function ok(company: Company, searchParams: SearchParams = {}) {
  const data = await getVendasPageData(company.ctx, { searchParams });
  if (data.kind !== "ok") throw new Error(`esperava ok, veio ${data.kind}`);
  return data;
}

// Hoje = 2026-06-10. Todas as vendas de A sao de 05/06 (dentro de "Este mes").
beforeAll(async () => {
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  a = await createCompany("vendas-a");
  b = await createCompany("vendas-b");
  empty = await createCompany("vendas-vazia");

  const maria = await prisma.client.create({ data: { businessId: a.business.id, name: "Maria Souza" } });
  const joao = await prisma.client.create({ data: { businessId: a.business.id, name: "João Lima" } });
  const base = { categoryId: revenueCategoryId, saleOn: "2026-06-05" } as const;

  ids.paga = (await addSale(a, { ...base, clientId: maria.id, total: 100, description: "paga", bills: [{ amount: 100, dueOn: "2026-06-05", status: "PAID" }] })).id;
  ids.atrasada = (await addSale(a, { ...base, clientId: joao.id, total: 200, description: "atrasada", bills: [{ amount: 200, dueOn: "2026-06-01", status: "PENDING" }] })).id;
  ids.avencer = (await addSale(a, { ...base, clientId: maria.id, total: 300, description: "avencer", bills: [{ amount: 300, dueOn: "2026-06-30", status: "PENDING" }] })).id;
  ids.cancelada = (await addSale(a, { ...base, clientId: joao.id, total: 50, status: "CANCELLED", description: "cancelada" })).id;
  // Fora do periodo padrao (maio).
  ids.maio = (await addSale(a, { categoryId: revenueCategoryId, clientId: maria.id, total: 40, saleOn: "2026-05-10", description: "maio", bills: [{ amount: 40, dueOn: "2026-05-10", status: "PAID" }] })).id;

  const outra = await prisma.client.create({ data: { businessId: b.business.id, name: "Cliente da B" } });
  await addSale(b, { ...base, clientId: outra.id, total: 9999, description: "da-b", bills: [{ amount: 9999, dueOn: "2026-06-01", status: "PENDING" }] });
});

afterAll(cleanupCompanies);

describe("getVendasPageData", () => {
  it("resumo do periodo, contagem por grupo e linhas (mais recente primeiro)", async () => {
    const data = await ok(a);

    expect(data.currency).toBe("BRL");
    expect(data.hasAnyEver).toBe(true);
    expect(data.period).toEqual({ key: "THIS_MONTH", customRange: null });
    expect(data.paymentGroup).toBeNull();
    expect(data.emptyMessage).toBeNull();
    // Cancelada e a de maio ficam fora do faturamento; 600 em 3 vendas.
    expect(data.summary).toEqual({
      salesCount: 3,
      totalRevenue: "600",
      averageTicket: "200",
      totalReceived: "100",
      openAmount: "500", // a vencer 300 + vencido 200
      overdueAmount: "200",
      hasOverdue: true,
    });
    expect(data.paymentCounts).toEqual({ todas: 4, atrasadas: 1, "a-vencer": 1, "parcialmente-pagas": 0, pagas: 1 });

    expect(data.rows.map((r) => r.id)).toEqual([ids.cancelada, ids.avencer, ids.atrasada, ids.paga]);
    const atrasada = data.rows.find((r) => r.id === ids.atrasada)!;
    expect(atrasada).toMatchObject({
      clientName: "João Lima",
      saleDateDisplay: "05/06/2026",
      saleDay: "2026-06-05",
      total: "200",
      paymentMethod: "PIX",
      status: "CONFIRMED",
      paymentStatus: "ATRASADA",
    });
    expect(data.rows.find((r) => r.id === ids.paga)?.paymentStatus).toBe("PAGA");
    expect(data.rows.find((r) => r.id === ids.avencer)?.paymentStatus).toBe("NAO_PAGA");
  });

  it("as linhas tem o formato de SaleRow", () => {
    // So tipos: se o formato divergir, o tsc falha aqui.
    const row = {} as VendasSaleRow;
    const asComponentRow: SaleRow = row;
    expect(asComponentRow).toBeDefined();
  });

  it("filtro de pagamento: so o grupo na lista, contagens seguem completas e a mensagem vazia vem do grupo", async () => {
    const atrasadas = await ok(a, { pagamento: "atrasadas" });
    expect(atrasadas.paymentGroup).toBe("atrasadas");
    expect(atrasadas.rows.map((r) => r.id)).toEqual([ids.atrasada]);
    expect(atrasadas.paymentCounts.todas).toBe(4);
    expect(atrasadas.emptyMessage).toBe("Nenhuma venda atrasada no período.");

    const parciais = await ok(a, { pagamento: "parcialmente-pagas" });
    expect(parciais.rows).toEqual([]);
    expect(parciais.emptyMessage).toBe("Nenhuma venda parcialmente paga no período.");
  });

  it("filtros de status, busca e periodo", async () => {
    const cancelada = await ok(a, { status: "CANCELLED" });
    expect(cancelada.rows.map((r) => r.id)).toEqual([ids.cancelada]);
    expect(cancelada.paymentCounts.todas).toBe(1);
    // O resumo segue o periodo, nao o status da lista: continua com as 3 vendas validas.
    expect(cancelada.summary.salesCount).toBe(3);

    const busca = await ok(a, { q: "Maria" });
    expect(busca.rows.map((r) => r.id)).toEqual([ids.avencer, ids.paga]);

    const statusInvalido = await ok(a, { status: "QUALQUER" });
    expect(statusInvalido.rows).toHaveLength(4);

    const maio = await ok(a, { period: "CUSTOM", start: "2026-05-01", end: "2026-05-31" });
    expect(maio.period).toEqual({ key: "CUSTOM", customRange: { start: "2026-05-01", end: "2026-05-31" } });
    expect(maio.rows.map((r) => r.id)).toEqual([ids.maio]);
    expect(maio.summary).toMatchObject({ salesCount: 1, totalRevenue: "40", totalReceived: "40", openAmount: "0", hasOverdue: false });

    const ano = await ok(a, { period: "THIS_YEAR" });
    expect(ano.rows).toHaveLength(5);
  });

  it("nome antigo do grupo vira redirect mantendo os demais filtros", async () => {
    const data = await getVendasPageData(a.ctx, { searchParams: { pagamento: "em-aberto", period: "THIS_YEAR", multi: ["1", "2"] } });
    expect(data).toEqual({ kind: "redirect", location: "/vendas?pagamento=a-vencer&period=THIS_YEAR&multi=1&multi=2" });
  });

  it("empresa sem vendas: hasAnyEver=false e resumo zerado", async () => {
    const data = await ok(empty);
    expect(data.hasAnyEver).toBe(false);
    expect(data.rows).toEqual([]);
    expect(data.summary).toEqual({
      salesCount: 0,
      totalRevenue: "0",
      averageTicket: null,
      totalReceived: "0",
      openAmount: "0",
      overdueAmount: "0",
      hasOverdue: false,
    });
  });

  it("sincroniza a conclusao automatica: o atendimento de ontem vira venda e aparece na lista", async () => {
    const company = await createCompany("vendas-agenda");
    const client = await prisma.client.create({ data: { businessId: company.business.id, name: "Cliente Agenda" } });
    const product = await prisma.product.create({ data: { businessId: company.business.id, name: "Corte", type: "SERVICO", defaultPrice: new Decimal(70) } });
    await prisma.appointment.create({
      data: {
        businessId: company.business.id,
        clientId: client.id,
        kind: "DAY",
        status: "AGENDADO",
        autoCompleteEligible: true,
        scheduledOn: dateKeyToDbDate(addDays(TODAY, -1)),
        categoryId: revenueCategoryId,
        paymentTiming: "AVISTA",
        paymentMethod: "PIX",
        services: { create: [{ productId: product.id, nameSnapshot: "Corte", unitPrice: new Decimal(70), quantity: 1, position: 0 }] },
      },
    });

    const data = await ok(company);
    expect(data.hasAnyEver).toBe(true);
    expect(data.rows).toHaveLength(1);
    expect(data.rows[0]).toMatchObject({ clientName: "Cliente Agenda", total: "70", saleDay: addDays(TODAY, -1) });
    expect(data.summary.totalRevenue).toBe("70");
  });

  it("nao enxerga a outra empresa", async () => {
    const dataA = await ok(a, { period: "THIS_YEAR" });
    const dataB = await ok(b);
    expect(dataB.rows).toHaveLength(1);
    expect(dataB.summary.totalRevenue).toBe("9999");
    expect(JSON.stringify(dataA)).not.toMatch(/9999|Cliente da B/);
  });

  it("o DTO e serializavel", async () => {
    for (const [company, searchParams] of [
      [a, {}],
      [a, { pagamento: "atrasadas" }],
      [a, { period: "THIS_YEAR" }],
      [a, { pagamento: "em-aberto" }],
      [b, {}],
      [empty, {}],
    ] as const) {
      expectSerializable(await getVendasPageData(company.ctx, { searchParams }));
    }
  });
});
