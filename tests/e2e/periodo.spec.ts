import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { settleAnimations } from "./helpers/axe";
import { gotoHydrated } from "./helpers/hydration";
import { createOnboardedUser, newTestPrisma } from "./helpers/session";
import { businessToday } from "./helpers/businessDate";
import { assertTestDatabase, loadTestEnv } from "../testEnv";
import { addMonthsClamped, dateKeyToDbDate, lastDayOfMonth, parseDateKey } from "../../src/lib/time/zoned";

// Filtro "Periodo": as mesmas opcoes (rotulos, ordem, padrao) em Dashboard, Receitas, Despesas e Vendas, vindas de uma
// unica fonte; o Caixa tem a lista propria declarada na mesma fonte. Cada pagina mantem a sua conversao em datas: nas
// listas, "Este mes"/"Este ano" cobrem o mes/ano INTEIRO (inclusive datas futuras).
loadTestEnv();
assertTestDatabase();
const prisma = newTestPrisma();

const STANDARD = ["Este mês", "Mês passado", "Últimos 3 meses", "Este ano", "Ano passado", "Personalizado"];
const CASH = ["Últimos 3 meses", "Últimos 6 meses", "Este ano", "Ano passado", "Personalizado"];

// --- datas do cenario (no fuso da empresa de teste) ----------------------------------------------------------------
const today = businessToday();
const { year, month } = parseDateKey(today);
const key = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const midMonthsAgo = (months: number) => `${addMonthsClamped(key(year, month, 15), -months).slice(0, 8)}15`;
const DATES = {
  hoje: today,
  fimDoMes: key(year, month, lastDayOfMonth(year, month)), // pode ser futura: continua em "Este mes"
  mesPassado: midMonthsAgo(1),
  doisMeses: midMonthsAgo(2),
  quatroMeses: midMonthsAgo(4),
  anoPassado: key(year - 1, 6, 15),
};
type Tag = keyof typeof DATES;
const TAGS = Object.keys(DATES) as Tag[];

// Quais lancamentos/vendas cada opcao deve mostrar - calculado aqui por mes/ano, sem usar o codigo do app.
const monthIndex = (dateKey: string) => parseDateKey(dateKey).year * 12 + parseDateKey(dateKey).month - 1;
const EXPECT: Record<string, (dateKey: string) => boolean> = {
  THIS_MONTH: (d) => monthIndex(d) === monthIndex(today),
  LAST_MONTH: (d) => monthIndex(today) - monthIndex(d) === 1,
  LAST_3_MONTHS: (d) => monthIndex(today) - monthIndex(d) >= 0 && monthIndex(today) - monthIndex(d) <= 2,
  THIS_YEAR: (d) => parseDateKey(d).year === year,
  LAST_YEAR: (d) => parseDateKey(d).year === year - 1,
};
const expected = (period: string) => TAGS.filter((tag) => EXPECT[period](DATES[tag])).sort();

const revenueName = (tag: Tag) => `Receita PER ${tag}`;
const expenseName = (tag: Tag) => `Despesa PER ${tag}`;
const saleClient = (tag: Tag) => `Cliente PER ${tag}`;

let user: Awaited<ReturnType<typeof createOnboardedUser>>;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL!;
  user = await createOnboardedUser(prisma, "periodo");
  const business = await prisma.business.update({ where: { userId: user.userId }, data: { currency: "BRL" } });
  const revenue = await prisma.category.findFirstOrThrow({ where: { businessId: null, type: "REVENUE", name: "Venda de serviços" } });
  const expense = await prisma.category.findFirstOrThrow({ where: { businessId: null, type: "EXPENSE" } });
  for (const tag of TAGS) {
    const common = { businessId: business.id, userId: user.userId, amount: "10", occurredOn: dateKeyToDbDate(DATES[tag]) };
    await prisma.financialEntry.create({ data: { ...common, type: "REVENUE", categoryId: revenue.id, description: revenueName(tag) } });
    await prisma.financialEntry.create({ data: { ...common, type: "EXPENSE", categoryId: expense.id, description: expenseName(tag) } });
  }
  // Vendas pela API (cria itens e parcelas como a tela), uma por data.
  const context = await browser.newContext();
  await user.signIn(context, baseURL);
  for (const tag of TAGS) {
    const client = await prisma.client.create({ data: { businessId: business.id, name: saleClient(tag) } });
    const response = await context.request.post(`${baseURL}/api/vendas`, {
      headers: { Origin: baseURL },
      data: {
        clientRequestId: `periodo-${tag}-${Date.now()}`, status: "CONFIRMED", clientId: client.id, categoryId: revenue.id, saleDate: DATES[tag],
        items: [{ description: "Item periodo", quantity: 1, unitPrice: 50 }], paymentMethod: "PIX", installments: [{ dueDate: DATES[tag], amount: 50 }],
      },
    });
    expect(response.status(), `venda ${tag}: ${await response.text()}`).toBeLessThan(300);
  }
  await context.close();
});

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: "cookie-notice", value: "1", url: baseURL! }]);
  await user.signIn(context, baseURL!);
});

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: user.userId } });
  await prisma.$disconnect();
});

const LISTS = [
  { path: "/financeiro/receitas", select: "#filter-period", name: revenueName },
  { path: "/financeiro/despesas", select: "#filter-period", name: expenseName },
  { path: "/vendas", select: "#sale-period", name: saleClient },
] as const;

// As marcas (datas do cenario) que a tabela mostra agora.
async function shown(page: Page, name: (tag: Tag) => string): Promise<Tag[]> {
  const rows = (await page.getByRole("row").allInnerTexts()).join("\n");
  return TAGS.filter((tag) => rows.includes(name(tag))).sort();
}

const optionTexts = (page: Page, selector: string) => page.locator(`${selector} option`).allTextContents();

// Unica mensagem ignorada: o aviso do React em DESENVOLVIMENTO (o servidor de teste e o `next dev`) quando a medicao de
// desempenho dos Server Components (performance.measure, cujo nome o React prefixa com um espaco de largura zero)
// recebe um tempo negativo: o tempo vem do relogio do servidor convertido para o do navegador, e numa navegacao muito
// rapida o fim da renderizacao do servidor cai antes da origem do tempo da pagina. Nao e erro do app e nao existe em
// producao. A mensagem e comparada por inteiro (so o nome do componente varia): qualquer outra continua sendo erro.
const REACT_DEV_NEGATIVE_TIMESTAMP = /^Failed to execute 'measure' on 'Performance': '\u200b?[\w$.]+(?: \[\w+\])?' cannot have a negative time stamp\.$/;

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  const record = (text: string) => {
    if (!REACT_DEV_NEGATIVE_TIMESTAMP.test(text)) errors.push(text.slice(0, 200));
  };
  page.on("pageerror", (error) => record(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") record(message.text());
  });
  return errors;
}

test.describe("mesmas opcoes em todas as paginas", () => {
  test("Receitas, Despesas e Vendas mostram exatamente as opcoes do Dashboard, com o mesmo padrao", async ({ page }) => {
    await gotoHydrated(page, "/dashboard");
    const dashboard = await optionTexts(page, "#dashboard-period");
    expect(dashboard).toEqual(STANDARD);
    await expect(page.locator("#dashboard-period")).toHaveValue("THIS_MONTH");
    for (const list of LISTS) {
      await gotoHydrated(page, list.path);
      expect(await optionTexts(page, list.select), list.path).toEqual(dashboard);
      await expect(page.locator(list.select), list.path).toHaveValue("THIS_MONTH");
    }
  });

  test("Caixa: a lista propria (mesma fonte), com 'Ultimos 6 meses' por padrao", async ({ page }) => {
    await gotoHydrated(page, "/caixa");
    expect(await optionTexts(page, "#cash-period")).toEqual(CASH);
    await expect(page.locator("#cash-period")).toHaveValue("LAST_6_MONTHS");
  });
});

test.describe("trocar a opcao filtra os dados certos", () => {
  for (const list of LISTS) {
    test(`${list.path}: cada opcao mostra so as datas dela; Personalizado filtra pelo intervalo`, async ({ page }) => {
      test.setTimeout(90_000);
      await gotoHydrated(page, list.path);
      await expect.poll(() => shown(page, list.name)).toEqual(expected("THIS_MONTH"));
      for (const period of ["LAST_MONTH", "LAST_3_MONTHS", "THIS_YEAR", "LAST_YEAR", "THIS_MONTH"]) {
        await page.locator(list.select).selectOption(period);
        await expect.poll(() => shown(page, list.name), period).toEqual(expected(period));
      }
      // Personalizado: De/Ate aparecem; um unico dia (inclusive nas duas pontas).
      await page.locator(list.select).selectOption("CUSTOM");
      await page.getByLabel("De", { exact: true }).fill(DATES.doisMeses);
      await page.getByLabel("Até", { exact: true }).fill(DATES.doisMeses);
      await expect.poll(() => shown(page, list.name)).toEqual(["doisMeses"]);
      await page.getByLabel("Até", { exact: true }).fill(DATES.mesPassado);
      await expect.poll(() => shown(page, list.name)).toEqual(["doisMeses", "mesPassado"]);
      // Inicio depois do fim: o intervalo nao vale e a lista volta ao padrao (o seletor continua em Personalizado).
      await gotoHydrated(page, `${list.path}?period=CUSTOM&start=${DATES.mesPassado}&end=${DATES.doisMeses}`);
      await expect(page.locator(list.select)).toHaveValue("CUSTOM");
      await expect.poll(() => shown(page, list.name)).toEqual(expected("THIS_MONTH"));
    });
  }

  test("Caixa: a opcao recorta os meses do grafico", async ({ page }) => {
    const points = page.locator('svg circle[role="button"]');
    await gotoHydrated(page, "/caixa");
    await expect(points).toHaveCount(6);
    await page.locator("#cash-period").selectOption("LAST_3_MONTHS");
    await expect(points).toHaveCount(3);
    await page.locator("#cash-period").selectOption("THIS_YEAR");
    await expect(points).toHaveCount(month);
    await page.locator("#cash-period").selectOption("LAST_YEAR");
    await expect(points).toHaveCount(7); // a serie comeca no 1o lancamento (junho do ano passado)
    await page.locator("#cash-period").selectOption("LAST_6_MONTHS");
    await expect(points).toHaveCount(6);
  });
});

test.describe("datas futuras continuam na lista", () => {
  test("lancamento e venda datados no fim do mes aparecem em 'Este mês' (Receitas, Despesas e Vendas)", async ({ page }) => {
    for (const list of LISTS) {
      await gotoHydrated(page, list.path);
      await expect(page.locator(list.select)).toHaveValue("THIS_MONTH");
      await expect(page.getByRole("row").filter({ hasText: list.name("fimDoMes") }), list.path).toHaveCount(1);
    }
  });
});

test.describe("link salvo com periodo antigo ou desconhecido", () => {
  test("abre no padrao da pagina, no servidor e no seletor, sem erro", async ({ page }) => {
    test.setTimeout(90_000);
    const errors = watchErrors(page);
    for (const list of LISTS) {
      for (const old of ["TODAY", "LAST_7_DAYS", "LAST_6_MONTHS", "qualquer-coisa"]) {
        await gotoHydrated(page, `${list.path}?period=${old}`);
        await expect(page.locator(list.select), `${list.path} ${old}`).toHaveValue("THIS_MONTH");
        await expect.poll(() => shown(page, list.name), `${list.path} ${old}`).toEqual(expected("THIS_MONTH"));
      }
    }
    for (const old of ["TODAY", "THIS_MONTH", "LAST_90_DAYS", "qualquer-coisa"]) {
      await gotoHydrated(page, `/caixa?period=${old}`);
      await expect(page.locator("#cash-period"), old).toHaveValue("LAST_6_MONTHS");
      await expect(page.locator('svg circle[role="button"]'), old).toHaveCount(6);
    }
    await gotoHydrated(page, "/dashboard?period=LAST_30_DAYS");
    await expect(page.locator("#dashboard-period")).toHaveValue("THIS_MONTH");
    expect(errors).toEqual([]);
  });
});

test.describe("acessibilidade", () => {
  async function scan(page: Page, label: string) {
    await settleAnimations(page);
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect.soft(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 100)}`).join(" | ")}`), label).toEqual([]);
  }

  async function theme(context: BrowserContext, baseURL: string, value: string) {
    await context.addCookies([{ name: "theme", value, url: baseURL }]);
  }

  for (const value of ["light", "dark"]) {
    test(`axe 0 violações nas páginas com período, inclusive com o Personalizado aberto — tema ${value}`, async ({ page, context, baseURL }) => {
      test.setTimeout(150_000);
      await theme(context, baseURL!, value);
      for (const path of ["/dashboard", "/caixa", ...LISTS.map((list) => list.path)]) {
        await gotoHydrated(page, path);
        await scan(page, `${path} (${value})`);
      }
      for (const list of LISTS) {
        await gotoHydrated(page, `${list.path}?period=CUSTOM&start=${DATES.doisMeses}&end=${DATES.hoje}`);
        await expect(page.getByLabel("De", { exact: true })).toBeVisible();
        await scan(page, `${list.path} personalizado (${value})`);
      }
    });
  }
});
