import { materializeRecurringEntries } from "@/lib/finance/recurring/materialize";
import { materializeRecurringBills } from "@/lib/finance/bills/materialize";
import { autoCompleteDueAppointments, type AutoCompleteResult } from "@/lib/agenda/autoComplete";
import { clockFor, type BusinessClock } from "@/lib/time/zoned";

// Sincronizacao preguicosa do estado da empresa, antes de qualquer leitura de
// pagina (nunca cron/job). Substitui as chamadas soltas a
// materializeRecurringEntries / materializeRecurringBills /
// autoCompleteDueAppointments que cada page.tsx fazia, cada uma com um
// subconjunto e uma ordem um pouco diferente.
//
// Ordem fixa: (1) lancamentos recorrentes, (2) contas recorrentes, (3) conclusao
// automatica de atendimentos vencidos. E a ordem do dashboard e do caixa, que
// fazem as tres; as demais paginas faziam um subconjunto na mesma ordem relativa.
//
// DECISAO: por opcao, com padrao "tudo". Cada loader declara o que a sua pagina
// le, e o conjunto e exatamente o que a pagina ja sincronizava (nenhum
// comportamento visivel muda):
//   dashboard, caixa ........................ tudo
//   receitas/despesas ....................... entries + appointments
//   contas a pagar/receber .................. bills + appointments
//   vendas, agenda, perfil do cliente ....... so appointments
// Por que nao "sempre tudo" em todas: nao ha diferenca visivel (nenhuma dessas
// paginas le o que as outras materializam), mas cada materializacao reenvia um
// createMany com TODAS as ocorrencias desde o inicio do molde (skipDuplicates) -
// um molde semanal de 2 anos sao ~100 linhas por carga de /agenda sem
// necessidade - e a conclusao automatica tem um orcamento de 3 s. Por que o
// padrao e "tudo": uma pagina nova que chame syncBusinessState(ctx) sem opcoes
// nunca mostra dado velho por esquecer uma das tres; restringir e uma
// otimizacao explicita, nao um esquecimento.
export type SyncScope = {
  // Lancamentos recorrentes (RecurringEntry -> FinancialEntry, ate hoje).
  entries?: boolean;
  // Contas recorrentes (RecurringBill -> Bill PENDING, horizonte de 90 dias).
  bills?: boolean;
  // Conclusao automatica dos atendimentos DAY de dias ja encerrados.
  appointments?: boolean;
};

export type SyncBusinessContext = {
  user: { id: string };
  business: { id: string; timezone: string };
  // Fixa o "agora" (so os testes passam); a pagina usa o relogio real.
  now?: Date;
};

export type SyncResult = {
  // Relogio da empresa usado na sincronizacao; o loader o reaproveita para
  // que "hoje" seja o mesmo na sincronizacao e na leitura.
  clock: BusinessClock;
  entriesCreated: number;
  billsCreated: number;
  // null quando a conclusao automatica nao rodou (scope.appointments === false).
  appointments: AutoCompleteResult | null;
};

export async function syncBusinessState(ctx: SyncBusinessContext, scope: SyncScope = {}): Promise<SyncResult> {
  const { entries = true, bills = true, appointments = true } = scope;
  const { user, business } = ctx;
  const clock = clockFor(business, ctx.now);

  let entriesCreated = 0;
  let billsCreated = 0;
  let appointmentsResult: AutoCompleteResult | null = null;

  if (entries) entriesCreated = (await materializeRecurringEntries(business.id, user.id, clock.now)).created;
  if (bills) billsCreated = (await materializeRecurringBills(business.id, clock)).created;
  if (appointments) appointmentsResult = await autoCompleteDueAppointments(business.id, clock);

  return { clock, entriesCreated, billsCreated, appointments: appointmentsResult };
}
