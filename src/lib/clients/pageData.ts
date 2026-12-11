import type { AppointmentKind, AppointmentStatus, ClientType, Currency, SaleStatus } from "@prisma/client";
import type { PageContext } from "@/lib/pageData/types";
import { syncBusinessState } from "@/lib/sync/syncBusinessState";
import { getClientById, getClientCommercialSummary, getClientFinancialSummary, getClientHistory } from "@/lib/clients/queries";
import { getClientAppointmentHistory } from "@/lib/agenda/queries";
import { formatAgendaDate, formatAgendaTime } from "@/lib/agenda/time";
import { deriveBillStatus, type BillDisplayStatus } from "@/lib/finance/bills/status";
import { dbDateToKey, formatDateKey } from "@/lib/time/zoned";
import { decimalToString } from "@/lib/serialize";

export type ClientProfilePageParams = { id: string };

export type ClientProfileAppointment = {
  id: string;
  kind: AppointmentKind;
  dayKey: string;
  // Instante de inicio (ISO) - so no TIMED.
  startAt: string | null;
  // "dd/mm/aaaa" (DAY) ou "dd/mm/aaaa às HH:mm" (TIMED), ja no fuso da empresa.
  whenLabel: string;
  status: AppointmentStatus;
  title: string | null;
  // DAY sem valor (ex.: reuniao).
  noValue: boolean;
  serviceNames: string[];
  sale: { id: string; saleNumber: number; status: SaleStatus } | null;
};

export type ClientProfilePageData =
  // O cliente nao existe nesta empresa (ou o id e de outra): o page.tsx chama notFound().
  | { kind: "not_found" }
  | {
      kind: "ok";
      currency: Currency;
      timeZone: string;
      client: {
        id: string;
        name: string;
        tradeName: string | null;
        clientType: ClientType;
        // Ja como a camada de clientes entrega (decifrado la, nunca lido direto do Prisma aqui).
        document: string | null;
        phone: string | null;
        whatsapp: string | null;
        email: string | null;
        addressLine: string | null;
        city: string | null;
        state: string | null;
        country: string | null;
        notes: string | null;
        active: boolean;
      };
      commercial: {
        totalPurchased: string;
        salesCount: number;
        averageTicket: string | null;
        // Dia da ultima compra (YYYY-MM-DD e "dd/mm/aaaa"); null: nunca comprou.
        lastPurchaseOn: string | null;
        lastPurchaseDisplay: string | null;
      };
      financial: {
        totalOpenAmount: string;
        totalOverdueAmount: string;
        totalReceivedAmount: string;
      };
      history: {
        saleId: string;
        saleNumber: number;
        saleOn: string;
        saleDateDisplay: string;
        status: SaleStatus;
        total: string;
        bills: {
          id: string;
          dueOn: string;
          dueDateDisplay: string;
          amount: string;
          // Status de exibicao (Atrasado derivado do vencimento e do "hoje" da empresa).
          displayStatus: BillDisplayStatus;
        }[];
      }[];
      appointmentHistory: ClientProfileAppointment[];
    };

export async function getClientProfilePageData(ctx: PageContext, params: ClientProfilePageParams): Promise<ClientProfilePageData> {
  const { business } = ctx;
  const { id } = params;

  const client = await getClientById(business.id, id);
  if (!client) return { kind: "not_found" };

  // Agenda A5: conclui os atendimentos de dias ja encerrados antes de ler. Vencido / atrasado (F3b) e datas
  // exibidas (F4) no fuso da empresa.
  const { clock } = await syncBusinessState(ctx, { entries: false, bills: false });

  const [commercial, financial, history, appointmentHistory] = await Promise.all([
    getClientCommercialSummary(business.id, id),
    getClientFinancialSummary(business.id, id, clock),
    getClientHistory(business.id, id),
    getClientAppointmentHistory(business.id, id, business.timezone),
  ]);

  const lastPurchaseOn = commercial.lastPurchaseOn ? dbDateToKey(commercial.lastPurchaseOn) : null;

  return {
    kind: "ok",
    currency: business.currency,
    timeZone: business.timezone,
    client: {
      id: client.id,
      name: client.name,
      tradeName: client.tradeName,
      clientType: client.clientType,
      document: client.document,
      phone: client.phone,
      whatsapp: client.whatsapp,
      email: client.email,
      addressLine: client.addressLine,
      city: client.city,
      state: client.state,
      country: client.country,
      notes: client.notes,
      active: client.active,
    },
    commercial: {
      totalPurchased: decimalToString(commercial.totalPurchased),
      salesCount: commercial.salesCount,
      averageTicket: commercial.averageTicket ? decimalToString(commercial.averageTicket) : null,
      lastPurchaseOn,
      lastPurchaseDisplay: lastPurchaseOn ? formatDateKey(lastPurchaseOn) : null,
    },
    financial: {
      totalOpenAmount: decimalToString(financial.totalOpenAmount),
      totalOverdueAmount: decimalToString(financial.totalOverdueAmount),
      totalReceivedAmount: decimalToString(financial.totalReceivedAmount),
    },
    history: history.map((sale) => ({
      saleId: sale.saleId,
      saleNumber: sale.saleNumber,
      saleOn: dbDateToKey(sale.saleOn),
      saleDateDisplay: formatDateKey(dbDateToKey(sale.saleOn)),
      status: sale.status,
      total: decimalToString(sale.total),
      bills: sale.bills.map((bill) => ({
        id: bill.id,
        dueOn: dbDateToKey(bill.dueOn),
        dueDateDisplay: formatDateKey(dbDateToKey(bill.dueOn)),
        amount: decimalToString(bill.amount),
        displayStatus: deriveBillStatus(bill, clock),
      })),
    })),
    appointmentHistory: appointmentHistory.map((appointment) => ({
      id: appointment.id,
      kind: appointment.kind,
      dayKey: appointment.dayKey,
      startAt: appointment.startAt ? appointment.startAt.toISOString() : null,
      // Fluxo por dia (DAY): so a data, sem horario.
      whenLabel:
        appointment.kind === "DAY" || !appointment.startAt
          ? formatDateKey(appointment.dayKey)
          : `${formatAgendaDate(appointment.startAt, business.timezone)} às ${formatAgendaTime(appointment.startAt, business.timezone)}`,
      status: appointment.status,
      title: appointment.title,
      noValue: appointment.noValue,
      serviceNames: appointment.services.map((s) => s.nameSnapshot),
      sale: appointment.sale ? { id: appointment.sale.id, saleNumber: appointment.sale.saleNumber, status: appointment.sale.status } : null,
    })),
  };
}
