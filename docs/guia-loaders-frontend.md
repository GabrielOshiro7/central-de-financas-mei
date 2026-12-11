# Guia: trocar os `page.tsx` pelos loaders

Este é o passo 2 da migração combinada no `CLAUDE.md` ("Fronteira backend × frontend" → "Transição"). O passo 1, do backend, está feito: cada página em transição já tem um loader em `src/lib` que faz a sincronização e as queries e devolve um DTO serializável.

## Regra geral

```ts
export default async function Page(props: PageProps<"/dashboard">) {
  const ctx = await requireOnboardedUser();
  const data = await getDashboardPageData(ctx, { searchParams: await props.searchParams });
  if (data.kind === "redirect") redirect(data.location);
  // ...só JSX a partir de `data`
}
```

- O `page.tsx` importa só o loader e o tipo do DTO. Deixa de importar `db`, queries, mutations, `materialize*`, `autoComplete*`, `period` e `zoned`.
- No DTO, dinheiro vem como **string decimal** (o `formatMoney` já aceita string), dia como `YYYY-MM-DD` e instante como string ISO. Não vem nenhum `Decimal` nem `Date`.
- Onde o componente usa `.toNumber()`, `new Date(...)` ou espera um `Decimal`, o tipo precisa ser ajustado: use `Number(...)`, ou `new Date(iso)` só onde precisar de data.
- Redirect, "não encontrado" e estado vazio chegam como campo `kind` do DTO. Quem chama `redirect()` e `notFound()` é o `page.tsx`.
- Rótulos e estilos de apresentação (`*_LABELS`, `HEALTH_*`, cores por status) continuam fora do DTO. O passo 3 move os estilos que ainda estão em `src/lib` para `src/components/<dominio>/`.
- Cada página migrada sai da lista "Transição" do `CLAUDE.md`. Faça um commit por página.

## Página por página

### 1. `/dashboard`

**Loader:** `getDashboardPageData(ctx, { searchParams })`, de `@/lib/dashboard/pageData`. Se `kind === "redirect"`, chame `redirect(data.location)`. O estado vazio é `!data.hasAnyEntriesEver`.

**Componentes que mudam:**
- `TopCategoriesPanel`, `CategoryBreakdownChart`, `BillsForecastPanel` e `CommercialPanel` passam a receber strings no lugar de `Decimal`. No `CategoryBreakdownChart`, `entry.percentage?.toNumber()` vira `Number(entry.percentage)`.
- `HealthBadge` recebe `data.health`.
- `MetricCard`:
  - `value`: `formatMoney(cards.revenue.amount, currency)` quando `amount !== null`; senão, `null`.
  - Variação: `cards.x.variation`. O `favorableDirection: "down"` das despesas e a descrição "vs período anterior" continuam no page.
- `AlertsPanel` e `InsightsSummaryPanel` recebem `data.alerts` e `data.insights` direto. Os insights agora vêm com os 7 campos de `InsightCardData`, sem a linha inteira do Prisma.

### 2. `/caixa`

**Loader:** `getCaixaPageData(ctx, { searchParams })`, de `@/lib/finance/cash/pageData`. Se `kind === "empty"`, mostre o `CashEmptyState`.

**Componentes:**
- `CashBalanceCard` recebe `cash`, com `balance` como string.
- `CashForecastNote` recebe `forecast`.
- `TrendMiniChart` recebe `trendPoints`.

### 3. `/vendas`

**Loader:** `getVendasPageData(ctx, { searchParams })`, de `@/lib/sales/pageData`. Se `kind === "redirect"`, chame `redirect(data.location)`.

**Cards:** `formatMoney(summary.totalRevenue, currency)` e os outros da mesma forma. O card "A receber" é montado assim:
- valor: `openAmount`;
- `note`: `` `${formatMoney(overdueAmount, currency)} atrasado` ``;
- `attention`: `hasOverdue`.

**Componentes:**
- `SalePaymentFilter` recebe `paymentCounts`.
- `SaleTable` recebe `rows` e `emptyMessage ?? undefined`. As linhas têm o formato de `SaleRow`, mais o campo `saleDay`.

### 4. `/agenda`

**Loader:** `getAgendaPageData(ctx, { searchParams })`, de `@/lib/agenda/pageData`. O page só escolhe o JSX por `data.content.view`: `"day"`, `"month"` ou `"calendar"`.

**Já vêm prontos:** `tabHrefs`, `monthLabel`, `todayKey`, `revenueCategories` e `defaultCategoryId`.

**Navegação:** os campos de dia (`previousDayKey`, `nextDayKey`) e de mês (`previousMonth`, `nextMonth`) são chaves. O page monta os links: `/agenda?view=day&day=...` e `/agenda?view=month&month=...`.

**Para montar um `AppointmentListItem` a partir do `AgendaItem`:**
- `amountLabel`: `formatMoney(item.amount, currency)`.
- `receivedLabel`: `item.received ? formatMoney(item.received, currency) : null`.
- `startAt` e `endAt` são ISO. Use `new Date(...)`, ou faça o componente aceitar ISO.
- `completeItems[].unitPrice`: `Number(...)`.
- Totais: vêm como `{ count, amount }`, com `amountLabel = formatMoney(amount, currency)`.

A lógica de `tabButtonClass` continua no page.

### 5. `/clientes/[id]`

**Loader:** `getClientProfilePageData(ctx, { id: (await props.params).id })`, de `@/lib/clients/pageData`. Se `kind === "not_found"`, chame `notFound()`.

**Rótulos:** continuam nos `*_LABELS`:
- `CLIENT_TYPE_LABELS[client.clientType]`;
- `SALE_STATUS_LABELS[history[].status]`;
- `BILL_DISPLAY_STATUS_LABELS.RECEIVABLE[bill.displayStatus]`.

**Já vêm formatados:** `whenLabel`, `saleDateDisplay`, `dueDateDisplay` e `lastPurchaseDisplay`.

**Endereço:** é montado no page com `[addressLine, city, state, country].filter(Boolean).join(", ")`.

**Documento do cliente:** chega já decifrado (`client.document`). Ele é guardado cifrado no banco, e a busca da lista de clientes passou a achar só o número completo, com ou sem pontuação. Se algum texto de ajuda ou placeholder prometer busca por parte do CPF/CNPJ, é preciso ajustar.

### 6. `TransactionListPage` (receitas e despesas)

**Loader:** `getTransactionListPageData(ctx, { type, searchParams })`, de `@/lib/finance/pageData`.

**Componentes:**
- `TransactionFilters` recebe `categories`. O formato aceita o campo a mais `type`.
- `NewTransactionButton` recebe `label = newEntryLabel`, `categories`, `currency` e `todayKey`.
- `TransactionTable` recebe `rows`, no formato de `TransactionRow`.

### 7. `BillListPage` (contas a pagar e a receber)

**Loader:** `getBillListPageData(ctx, { direction, searchParams })`, de `@/lib/finance/bills/pageData`.

**Componentes:**
- `BillSummaryCards` recebe `summary`, com valores em string.
- `BillFiltersBar` e `BillTable` recebem `categories`.
- `BillTable` recebe `rows`.
- `RecurringBillTable` recebe `recurringRows`.
- `NewBillButton` recebe `todayKey`.

## Diferenças de comportamento que você herda

- **Dashboard e vendas:** antes sincronizavam e depois redirecionavam; o loader redireciona primeiro. Na tela não muda nada, porque a página de destino sincroniza ao carregar.
- **`/clientes/[id]` com id inexistente:** não sincroniza nada. Antes também era assim.

## Verificação

Os testes dos loaders ficam em `tests/integration/pageData/`. Depois de trocar uma página, rode o E2E dela, por exemplo `npx playwright test tests/e2e/dashboard.spec.ts`.
