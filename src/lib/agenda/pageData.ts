import { Prisma, type AppointmentKind, type AppointmentStatus, type Currency, type SaleStatus } from "@prisma/client";
import type { PageContext, SearchParams } from "@/lib/pageData/types";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { agendaDateKey, formatAgendaDateLong, formatAgendaMonthYear } from "@/lib/agenda/time";
import {
  getLastUsedCompletionCategoryId,
  listAgendaForDay,
  listAgendaForMonth,
  isNoValueAppointment,
  summarizeAgenda,
  type AgendaEntry,
} from "@/lib/agenda/queries";
import { agendaMonthRange, agendaDayRange, buildMonthGrid, hasVisibleAppointment } from "@/lib/agenda/calendar";
import { parseMonthParam, parseDayParam } from "@/lib/agenda/schema";
import { listVisibleCategories } from "@/lib/finance/categories";
import { PAYMENT_METHOD_OPTIONS } from "@/lib/sales/options";
import { contactFor, type ClientContact } from "@/lib/clients/contactLinks";
import { decimalToString } from "@/lib/serialize";

export type AgendaView = "calendar" | "day" | "month";

export type AgendaPageParams = { searchParams: SearchParams };

// Total de um dia/mes (agendamentos nao cancelados e sem falta). `amount`: string decimal.
export type AgendaTotals = { count: number; amount: string };

// Item da lista nos dois fluxos (DAY e TIMED). Mesmo formato de AppointmentListItem
// (components/agenda/AppointmentList.tsx), com estas diferencas: instantes como string ISO, e o dinheiro cru
// (`amount`, `received`, `completeItems[].unitPrice` como string decimal) em vez de ja formatado.
export type AgendaItem = {
  id: string;
  kind: AppointmentKind;
  // Dia de calendario no fuso da empresa (DAY: o proprio dia; TIMED: o dia do inicio).
  dayKey: string;
  // So TIMED (legado): horario, ISO.
  startAt: string | null;
  endAt: string | null;
  status: AppointmentStatus;
  // Nulos so no DAY sem valor (ex.: reuniao), que nao exige cliente.
  clientId: string | null;
  clientName: string | null;
  // Telefone/WhatsApp ja prontos (numero e links); null: sem cliente ou sem contato.
  contact: ClientContact | null;
  title: string | null;
  // So DAY: total zero ("Sem valor").
  noValue: boolean;
  serviceNames: string[];
  serviceIds: string[];
  // Valor do atendimento (DAY: soma dos servicos; TIMED: venda ou precos padrao atuais).
  amount: string;
  // So DAY: "À vista · Pix", "A prazo · 2 parcelas · Boleto".
  paymentLabel: string | null;
  saleId: string | null;
  saleNumber: number | null;
  saleStatus: SaleStatus | null;
  // Soma das parcelas ja recebidas da venda (o que um Desfazer estorna); null: nada recebido.
  received: string | null;
  // So DAY: dia ja encerrado, ainda AGENDADO e elegivel - a conclusao automatica nao conseguiu concluir.
  autoCompleteFailed: boolean;
  // So TIMED: itens pre-preenchidos do modal de conclusao (`unitPrice` = preco padrao atual, string decimal).
  completeItems: { productId: string | null; description: string; quantity: number; unitPrice: string }[];
};

export type AgendaCalendarCell = {
  dateKey: string;
  dayNumber: number;
  hasAppointment: boolean;
  appointmentCount: number;
  fullDateLabel: string;
};

export type AgendaDayContent = {
  view: "day";
  dayKey: string;
  // "quinta-feira, 10 de dezembro de 2026" no fuso da empresa.
  dayLabel: string;
  previousDayKey: string;
  nextDayKey: string;
  isToday: boolean;
  emptyMessage: string;
  items: AgendaItem[];
  totals: AgendaTotals;
};

export type AgendaMonthContent = {
  view: "month";
  // YYYY-MM do mes anterior e do seguinte (setas da aba Mes).
  previousMonth: string;
  nextMonth: string;
  counts: Record<AppointmentStatus, number>;
  totals: AgendaTotals;
  // Total por dia (chave YYYY-MM-DD), so dos dias com agendamento.
  dayTotals: Record<string, AgendaTotals>;
  emptyMessage: string;
  items: AgendaItem[];
};

export type AgendaCalendarContent = {
  view: "calendar";
  // Semanas da grade (null = celula fora do mes).
  weeks: (AgendaCalendarCell | null)[][];
  // Painel do dia selecionado; null quando nenhum dia esta selecionado.
  selected: { dayKey: string; dayLabel: string; items: AgendaItem[] } | null;
};

export type AgendaPageData = {
  currency: Currency;
  timeZone: string;
  // "Hoje" da empresa (YYYY-MM-DD).
  todayKey: string;
  view: AgendaView;
  // Mes exibido pelo Calendario/Mes (month 1-12), "YYYY-MM" e rotulo "Dezembro de 2026".
  year: number;
  month: number;
  monthString: string;
  monthLabel: string;
  // Dia pre-selecionado no Calendario e dia da aba Dia (YYYY-MM-DD).
  calendarSelectedKey: string | null;
  dayTabKey: string;
  // Links das abas, ja com o mes/dia certos.
  tabHrefs: Record<AgendaView, string>;
  // Para o modal de conclusao.
  revenueCategories: { id: string; name: string }[];
  defaultCategoryId: string | null;
  content: AgendaDayContent | AgendaMonthContent | AgendaCalendarContent;
};

const EMPTY_COUNTS: Record<AppointmentStatus, number> = {
  AGENDADO: 0,
  CONFIRMADO: 0,
  CONCLUIDO: 0,
  CANCELADO: 0,
  FALTOU: 0,
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

function monthParamString(year: number, month: number): string {
  return `${pad(year, 4)}-${pad(month, 2)}`;
}

const PAYMENT_METHOD_LABELS = new Map(PAYMENT_METHOD_OPTIONS.map((o) => [o.value, o.label]));

// Condicao/meio de pagamento de um agendamento DAY ("À vista · Pix", "A prazo · 2 parcelas · Boleto").
function paymentLabel(entry: AgendaEntry): string | null {
  if (entry.kind !== "DAY" || !entry.paymentTiming) return null; // sem valor: sem pagamento
  const method = entry.paymentMethod ? (PAYMENT_METHOD_LABELS.get(entry.paymentMethod) ?? entry.paymentMethod) : null;
  const timing =
    entry.paymentTiming === "APRAZO"
      ? `A prazo · ${entry._count.installments} ${entry._count.installments === 1 ? "parcela" : "parcelas"}`
      : "À vista";
  return method ? `${timing} · ${method}` : timing;
}

// Soma das parcelas ja recebidas da venda (Agenda A4) - o que um Desfazer estorna. null quando nao ha venda ativa ou
// nada foi recebido.
function receivedAmount(entry: AgendaEntry): string | null {
  if (!entry.sale || entry.sale.status === "CANCELLED") return null;
  const received = entry.sale.bills.reduce((sum, b) => sum.plus(b.amount), new Prisma.Decimal(0));
  return received.isZero() ? null : decimalToString(received);
}

// Agendamentos (dos dois fluxos, Agenda A3) -> itens da lista, na ordem da consulta (por dia; TIMED pelo horario,
// depois DAY por createdAt/id). `today` = hoje da empresa: um DAY de dia passado ainda AGENDADO e elegivel e um que a
// conclusao automatica nao conseguiu concluir (Agenda A5) - so sinalizado, calculado aqui na leitura, sem gravar nada.
function toItems(entries: AgendaEntry[], today: string, country: string): AgendaItem[] {
  return entries.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    dayKey: entry.dayKey,
    startAt: entry.startAt ? entry.startAt.toISOString() : null,
    endAt: entry.endAt ? entry.endAt.toISOString() : null,
    status: entry.status,
    clientId: entry.clientId,
    clientName: entry.client?.name ?? null,
    contact: contactFor(entry.client, country),
    title: entry.title,
    noValue: isNoValueAppointment(entry),
    serviceNames: entry.services.map((s) => (entry.kind === "DAY" && s.quantity > 1 ? `${s.nameSnapshot} × ${s.quantity}` : s.nameSnapshot)),
    serviceIds: entry.services.map((s) => s.productId).filter((id): id is string => Boolean(id)),
    amount: decimalToString(entry.amount),
    paymentLabel: paymentLabel(entry),
    saleId: entry.saleId,
    saleNumber: entry.sale?.saleNumber ?? null,
    saleStatus: entry.sale?.status ?? null,
    received: receivedAmount(entry),
    autoCompleteFailed: entry.kind === "DAY" && entry.status === "AGENDADO" && entry.autoCompleteEligible && entry.dayKey < today,
    completeItems:
      entry.kind === "TIMED"
        ? entry.services.map((s) => ({
            productId: s.productId,
            description: s.nameSnapshot,
            quantity: 1,
            unitPrice: s.product?.defaultPrice ? decimalToString(s.product.defaultPrice) : "0",
          }))
        : [],
  }));
}

function totalsOf(entries: AgendaEntry[]): AgendaTotals {
  const totals = summarizeAgenda(entries);
  return { count: totals.count, amount: decimalToString(totals.amount) };
}

function groupByDay(entries: AgendaEntry[]): Map<string, AgendaEntry[]> {
  const groups = new Map<string, AgendaEntry[]>();
  for (const entry of entries) groups.set(entry.dayKey, [...(groups.get(entry.dayKey) ?? []), entry]);
  return groups;
}

// Agenda (Calendario / Dia / Mes). Sincroniza so a conclusao automatica (Agenda A5); a agenda nao le lancamentos
// nem contas.
export async function getAgendaPageData(ctx: PageContext, params: AgendaPageParams): Promise<AgendaPageData> {
  const { business } = ctx;
  const { searchParams } = params;
  // Fuso da empresa ja carregada (Etapa F3c; antes fixo em Asia/Tokyo).
  const timeZone = business.timezone;

  const { clock } = await syncBusinessState(ctx, { entries: false, bills: false });
  const todayKey = agendaDateKey(clock.now, timeZone);
  const todayYear = Number(todayKey.slice(0, 4));
  const todayMonth = Number(todayKey.slice(5, 7));

  const parsedDay = parseDayParam(searchParams.day);
  const parsedMonth = parseMonthParam(searchParams.month);
  const rawView = typeof searchParams.view === "string" ? searchParams.view : undefined;

  // Compatibilidade com a navegacao anterior (secao 1 do redesign): view=today vira view=day (com `day` default
  // hoje); view=week vira view=calendar; qualquer valor desconhecido cai em "calendar".
  let view: AgendaView;
  if (rawView === "today") view = "day";
  else if (rawView === "week") view = "calendar";
  else if (rawView === "day" || rawView === "month" || rawView === "calendar") view = rawView;
  else view = "calendar";

  // Mes efetivamente exibido pelo Calendario/Mes: `month` da URL; senao o mes do `day` informado (navegar direto
  // para um dia deve mostrar o mes dele); senao o mes atual.
  const { year, month } = parsedMonth ?? (parsedDay ? { year: Number(parsedDay.slice(0, 4)), month: Number(parsedDay.slice(5, 7)) } : { year: todayYear, month: todayMonth });

  const monthString = monthParamString(year, month);
  const dayIsInDisplayedMonth = parsedDay !== null && parsedDay.slice(0, 7) === monthString;
  // Dia pre-selecionado no painel do Calendario: hoje, se o mes exibido for o mes atual; senao nenhuma selecao.
  // `day` da URL so e respeitado quando cai dentro do mes exibido.
  const calendarSelectedKey = dayIsInDisplayedMonth ? parsedDay : year === todayYear && month === todayMonth ? todayKey : null;

  // Dia exibido pela aba Dia - sempre hoje por padrao. ?day= aceita "2026-02-31" (o schema so checa o formato):
  // normaliza pelo agendaDayRange (vira 03/03) antes de consultar por dia.
  const dayTabKey = parsedDay ? agendaDateKey(agendaDayRange(parsedDay, timeZone).start, timeZone) : todayKey;

  const [revenueCategories, defaultCategoryId] = await Promise.all([
    listVisibleCategories(business.id, "REVENUE"),
    getLastUsedCompletionCategoryId(business.id),
  ]);

  const monthLabel = capitalize(formatAgendaMonthYear(agendaMonthRange(year, month, timeZone).start, timeZone));

  function tabHref(tab: AgendaView): string {
    const query = new URLSearchParams();
    query.set("view", tab);
    if (tab === "day") {
      query.set("day", dayTabKey);
    } else {
      query.set("month", monthString);
      if (calendarSelectedKey) query.set("day", calendarSelectedKey);
    }
    return `/agenda?${query.toString()}`;
  }

  let content: AgendaPageData["content"];

  if (view === "day") {
    const { start, end } = agendaDayRange(dayTabKey, timeZone);
    const entries = await listAgendaForDay(business.id, dayTabKey, timeZone);
    content = {
      view: "day",
      dayKey: dayTabKey,
      dayLabel: formatAgendaDateLong(start, timeZone),
      previousDayKey: agendaDateKey(new Date(start.getTime() - 1), timeZone),
      nextDayKey: agendaDateKey(end, timeZone),
      isToday: dayTabKey === todayKey,
      emptyMessage: dayTabKey === todayKey ? "Nenhum agendamento para hoje." : "Nenhum agendamento neste dia.",
      items: toItems(entries, todayKey, business.country),
      totals: totalsOf(entries),
    };
  } else {
    // Calendario e Mes compartilham a mesma consulta (o mes inteiro) - a diferenca e so como o resultado e apresentado.
    const monthAppointments = await listAgendaForMonth(business.id, year, month, timeZone);
    const grouped = groupByDay(monthAppointments);

    if (view === "month") {
      const counts: Record<AppointmentStatus, number> = { ...EMPTY_COUNTS };
      for (const appointment of monthAppointments) counts[appointment.status] += 1;
      content = {
        view: "month",
        previousMonth: month === 1 ? monthParamString(year - 1, 12) : monthParamString(year, month - 1),
        nextMonth: month === 12 ? monthParamString(year + 1, 1) : monthParamString(year, month + 1),
        counts,
        totals: totalsOf(monthAppointments),
        dayTotals: Object.fromEntries([...grouped].map(([key, entries]) => [key, totalsOf(entries)])),
        emptyMessage: "Nenhum agendamento neste mês.",
        items: toItems(monthAppointments, todayKey, business.country),
      };
    } else {
      content = {
        view: "calendar",
        weeks: buildMonthGrid(year, month, timeZone).map((week) =>
          week.map((cell) => {
            if (!cell) return null;
            const dayAppointments = grouped.get(cell.dateKey) ?? [];
            return {
              dateKey: cell.dateKey,
              dayNumber: Number(cell.dateKey.slice(8, 10)),
              hasAppointment: hasVisibleAppointment(dayAppointments),
              appointmentCount: dayAppointments.length,
              fullDateLabel: formatAgendaDateLong(cell.date, timeZone),
            };
          })
        ),
        selected: calendarSelectedKey
          ? {
              dayKey: calendarSelectedKey,
              dayLabel: formatAgendaDateLong(agendaDayRange(calendarSelectedKey, timeZone).start, timeZone),
              items: toItems(grouped.get(calendarSelectedKey) ?? [], todayKey, business.country),
            }
          : null,
      };
    }
  }

  return {
    currency: business.currency,
    timeZone,
    todayKey,
    view,
    year,
    month,
    monthString,
    monthLabel,
    calendarSelectedKey,
    dayTabKey,
    tabHrefs: { calendar: tabHref("calendar"), day: tabHref("day"), month: tabHref("month") },
    revenueCategories: revenueCategories.map((c) => ({ id: c.id, name: c.name })),
    defaultCategoryId,
    content,
  };
}
