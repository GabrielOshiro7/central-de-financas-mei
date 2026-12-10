import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import { Prisma, type AppointmentStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getAgendaPageData, type AgendaItem, type AgendaPageData } from "@/lib/agenda/pageData";
import type { AppointmentListItem } from "@/components/agenda/AppointmentList";
import { addDays, dateKeyToDbDate, startOfDayInstant, type DateKey } from "@/lib/time/zoned";
import { createTimedAppointment } from "../../helpers/timedAppointment";
import { cleanupCompanies, createCompany, defaultCategory, expectSerializable, TODAY, TZ, type Company } from "../../helpers/pageData";

const { Decimal } = Prisma;

let revenueCategoryId: string;
let a: Company;
let b: Company;
let empty: Company;
let clientId: string;
let productId: string;
const ids: Record<string, string> = {};

type SearchParams = Record<string, string | string[] | undefined>;
const load = (company: Company, searchParams: SearchParams = {}) => getAgendaPageData(company.ctx, { searchParams });

function content<V extends AgendaPageData["content"]["view"]>(data: AgendaPageData, view: V) {
  if (data.content.view !== view) throw new Error(`esperava a visao ${view}, veio ${data.content.view}`);
  return data.content as Extract<AgendaPageData["content"], { view: V }>;
}

async function dayAppointment(
  company: Company,
  day: DateKey,
  opts: {
    clientId?: string | null;
    title?: string;
    status?: AppointmentStatus;
    unitPrice?: number | null;
    quantity?: number;
    withPayment?: boolean;
    timing?: "AVISTA" | "APRAZO";
    method?: string;
    installments?: number;
    services?: boolean;
  } = {}
) {
  const withPayment = opts.withPayment ?? true;
  const created = await prisma.appointment.create({
    data: {
      businessId: company.business.id,
      clientId: opts.clientId === undefined ? undefined : opts.clientId,
      title: opts.title,
      kind: "DAY",
      status: opts.status ?? "AGENDADO",
      autoCompleteEligible: true,
      scheduledOn: dateKeyToDbDate(day),
      ...(withPayment ? { categoryId: revenueCategoryId, paymentTiming: opts.timing ?? "AVISTA", paymentMethod: opts.method ?? "PIX" } : {}),
      services:
        opts.services === false
          ? undefined
          : { create: [{ productId, nameSnapshot: "Corte", unitPrice: opts.unitPrice === null ? null : new Decimal(opts.unitPrice ?? 70), quantity: opts.quantity ?? 1, position: 0 }] },
      installments: opts.installments
        ? { create: Array.from({ length: opts.installments }, (_, i) => ({ position: i, dueOn: dateKeyToDbDate(addDays(day, 30 * (i + 1))), amount: new Decimal(35) })) }
        : undefined,
    },
  });
  return created.id;
}

// Hoje = 2026-06-10 (quarta). A empresa A tem agendamentos em ontem, hoje e em julho.
beforeAll(async () => {
  revenueCategoryId = (await defaultCategory("REVENUE", "Venda de serviços")).id;
  a = await createCompany("agenda-a");
  b = await createCompany("agenda-b");
  empty = await createCompany("agenda-vazia");

  clientId = (await prisma.client.create({ data: { businessId: a.business.id, name: "Ana Paula", whatsapp: "+5511999998888", phone: "1133334444" } })).id;
  productId = (await prisma.product.create({ data: { businessId: a.business.id, name: "Corte", type: "SERVICO", durationMinutes: 30, defaultPrice: new Decimal(70) } })).id;

  ids.ontem = await dayAppointment(a, addDays(TODAY, -1), { clientId });
  ids.hoje = await dayAppointment(a, TODAY, { clientId, title: "Cabelo" });
  ids.aPrazo = await dayAppointment(a, TODAY, { clientId, quantity: 2, unitPrice: 50, timing: "APRAZO", method: "BOLETO", installments: 2 });
  ids.reuniao = await dayAppointment(a, TODAY, { title: "Reunião", withPayment: false, unitPrice: null });
  ids.cancelado = await dayAppointment(a, TODAY, { clientId, status: "CANCELADO", title: "Cancelado" });
  ids.julho = await dayAppointment(a, "2026-07-10", { clientId, title: "Julho" });
  // Dia ja encerrado que a conclusao automatica nao consegue concluir (valor sem categoria/pagamento); o log de erro
  // esperado dessa falha e silenciado no arquivo todo.
  vi.spyOn(console, "error").mockImplementation(() => {});
  ids.falha = await dayAppointment(a, addDays(TODAY, -2), { clientId, withPayment: false, title: "Vai falhar" });
  const timed = await createTimedAppointment(a.business.id, { clientId, startAt: new Date(startOfDayInstant(TODAY, TZ).getTime() + 17 * 3_600_000), services: [{ productId }] });
  if (!timed.ok) throw new Error(timed.error);
  ids.timed = timed.value.id;

  const outro = await prisma.client.create({ data: { businessId: b.business.id, name: "Cliente da B" } });
  await dayAppointment(b, TODAY, { clientId: outro.id, title: "Segredo da B", withPayment: false, unitPrice: null, services: false });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await cleanupCompanies();
});

describe("getAgendaPageData", () => {
  it("calendario (padrao): mes atual, hoje selecionado e itens do dia", async () => {
    const data = await load(a);

    expect(data).toMatchObject({
      currency: "BRL",
      timeZone: TZ,
      todayKey: TODAY,
      view: "calendar",
      year: 2026,
      month: 6,
      monthString: "2026-06",
      monthLabel: "Junho de 2026",
      calendarSelectedKey: TODAY,
      dayTabKey: TODAY,
    });
    expect(data.tabHrefs).toEqual({
      calendar: `/agenda?view=calendar&month=2026-06&day=${TODAY}`,
      day: `/agenda?view=day&day=${TODAY}`,
      month: `/agenda?view=month&month=2026-06&day=${TODAY}`,
    });
    expect(data.revenueCategories).toContainEqual({ id: revenueCategoryId, name: "Venda de serviços" });
    // A conclusao automatica de ontem (rodada antes da leitura) deixou uma venda com a categoria de receita.
    expect(data.defaultCategoryId).toBe(revenueCategoryId);

    const calendar = content(data, "calendar");
    const cells = calendar.weeks.flat().filter((cell) => cell !== null);
    expect(cells).toHaveLength(30);
    expect(cells[0]).toMatchObject({ dateKey: "2026-06-01", dayNumber: 1, hasAppointment: false, appointmentCount: 0 });
    const hoje = cells.find((cell) => cell.dateKey === TODAY)!;
    expect(hoje).toMatchObject({ dayNumber: 10, hasAppointment: true, appointmentCount: 5 }); // inclui o cancelado e o TIMED
    expect(hoje.fullDateLabel).toContain("10 de junho");
    // Dia so com cancelado nao conta como "tem agendamento"; ontem (concluido) conta.
    expect(cells.find((cell) => cell.dateKey === addDays(TODAY, -1))).toMatchObject({ hasAppointment: true, appointmentCount: 1 });

    expect(calendar.selected?.dayKey).toBe(TODAY);
    expect(calendar.selected?.dayLabel).toContain("10 de junho de 2026");
    expect(calendar.selected?.items.map((i) => i.id)).toEqual([ids.timed, ids.hoje, ids.aPrazo, ids.reuniao, ids.cancelado]);
  });

  it("itens: DAY com cliente, a prazo, sem valor e TIMED", async () => {
    const data = await load(a, { view: "day" });
    const day = content(data, "day");
    const byId = new Map<string, AgendaItem>(day.items.map((item) => [item.id, item]));

    expect(byId.get(ids.hoje)).toEqual({
      id: ids.hoje,
      kind: "DAY",
      dayKey: TODAY,
      startAt: null,
      endAt: null,
      status: "AGENDADO",
      clientId,
      clientName: "Ana Paula",
      contact: { display: "+5511999998888", telHref: "tel:+5511999998888", whatsappHref: "https://wa.me/5511999998888" },
      title: "Cabelo",
      noValue: false,
      serviceNames: ["Corte"],
      serviceIds: [productId],
      amount: "70",
      paymentLabel: "À vista · PIX",
      saleId: null,
      saleNumber: null,
      saleStatus: null,
      received: null,
      autoCompleteFailed: false,
      completeItems: [],
    });
    expect(byId.get(ids.aPrazo)).toMatchObject({ amount: "100", paymentLabel: "A prazo · 2 parcelas · Boleto", serviceNames: ["Corte × 2"] });
    expect(byId.get(ids.reuniao)).toMatchObject({ noValue: true, clientId: null, clientName: null, contact: null, paymentLabel: null, amount: "0", title: "Reunião" });

    const timed = byId.get(ids.timed)!;
    expect(timed.kind).toBe("TIMED");
    expect(timed.startAt).toBe(new Date(startOfDayInstant(TODAY, TZ).getTime() + 17 * 3_600_000).toISOString());
    expect(timed.endAt).toBe(new Date(startOfDayInstant(TODAY, TZ).getTime() + 17.5 * 3_600_000).toISOString());
    expect(timed.amount).toBe("70");
    expect(timed.completeItems).toEqual([{ productId, description: "Corte", quantity: 1, unitPrice: "70" }]);
    expect(timed.paymentLabel).toBeNull();
  });

  it("os itens tem o formato de AppointmentListItem (menos datas e dinheiro cru)", () => {
    // So tipos: troca os campos que o frontend converte (instantes e dinheiro) e confere o resto.
    const item = {} as AgendaItem;
    const asListItem: Omit<AppointmentListItem, "startAt" | "endAt" | "amountLabel" | "receivedLabel" | "completeItems"> = item;
    expect(asListItem).toBeDefined();
  });

  it("a conclusao automatica roda antes da leitura: ontem vira CONCLUIDO com venda e valor recebido", async () => {
    const data = await load(a, { view: "day", day: addDays(TODAY, -1) });
    const day = content(data, "day");

    expect(day.items).toHaveLength(1);
    expect(day.items[0]).toMatchObject({ id: ids.ontem, status: "CONCLUIDO", saleStatus: "CONFIRMED", amount: "70", received: "70", autoCompleteFailed: false });
    expect(day.items[0].saleId).toEqual(expect.any(String));
    expect(day.items[0].saleNumber).toEqual(expect.any(Number));
    expect(day.isToday).toBe(false);
    expect(day.emptyMessage).toBe("Nenhum agendamento neste dia.");
    expect(day.totals).toEqual({ count: 1, amount: "70" });
  });

  it("dia ja encerrado que a conclusao automatica nao conseguiu concluir e sinalizado", async () => {
    const data = await load(a, { view: "day", day: addDays(TODAY, -2) });

    const item = content(data, "day").items[0];
    expect(item).toMatchObject({ id: ids.falha, status: "AGENDADO", autoCompleteFailed: true });
  });

  it("aba Dia: hoje por padrao, navegacao e totais sem cancelados", async () => {
    const data = await load(a, { view: "day" });
    const day = content(data, "day");

    expect(data.view).toBe("day");
    expect(day).toMatchObject({ dayKey: TODAY, isToday: true, previousDayKey: "2026-06-09", nextDayKey: "2026-06-11", emptyMessage: "Nenhum agendamento para hoje." });
    expect(day.dayLabel).toContain("10 de junho de 2026");
    // hoje (70) + a prazo (100) + reuniao (0) + TIMED (70); o cancelado fica fora.
    expect(day.totals).toEqual({ count: 4, amount: "240" });

    // view=today e o nome antigo da aba Dia.
    expect((await load(a, { view: "today" })).view).toBe("day");
    // ?day= normaliza datas impossiveis (31/02 vira 03/03).
    expect((await load(a, { view: "day", day: "2026-02-31" })).dayTabKey).toBe("2026-03-03");
    // Dia vazio.
    const vazio = content(await load(a, { view: "day", day: "2026-06-20" }), "day");
    expect(vazio.items).toEqual([]);
    expect(vazio.totals).toEqual({ count: 0, amount: "0" });
  });

  it("aba Mes: contagem por status, totais por dia e navegacao entre meses", async () => {
    const data = await load(a, { view: "month" });
    const month = content(data, "month");

    expect(data.view).toBe("month");
    expect(month.counts).toEqual({ AGENDADO: 5, CONFIRMADO: 0, CONCLUIDO: 1, CANCELADO: 1, FALTOU: 0 });
    expect(month.previousMonth).toBe("2026-05");
    expect(month.nextMonth).toBe("2026-07");
    expect(month.emptyMessage).toBe("Nenhum agendamento neste mês.");
    expect(month.items.map((i) => i.id)).toEqual([ids.falha, ids.ontem, ids.timed, ids.hoje, ids.aPrazo, ids.reuniao, ids.cancelado]);
    expect(month.dayTotals[TODAY]).toEqual({ count: 4, amount: "240" });
    expect(month.dayTotals[addDays(TODAY, -1)]).toEqual({ count: 1, amount: "70" });
    expect(month.totals).toEqual({ count: 6, amount: "380" });
    expect(Object.keys(month.dayTotals)).not.toContain("2026-07-10");

    const july = content(await load(a, { view: "month", month: "2026-07" }), "month");
    expect(july.items.map((i) => i.id)).toEqual([ids.julho]);
    expect(july.previousMonth).toBe("2026-06");
    // Viradas de ano.
    expect(content(await load(a, { view: "month", month: "2026-12" }), "month").nextMonth).toBe("2027-01");
    expect(content(await load(a, { view: "month", month: "2026-01" }), "month").previousMonth).toBe("2025-12");
  });

  it("calendario: dia da URL dentro do mes, sem selecao em outro mes, e nomes antigos de aba", async () => {
    const julho = await load(a, { view: "calendar", month: "2026-07", day: "2026-07-10" });
    expect(julho).toMatchObject({ year: 2026, month: 7, monthLabel: "Julho de 2026", calendarSelectedKey: "2026-07-10" });
    expect(content(julho, "calendar").selected?.items.map((i) => i.id)).toEqual([ids.julho]);

    // Outro mes que nao o atual, sem ?day=: nenhum dia selecionado.
    const agosto = await load(a, { month: "2026-08" });
    expect(agosto.calendarSelectedKey).toBeNull();
    expect(content(agosto, "calendar").selected).toBeNull();

    // ?day= fora do mes exibido e ignorado; so ?day= define o mes quando nao ha ?month=.
    expect((await load(a, { month: "2026-08", day: "2026-06-10" })).calendarSelectedKey).toBeNull();
    expect(await load(a, { day: "2026-07-10" })).toMatchObject({ month: 7, calendarSelectedKey: "2026-07-10" });

    expect((await load(a, { view: "week" })).view).toBe("calendar");
    expect((await load(a, { view: "qualquer" })).view).toBe("calendar");
  });

  it("empresa sem agendamentos: telas vazias, sem erro", async () => {
    const day = content(await load(empty, { view: "day" }), "day");
    expect(day.items).toEqual([]);
    expect(day.totals).toEqual({ count: 0, amount: "0" });
    expect(content(await load(empty, { view: "month" }), "month").items).toEqual([]);
    expect((await load(empty)).defaultCategoryId).toBeNull();
  });

  it("nao enxerga a outra empresa", async () => {
    const dataB = await load(b, { view: "day" });
    expect(content(dataB, "day").items.map((i) => i.title)).toEqual(["Segredo da B"]);
    expect(dataB.revenueCategories.length).toBeGreaterThan(0);

    const all = [await load(a, { view: "day" }), await load(a, { view: "month" }), await load(a)];
    expect(JSON.stringify(all)).not.toMatch(/Segredo da B|Cliente da B/);
  });

  it("o DTO e serializavel nas tres visoes", async () => {
    for (const [company, searchParams] of [
      [a, {}],
      [a, { view: "day" }],
      [a, { view: "day", day: addDays(TODAY, -1) }],
      [a, { view: "month" }],
      [b, { view: "month" }],
      [empty, {}],
    ] as const) {
      expectSerializable(await load(company, searchParams));
    }
  });
});
