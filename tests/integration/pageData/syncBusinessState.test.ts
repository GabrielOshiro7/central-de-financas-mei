import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { addDays, dateKeyToDbDate } from "@/lib/time/zoned";
import { NOW, TODAY, TZ, cleanupCompanies, createCompany, defaultCategory, type Company } from "../../helpers/pageData";

const { Decimal } = Prisma;

// syncBusinessState: lancamentos recorrentes, contas recorrentes e conclusao automatica de atendimentos, na ordem
// fixa, com o relogio da empresa, e com a opcao de sincronizar so uma parte (cada pagina so o que ja sincronizava).
let revenueCategoryId: string;
let expenseCategoryId: string;

beforeAll(async () => {
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  expenseCategoryId = (await defaultCategory("EXPENSE")).id;
});

afterAll(cleanupCompanies);

// Empresa com um molde de cada tipo e um atendimento de ontem (DAY, elegivel a conclusao automatica).
async function seed(label: string): Promise<Company & { appointmentId: string }> {
  const company = await createCompany(label);
  const businessId = company.business.id;

  await prisma.recurringEntry.create({
    data: {
      businessId,
      type: "REVENUE",
      categoryId: revenueCategoryId,
      amount: new Decimal(100),
      description: "Mensalidade",
      frequency: "MONTHLY",
      dayOfMonth: 5,
      startOn: dateKeyToDbDate("2026-04-05"),
    },
  });
  await prisma.recurringBill.create({
    data: {
      businessId,
      categoryId: expenseCategoryId,
      amount: new Decimal(50),
      description: "Aluguel",
      frequency: "MONTHLY",
      dayOfMonth: 15,
      startOn: dateKeyToDbDate("2026-05-15"),
    },
  });

  const client = await prisma.client.create({ data: { businessId, name: `Cliente ${label}` } });
  const product = await prisma.product.create({ data: { businessId, name: "Corte", type: "SERVICO", defaultPrice: new Decimal(70) } });
  const appointment = await prisma.appointment.create({
    data: {
      businessId,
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
  return { ...company, appointmentId: appointment.id };
}

const counts = async (businessId: string) => ({
  entries: await prisma.financialEntry.count({ where: { businessId, source: "RECURRING" } }),
  bills: await prisma.bill.count({ where: { businessId, recurringBillId: { not: null } } }),
});
const statusOf = async (id: string) => (await prisma.appointment.findUniqueOrThrow({ where: { id } })).status;

describe("syncBusinessState", () => {
  it("por padrao sincroniza tudo e devolve o relogio da empresa", async () => {
    const company = await seed("tudo");
    const result = await syncBusinessState(company.ctx);

    expect(result.clock).toEqual({ timeZone: TZ, now: NOW });
    // Mensal no dia 5 desde abril: 05/04, 05/05 e 05/06 (ate hoje, 10/06).
    expect(result.entriesCreated).toBe(3);
    // Contas: de 15/05 ate o horizonte de 90 dias (08/09): 15/05, 15/06, 15/07 e 15/08.
    expect(result.billsCreated).toBe(4);
    expect(result.appointments).toEqual({ completed: 1, failed: 0, stoppedByTimeLimit: false });

    expect(await counts(company.business.id)).toEqual({ entries: 3, bills: 4 });
    expect(await statusOf(company.appointmentId)).toBe("CONCLUIDO");
  });

  it("e idempotente: a segunda chamada nao cria nem conclui nada de novo", async () => {
    const company = await seed("idempotente");
    await syncBusinessState(company.ctx);
    const second = await syncBusinessState(company.ctx);

    // skipDuplicates: o createMany reenvia as mesmas linhas e nada novo entra.
    expect(second.entriesCreated).toBe(0);
    expect(second.billsCreated).toBe(0);
    expect(second.appointments?.completed).toBe(0);
    expect(await counts(company.business.id)).toEqual({ entries: 3, bills: 4 });
  });

  it("so appointments (vendas, agenda, perfil do cliente): nao materializa nenhuma recorrencia", async () => {
    const company = await seed("so-agenda");
    const result = await syncBusinessState(company.ctx, { entries: false, bills: false });

    expect(result.entriesCreated).toBe(0);
    expect(result.billsCreated).toBe(0);
    expect(result.appointments?.completed).toBe(1);
    expect(await counts(company.business.id)).toEqual({ entries: 0, bills: 0 });
    expect(await statusOf(company.appointmentId)).toBe("CONCLUIDO");
  });

  it("entries + appointments (Receitas/Despesas): nao materializa contas", async () => {
    const company = await seed("entries");
    const result = await syncBusinessState(company.ctx, { bills: false });

    expect(result.entriesCreated).toBe(3);
    expect(result.billsCreated).toBe(0);
    expect(await counts(company.business.id)).toEqual({ entries: 3, bills: 0 });
    expect(await statusOf(company.appointmentId)).toBe("CONCLUIDO");
  });

  it("bills + appointments (Contas): nao materializa lancamentos", async () => {
    const company = await seed("bills");
    const result = await syncBusinessState(company.ctx, { entries: false });

    expect(result.entriesCreated).toBe(0);
    expect(result.billsCreated).toBe(4);
    expect(await counts(company.business.id)).toEqual({ entries: 0, bills: 4 });
  });

  it("appointments: false deixa o atendimento vencido como esta e devolve null", async () => {
    const company = await seed("sem-agenda");
    const result = await syncBusinessState(company.ctx, { appointments: false });

    expect(result.appointments).toBeNull();
    expect(result.entriesCreated).toBe(3);
    expect(await statusOf(company.appointmentId)).toBe("AGENDADO");
  });

  it("usa o dia da empresa: um molde que comeca amanha (no fuso dela) ainda nao gera ocorrencia", async () => {
    const company = await createCompany("amanha");
    await prisma.recurringEntry.create({
      data: {
        businessId: company.business.id,
        type: "EXPENSE",
        categoryId: expenseCategoryId,
        amount: new Decimal(10),
        description: "Comeca amanha",
        frequency: "WEEKLY",
        dayOfWeek: 0,
        startOn: dateKeyToDbDate(addDays(TODAY, 1)),
      },
    });
    const result = await syncBusinessState(company.ctx);
    expect(result.entriesCreated).toBe(0);
  });

  it("so mexe na propria empresa", async () => {
    const mine = await seed("minha");
    const other = await seed("outra");
    await syncBusinessState(mine.ctx);

    expect(await counts(other.business.id)).toEqual({ entries: 0, bills: 0 });
    expect(await statusOf(other.appointmentId)).toBe("AGENDADO");
  });
});
