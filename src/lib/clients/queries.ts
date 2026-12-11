import { Prisma, type SaleStatus, type BillStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { phoneSearchDigits } from "@/lib/clients/phoneSearch";
import { documentSearchClause, withReadableDocument } from "@/lib/clients/document";
import { compareKeys, dbDateToKey, todayKey, type BusinessClock } from "@/lib/time/zoned";

const { Decimal } = Prisma;

export type ClientFilters = {
  search?: string;
  status?: "ACTIVE" | "INACTIVE" | "ALL";
  city?: string;
  country?: string;
  page?: number;
  pageSize?: number;
};

// Nunca aceita businessId vindo do cliente - sempre resolvido a partir da
// sessao autenticada no server component/route chamador (mesmo padrao de
// listBills/listTransactions). Filtros "período de compra", "faixa de
// faturamento" e "com/sem vendas" (sugeridos no prompt como "quando fizer
// sentido") foram deliberadamente deixados fora desta lista - dependem de
// agregar vendas por cliente, o que a pagina de perfil ja calcula sob
// demanda (getClientCommercialSummary) mas que aqui exigiria uma segunda
// consulta agregada por linha da lista inteira a cada filtro; documentado
// como redução de escopo consciente, não esquecimento.
export async function listClients(
  businessId: string,
  filters: ClientFilters
): Promise<{ items: Awaited<ReturnType<typeof prisma.client.findMany>>; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, filters.pageSize ?? 25));
  const status = filters.status ?? "ACTIVE";

  // Busca por telefone/WhatsApp ignorando a formatacao (digitos contra digitos, ver phoneSearch.ts): os ids que
  // casam entram no OR abaixo. Consulta parametrizada, sem migracao.
  const phoneDigits = filters.search ? phoneSearchDigits(filters.search) : null;
  const phoneMatchIds = phoneDigits
    ? (
        await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT c.id FROM clients c
          WHERE c.business_id = ${businessId}
            AND (
              regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') LIKE ${`%${phoneDigits}%`}
              OR regexp_replace(coalesce(c.whatsapp, ''), '[^0-9]', '', 'g') LIKE ${`%${phoneDigits}%`}
            )`)
      ).map((row) => row.id)
    : [];

  // Documento: so igualdade exata (indice cego do termo normalizado); o texto do documento esta cifrado.
  const documentClause = filters.search ? documentSearchClause(businessId, filters.search) : null;

  const where: Prisma.ClientWhereInput = {
    businessId,
    ...(status === "ACTIVE" ? { active: true } : status === "INACTIVE" ? { active: false } : {}),
    ...(filters.city ? { city: { contains: filters.city, mode: "insensitive" } } : {}),
    ...(filters.country ? { country: { contains: filters.country, mode: "insensitive" } } : {}),
    ...(filters.search
      ? {
          OR: [
            { name: { contains: filters.search, mode: "insensitive" } },
            { tradeName: { contains: filters.search, mode: "insensitive" } },
            { phone: { contains: filters.search, mode: "insensitive" } },
            { whatsapp: { contains: filters.search, mode: "insensitive" } },
            { email: { contains: filters.search, mode: "insensitive" } },
            ...(documentClause ? [documentClause] : []),
            ...(phoneMatchIds.length > 0 ? [{ id: { in: phoneMatchIds } }] : []),
          ],
        }
      : {}),
  };

  const [items, total] = await Promise.all([
    prisma.client.findMany({
      where,
      orderBy: { name: "asc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.client.count({ where }),
  ]);

  return { items: items.map((client) => withReadableDocument(businessId, client)), total, page, pageSize };
}

// Usado pelo seletor de cliente ao lançar uma venda nova - só clientes
// ativos aparecem por padrão (secao "STATUS DO CLIENTE" do prompt: inativo
// não deve ser opção padrão para novas vendas, mas continua válido/visível
// no restante do sistema).
export async function listVisibleClients(businessId: string, search?: string) {
  return prisma.client.findMany({
    where: {
      businessId,
      active: true,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { tradeName: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    orderBy: { name: "asc" },
    take: 50,
    // O seletor so precisa de nome/contato: o documento (cifrado) nem sai do banco.
    omit: { document: true, documentHash: true },
  });
}

export async function getClientById(businessId: string, id: string) {
  const client = await prisma.client.findFirst({ where: { id, businessId } });
  return client ? withReadableDocument(businessId, client) : null;
}

// Datas de compra sao os DIAS das vendas (Sale.saleOn, @db.Date, Etapa F6c).
export type ClientSalesSummary = { salesCount: number; lastPurchaseOn: Date | null };

// Usado pela coluna "Total de vendas"/"Última venda" da listagem de clientes.
// UMA UNICA query para a pagina inteira (findMany com clientId IN [...ids] +
// reducao em memoria) - nunca uma consulta por linha (evita N+1, mesmo
// principio ja aplicado no resto do modulo financeiro).
export async function getClientsSalesSummaryMap(
  businessId: string,
  clientIds: string[]
): Promise<Map<string, ClientSalesSummary>> {
  const map = new Map<string, ClientSalesSummary>();
  if (clientIds.length === 0) return map;

  const sales = await prisma.sale.findMany({
    where: { businessId, clientId: { in: clientIds }, status: { in: ["CONFIRMED", "COMPLETED"] } },
    select: { clientId: true, saleOn: true },
  });

  for (const sale of sales) {
    const existing = map.get(sale.clientId);
    if (existing) {
      existing.salesCount += 1;
      if (sale.saleOn.getTime() > (existing.lastPurchaseOn?.getTime() ?? -Infinity)) {
        existing.lastPurchaseOn = sale.saleOn;
      }
    } else {
      map.set(sale.clientId, { salesCount: 1, lastPurchaseOn: sale.saleOn });
    }
  }

  return map;
}

export async function hasAnyClientsEver(businessId: string): Promise<boolean> {
  const first = await prisma.client.findFirst({ where: { businessId }, select: { id: true } });
  return first !== null;
}

export type ClientCommercialSummary = {
  totalPurchased: Prisma.Decimal;
  salesCount: number;
  averageTicket: Prisma.Decimal | null;
  firstPurchaseOn: Date | null; // dia da venda (@db.Date, F6c)
  lastPurchaseOn: Date | null;
};

// So conta vendas CONFIRMED/COMPLETED (uma venda cancelada nunca representa
// faturamento real; um rascunho ainda nao aconteceu) - mesmo raciocinio de
// "cancelada não é considerada no faturamento válido" do prompt (Cenário 3).
// Calculado via findMany com select minimo + reducao em memoria, igual ao
// resto do modulo financeiro (getFinancialSummaryForRange/
// summarizeByCategory) - nunca groupBy, para bater com o padrão já
// estabelecido no restante do código (ver também a nota equivalente em
// src/lib/sales/queries.ts para os rankings agregados por toda a empresa).
export async function getClientCommercialSummary(
  businessId: string,
  clientId: string
): Promise<ClientCommercialSummary> {
  const sales = await prisma.sale.findMany({
    where: { businessId, clientId, status: { in: ["CONFIRMED", "COMPLETED"] } },
    select: { total: true, saleOn: true },
    orderBy: [{ saleOn: "asc" }, { saleNumber: "asc" }, { id: "asc" }],
  });

  if (sales.length === 0) {
    return { totalPurchased: new Decimal(0), salesCount: 0, averageTicket: null, firstPurchaseOn: null, lastPurchaseOn: null };
  }

  const totalPurchased = sales.reduce((total, s) => total.plus(s.total), new Decimal(0));
  const averageTicket = totalPurchased.div(sales.length);

  return {
    totalPurchased,
    salesCount: sales.length,
    averageTicket,
    firstPurchaseOn: sales[0].saleOn,
    lastPurchaseOn: sales[sales.length - 1].saleOn,
  };
}

export type ClientFinancialSummary = {
  totalOpenAmount: Prisma.Decimal; // pendente, ainda nao vencido
  totalOverdueAmount: Prisma.Decimal; // pendente e vencido
  totalReceivedAmount: Prisma.Decimal; // ja recebido (PAID)
};

// Mesma logica de bucket de getBillSummary (bills/queries.ts), so que
// escopada por cliente (via sale.clientId) em vez de direcao - RECEIVABLE e
// implicito aqui porque toda Bill gerada por uma venda usa uma categoria
// REVENUE (ver generateSaleBills).
// Vencido = dia de vencimento (dueOn, F6b-2) antes de "hoje" no fuso da
// empresa (F3b).
export async function getClientFinancialSummary(
  businessId: string,
  clientId: string,
  clock: BusinessClock
): Promise<ClientFinancialSummary> {
  const bills = await prisma.bill.findMany({
    where: { businessId, sale: { clientId } },
    select: { amount: true, status: true, dueOn: true },
  });

  const today = todayKey(clock);
  let totalOpenAmount = new Decimal(0);
  let totalOverdueAmount = new Decimal(0);
  let totalReceivedAmount = new Decimal(0);

  for (const bill of bills) {
    if (bill.status === "PAID") {
      totalReceivedAmount = totalReceivedAmount.plus(bill.amount);
    } else if (bill.status === "PENDING") {
      if (compareKeys(dbDateToKey(bill.dueOn), today) < 0) {
        totalOverdueAmount = totalOverdueAmount.plus(bill.amount);
      } else {
        totalOpenAmount = totalOpenAmount.plus(bill.amount);
      }
    }
  }

  return { totalOpenAmount, totalOverdueAmount, totalReceivedAmount };
}

export type ClientHistoryItem = {
  saleId: string;
  saleNumber: number;
  saleOn: Date; // dia da venda (@db.Date, F6c)
  status: SaleStatus;
  total: Prisma.Decimal;
  bills: { id: string; dueOn: Date; amount: Prisma.Decimal; status: BillStatus; paidOn: Date | null }[]; // dias @db.Date (F6b-2)
};

// Historico cronologico do cliente (vendas + parcelas + recebimentos) para
// o perfil do cliente - nunca apaga vendas/canceladas, so exibe o status.
export async function getClientHistory(businessId: string, clientId: string): Promise<ClientHistoryItem[]> {
  const sales = await prisma.sale.findMany({
    where: { businessId, clientId },
    orderBy: [{ saleOn: "desc" }, { saleNumber: "desc" }, { id: "desc" }],
    include: {
      bills: {
        orderBy: [{ dueOn: "asc" }, { id: "asc" }],
        select: { id: true, dueOn: true, amount: true, status: true, paidOn: true },
      },
    },
  });

  return sales.map((sale) => ({
    saleId: sale.id,
    saleNumber: sale.saleNumber,
    saleOn: sale.saleOn,
    status: sale.status,
    total: sale.total,
    bills: sale.bills,
  }));
}
