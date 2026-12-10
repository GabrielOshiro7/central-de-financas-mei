import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getClientProfilePageData, type ClientProfilePageData } from "@/lib/clients/pageData";
import { addDays, dateKeyToDbDate, startOfDayInstant } from "@/lib/time/zoned";
import { createTimedAppointment } from "../../helpers/timedAppointment";
import { addSale, cleanupCompanies, createCompany, defaultCategory, expectSerializable, TODAY, TZ, type Company } from "../../helpers/pageData";

const { Decimal } = Prisma;

let revenueCategoryId: string;
let a: Company;
let b: Company;
let clientId: string;
let otherClientId: string;
let foreignClientId: string;
let productId: string;
const ids: Record<string, string> = {};

async function ok(company: Company, id: string) {
  const data = await getClientProfilePageData(company.ctx, { id });
  if (data.kind !== "ok") throw new Error(`esperava ok, veio ${data.kind}`);
  return data;
}

// Hoje = 2026-06-10.
beforeAll(async () => {
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  a = await createCompany("cli-a");
  b = await createCompany("cli-b");

  clientId = (
    await prisma.client.create({
      data: {
        businessId: a.business.id,
        name: "Maria Souza",
        tradeName: "Maria Cabelos",
        clientType: "PESSOA_JURIDICA",
        document: "12.345.678/0001-90",
        phone: "1133334444",
        whatsapp: "+5511999998888",
        email: "maria@example.com",
        addressLine: "Rua A, 10",
        city: "São Paulo",
        state: "SP",
        country: "Brasil",
        notes: "Prefere manhã",
        active: false,
      },
    })
  ).id;
  otherClientId = (await prisma.client.create({ data: { businessId: a.business.id, name: "Outro Cliente" } })).id;
  foreignClientId = (await prisma.client.create({ data: { businessId: b.business.id, name: "Cliente da B", document: "999.999.999-99" } })).id;
  productId = (await prisma.product.create({ data: { businessId: a.business.id, name: "Corte", type: "SERVICO", durationMinutes: 30, defaultPrice: new Decimal(70) } })).id;

  // Vendas da Maria: paga (100), atrasada (200), a vencer em 2 parcelas (300), cancelada (50, fora dos totais comerciais).
  ids.paga = (await addSale(a, { clientId, categoryId: revenueCategoryId, total: 100, saleOn: "2026-06-02", bills: [{ amount: 100, dueOn: "2026-06-02", status: "PAID" }] })).id;
  ids.atrasada = (await addSale(a, { clientId, categoryId: revenueCategoryId, total: 200, saleOn: "2026-06-05", bills: [{ amount: 200, dueOn: "2026-06-01", status: "PENDING" }] })).id;
  ids.avencer = (
    await addSale(a, {
      clientId,
      categoryId: revenueCategoryId,
      total: 300,
      saleOn: "2026-06-08",
      bills: [
        { amount: 150, dueOn: "2026-06-30", status: "PENDING" },
        { amount: 150, dueOn: "2026-07-30", status: "PENDING" },
      ],
    })
  ).id;
  ids.cancelada = (await addSale(a, { clientId, categoryId: revenueCategoryId, total: 50, saleOn: "2026-06-09", status: "CANCELLED" })).id;
  await addSale(a, { clientId: otherClientId, categoryId: revenueCategoryId, total: 4000, saleOn: "2026-06-09", bills: [{ amount: 4000, dueOn: "2026-06-01", status: "PENDING" }] });
  await addSale(b, { clientId: foreignClientId, categoryId: revenueCategoryId, total: 9999, saleOn: "2026-06-09" });

  // Agendamentos da Maria: um DAY de hoje (com valor) e um TIMED; ontem outro DAY que a carga conclui sozinha.
  ids.apHoje = (
    await prisma.appointment.create({
      data: {
        businessId: a.business.id,
        clientId,
        kind: "DAY",
        title: "Escova",
        autoCompleteEligible: true,
        scheduledOn: dateKeyToDbDate(TODAY),
        categoryId: revenueCategoryId,
        paymentTiming: "AVISTA",
        paymentMethod: "PIX",
        services: { create: [{ productId, nameSnapshot: "Corte", unitPrice: new Decimal(70), quantity: 1, position: 0 }] },
      },
    })
  ).id;
  ids.apOntem = (
    await prisma.appointment.create({
      data: {
        businessId: a.business.id,
        clientId,
        kind: "DAY",
        autoCompleteEligible: true,
        scheduledOn: dateKeyToDbDate(addDays(TODAY, -1)),
        categoryId: revenueCategoryId,
        paymentTiming: "AVISTA",
        paymentMethod: "PIX",
        services: { create: [{ productId, nameSnapshot: "Corte", unitPrice: new Decimal(70), quantity: 1, position: 0 }] },
      },
    })
  ).id;
  const timed = await createTimedAppointment(a.business.id, { clientId, startAt: new Date(startOfDayInstant(TODAY, TZ).getTime() + 17 * 3_600_000), services: [{ productId }] });
  if (!timed.ok) throw new Error(timed.error);
  ids.apTimed = timed.value.id;
});

afterAll(cleanupCompanies);

describe("getClientProfilePageData", () => {
  it("dados cadastrais do cliente", async () => {
    const data = await ok(a, clientId);

    expect(data.currency).toBe("BRL");
    expect(data.timeZone).toBe(TZ);
    expect(data.client).toEqual({
      id: clientId,
      name: "Maria Souza",
      tradeName: "Maria Cabelos",
      clientType: "PESSOA_JURIDICA",
      document: "12.345.678/0001-90",
      phone: "1133334444",
      whatsapp: "+5511999998888",
      email: "maria@example.com",
      addressLine: "Rua A, 10",
      city: "São Paulo",
      state: "SP",
      country: "Brasil",
      notes: "Prefere manhã",
      active: false,
    });
  });

  it("o documento sai da camada de clientes (getClientById), nao direto do Prisma", async () => {
    // O DTO precisa refletir o que getClientById devolve: se essa funcao passar a decifrar o documento, o DTO
    // ja o traz decifrado. Hoje (sem cifra no caminho) os dois coincidem.
    const { getClientById } = await import("@/lib/clients/queries");
    const viaQuery = await getClientById(a.business.id, clientId);
    expect((await ok(a, clientId)).client.document).toBe(viaQuery?.document);
  });

  it("resumo comercial e financeiro", async () => {
    const data = await ok(a, clientId);

    // Comercial: so CONFIRMED/COMPLETED, a cancelada fica fora. 100 + 200 + 300 das vendas semeadas + 70 do atendimento
    // de ontem, que a conclusao automatica (antes da leitura) transformou em venda; ultima compra = 09/06.
    expect(data.commercial).toEqual({
      totalPurchased: "670",
      salesCount: 4,
      averageTicket: "167.5",
      lastPurchaseOn: "2026-06-09",
      lastPurchaseDisplay: "09/06/2026",
    });
    // Financeiro: em aberto = a vencer (150 + 150), vencido = 200, recebido = 100 + 70 (a vista, ja recebido).
    expect(data.financial).toEqual({ totalOpenAmount: "300", totalOverdueAmount: "200", totalReceivedAmount: "170" });
  });

  it("historico de vendas: mais recente primeiro, com parcelas e status de exibicao", async () => {
    const data = await ok(a, clientId);

    // A venda do atendimento de ontem (concluido na carga) e a mais nova do dia 09/06, junto com a cancelada.
    const doAtendimento = (await prisma.appointment.findUniqueOrThrow({ where: { id: ids.apOntem } })).saleId!;
    expect(data.history.map((s) => s.saleId)).toEqual([doAtendimento, ids.cancelada, ids.avencer, ids.atrasada, ids.paga]);
    const avencer = data.history.find((s) => s.saleId === ids.avencer)!;
    expect(avencer).toMatchObject({ saleOn: "2026-06-08", saleDateDisplay: "08/06/2026", status: "CONFIRMED", total: "300" });
    expect(avencer.bills).toEqual([
      { id: expect.any(String), dueOn: "2026-06-30", dueDateDisplay: "30/06/2026", amount: "150", displayStatus: "PENDING" },
      { id: expect.any(String), dueOn: "2026-07-30", dueDateDisplay: "30/07/2026", amount: "150", displayStatus: "PENDING" },
    ]);
    expect(data.history.find((s) => s.saleId === ids.atrasada)?.bills[0].displayStatus).toBe("OVERDUE");
    expect(data.history.find((s) => s.saleId === ids.paga)?.bills[0].displayStatus).toBe("PAID");
    expect(data.history.find((s) => s.saleId === ids.cancelada)).toMatchObject({ status: "CANCELLED", bills: [] });
  });

  it("historico de agendamentos: rotulo de quando, status e venda (a conclusao automatica roda antes)", async () => {
    const data = await ok(a, clientId);
    const byId = new Map(data.appointmentHistory.map((item) => [item.id, item]));

    expect(byId.get(ids.apHoje)).toEqual({
      id: ids.apHoje,
      kind: "DAY",
      dayKey: TODAY,
      startAt: null,
      whenLabel: "10/06/2026",
      status: "AGENDADO",
      title: "Escova",
      noValue: false,
      serviceNames: ["Corte"],
      sale: null,
    });
    // Ontem foi concluido na carga e a venda aparece no historico.
    expect(byId.get(ids.apOntem)).toMatchObject({ status: "CONCLUIDO", whenLabel: "09/06/2026", sale: { status: "CONFIRMED", saleNumber: expect.any(Number), id: expect.any(String) } });
    // O TIMED mostra a data e o horario no fuso da empresa (17:00 em Sao Paulo).
    expect(byId.get(ids.apTimed)).toMatchObject({
      kind: "TIMED",
      whenLabel: "10/06/2026 às 17:00",
      startAt: new Date(startOfDayInstant(TODAY, TZ).getTime() + 17 * 3_600_000).toISOString(),
    });
    // Ordem de getClientAppointmentHistory: dia mais recente primeiro; no mesmo dia, TIMED pelo horario e DAY por
    // createdAt, os dois do mais novo para o mais velho (aqui o createdAt real do DAY e posterior ao horario do TIMED).
    expect(data.appointmentHistory.map((item) => item.id)).toEqual([ids.apHoje, ids.apTimed, ids.apOntem]);
  });

  it("cliente sem historico: resumos zerados e listas vazias", async () => {
    const fresh = await prisma.client.create({ data: { businessId: a.business.id, name: "Sem histórico" } });
    const data = await ok(a, fresh.id);

    expect(data.commercial).toEqual({ totalPurchased: "0", salesCount: 0, averageTicket: null, lastPurchaseOn: null, lastPurchaseDisplay: null });
    expect(data.financial).toEqual({ totalOpenAmount: "0", totalOverdueAmount: "0", totalReceivedAmount: "0" });
    expect(data.history).toEqual([]);
    expect(data.appointmentHistory).toEqual([]);
    expect(data.client).toMatchObject({ document: null, phone: null, tradeName: null, active: true });
  });

  it("outro cliente da mesma empresa nao mistura vendas", async () => {
    const data = await ok(a, otherClientId);
    expect(data.commercial.totalPurchased).toBe("4000");
    expect(data.history).toHaveLength(1);
    expect(data.financial.totalOverdueAmount).toBe("4000");
  });

  it("cliente de outra empresa (ou id inexistente) e not_found, nunca os dados dela", async () => {
    expect(await getClientProfilePageData(a.ctx, { id: foreignClientId })).toEqual({ kind: "not_found" });
    expect(await getClientProfilePageData(a.ctx, { id: "00000000-0000-0000-0000-000000000000" })).toEqual({ kind: "not_found" });
    expect(await getClientProfilePageData(a.ctx, { id: "nao-e-um-id" })).toEqual({ kind: "not_found" });

    // Do lado de la, o dono ve os proprios dados e so eles.
    const own = await ok(b, foreignClientId);
    expect(own.client.document).toBe("999.999.999-99");
    expect(own.commercial.totalPurchased).toBe("9999");
    expect(JSON.stringify(await ok(a, clientId))).not.toMatch(/"9999"|999\.999\.999-99|Cliente da B/);
  });

  it("not_found nao dispara a conclusao automatica", async () => {
    const lonely = await createCompany("cli-sem-sync");
    const client = await prisma.client.create({ data: { businessId: lonely.business.id, name: "Cliente" } });
    const appointment = await prisma.appointment.create({
      data: {
        businessId: lonely.business.id,
        clientId: client.id,
        kind: "DAY",
        autoCompleteEligible: true,
        scheduledOn: dateKeyToDbDate(addDays(TODAY, -1)),
        categoryId: revenueCategoryId,
        paymentTiming: "AVISTA",
        paymentMethod: "PIX",
        services: { create: [{ productId: null, nameSnapshot: "Avulso", unitPrice: new Decimal(10), quantity: 1, position: 0 }] },
      },
    });

    await getClientProfilePageData(lonely.ctx, { id: "00000000-0000-0000-0000-000000000000" });
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: appointment.id } })).status).toBe("AGENDADO");
    // Com um cliente valido, a carga conclui.
    await getClientProfilePageData(lonely.ctx, { id: client.id });
    expect((await prisma.appointment.findUniqueOrThrow({ where: { id: appointment.id } })).status).toBe("CONCLUIDO");
  });

  it("o DTO e serializavel", async () => {
    const results: ClientProfilePageData[] = [
      await getClientProfilePageData(a.ctx, { id: clientId }),
      await getClientProfilePageData(a.ctx, { id: otherClientId }),
      await getClientProfilePageData(a.ctx, { id: foreignClientId }),
      await getClientProfilePageData(b.ctx, { id: foreignClientId }),
    ];
    for (const dto of results) expectSerializable(dto);
  });
});
