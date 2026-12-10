import { test, expect, type Page } from "@playwright/test";
import { PrismaClient, Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { gotoHydrated } from "./helpers/hydration";
import { fillMoney } from "./helpers/money";
import { assertTestDatabase, loadTestEnv } from "../testEnv";
import { clientDialog, openByOldUrl, popup, stepCounter } from "./helpers/newAppointment";

// Tecla Enter nos formularios: avanca para o proximo campo e, no ULTIMO campo, envia uma vez.
// Ver src/lib/forms/enterNavigation.ts (o envio unico, por rota, esta em enterSubmit.spec.ts).
loadTestEnv();
assertTestDatabase();
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const { Decimal } = Prisma;

const PASSWORD = "SenhaValida123";

function uniqueEmail(prefix = "enter") {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}@example.com`;
}

async function register(page: Page, name: string, email: string) {
  await gotoHydrated(page, "/register");
  await page.getByLabel("Nome").fill(name);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirmar senha").fill(PASSWORD);
  await page.getByLabel(/li e aceito/i).check();
  await page.getByRole("button", { name: "Criar conta" }).click();
}

async function completeOnboarding(page: Page, name: string) {
  await page.getByRole("button", { name: "Loja", exact: true }).click();
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: "Venda de produtos", exact: true }).click();
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByLabel("Nome da empresa").fill(name);
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: "1 a 3 anos", exact: true }).click();
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByLabel("Número de pessoas").fill("2");
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: /BRL/ }).click();
  await fillMoney(page.getByLabel("Valor médio mensal"), "5000");
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: "Ir para o dashboard" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

async function setupBusiness(page: Page, prefix: string) {
  const email = uniqueEmail(prefix);
  await register(page, "Dono Enter E2E", email);
  await completeOnboarding(page, "Empresa Enter E2E");
  const user = await prisma.user.findUniqueOrThrow({ where: { email }, include: { business: true } });
  return { email, businessId: user.business!.id };
}

test.describe("Enter nos formulários", () => {
  test("a) Login: Enter no e-mail vai à senha; Enter na senha (último campo) entra", async ({ page, context }) => {
    test.setTimeout(90_000);
    const { email } = await setupBusiness(page, "enter-login");
    await context.clearCookies();

    await gotoHydrated(page, "/login");
    await page.getByLabel("E-mail").fill(email);
    await page.getByLabel("E-mail").press("Enter");
    await expect(page.getByLabel("Senha", { exact: true })).toBeFocused();
    await expect(page.locator('p[role="alert"]')).toHaveCount(0); // nada foi enviado
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("Senha", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Senha", { exact: true }).press("Enter"); // pula "Lembrar de mim": a senha e o ultimo campo
    await expect(page).toHaveURL(/\/dashboard/); // um unico Enter entra
  });

  test("b) Cadastro: Enter percorre os campos; no último (Confirmar senha) envia, e o aceite dos Termos continua obrigatório", async ({ page }) => {
    await gotoHydrated(page, "/register");
    await page.getByLabel("Nome").fill("Fulano Enter");
    await page.getByLabel("Nome").press("Enter");
    await expect(page.getByLabel("E-mail")).toBeFocused();
    await page.getByLabel("E-mail").fill(uniqueEmail("enter-register"));
    await page.getByLabel("E-mail").press("Enter");
    await expect(page.getByLabel("Senha", { exact: true })).toBeFocused();
    await page.getByLabel("Senha", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Senha", { exact: true }).press("Enter");
    await expect(page.getByLabel("Confirmar senha")).toBeFocused();
    await page.getByLabel("Confirmar senha").fill(PASSWORD);
    // A caixa de aceite dos Termos NAO entra na navegacao por Enter (fica acessivel por Tab/clique). O Enter em
    // "Confirmar senha" (ultimo campo) envia; sem o aceite obrigatorio, so mostra o erro.
    await page.getByLabel("Confirmar senha").press("Enter");
    await expect(page.locator('p[role="alert"]')).toContainText("aceite os Termos de Serviço");
    await expect(page).toHaveURL(/\/register/);
    await page.getByLabel(/li e aceito/i).check();
    await page.getByLabel("Confirmar senha").press("Enter");
    await expect(page).toHaveURL(/\/onboarding/);
  });

  test("c) Novo agendamento (popup): Enter na busca seleciona o cliente e vai ao WhatsApp; Enter no último campo de cada passo avança; Enter na Observação quebra linha; Enter no último campo do Pagamento salva", async ({ page }) => {
    test.setTimeout(90_000);
    const { businessId } = await setupBusiness(page, "enter-agenda");
    await prisma.client.create({ data: { businessId, name: "Maria Enter E2E", whatsapp: "090-1111-2222" } });
    await prisma.client.create({ data: { businessId, name: "Joana Enter E2E" } });
    await prisma.product.create({ data: { businessId, name: "Corte Enter E2E", type: "SERVICO", defaultPrice: new Decimal(80) } });

    await openByOldUrl(page);
    await expect(stepCounter(page)).toHaveText("1/3");
    const search = page.getByRole("combobox", { name: "Buscar cliente" });
    await search.fill("mar");
    await expect(search).toHaveAttribute("aria-expanded", "true");
    const listbox = page.getByRole("listbox");
    await expect(listbox.getByRole("option")).toHaveCount(1); // so a Maria
    await expect(listbox.getByRole("option", { name: "Maria Enter E2E" })).toHaveAttribute("aria-selected", "true");

    // Enter escolhe o cliente (comportamento do picker) e o foco vai para o WhatsApp, ja preenchido com o do cadastro.
    await search.press("Enter");
    await expect(popup(page).getByText("Maria Enter E2E")).toBeVisible();
    await expect(page.getByRole("button", { name: "Trocar" })).toBeVisible();
    await expect(page.getByLabel("País do WhatsApp")).toBeFocused();
    await page.getByLabel("País do WhatsApp").press("Enter"); // o select navega como os outros selects: segue para o numero
    await expect(page.getByLabel("WhatsApp (opcional)")).toBeFocused();
    await expect(page.getByLabel("WhatsApp (opcional)")).toHaveValue("090-1111-2222");
    await expect(stepCounter(page)).toHaveText("1/3"); // escolher nao avanca
    expect(await prisma.appointment.count({ where: { businessId } })).toBe(0);

    // Enter no ultimo campo do passo 1 (WhatsApp) avanca para Servicos, com o foco no primeiro campo do passo.
    await page.getByLabel("WhatsApp (opcional)").press("Enter");
    await expect(stepCounter(page)).toHaveText("2/3");
    await expect(page.getByLabel("Adicionar serviço")).toBeFocused();

    // Servico com valor: 4 passos. Enter no ultimo campo (valor unitario) avanca para a Data.
    await page.getByLabel("Adicionar serviço").selectOption({ label: "Corte Enter E2E" });
    await expect(stepCounter(page)).toHaveText("2/4");
    await page.getByLabel("Valor unitário").press("Enter");
    await expect(stepCounter(page)).toHaveText("3/4");
    await expect(page.getByLabel("Data do atendimento")).toBeFocused();

    // Enter na Data vai para a Observacao (nao avanca); na Observacao, quebra a linha (decisao do projeto).
    await page.getByLabel("Data do atendimento").press("Enter");
    const notes = page.getByLabel("Observação (opcional)");
    await expect(notes).toBeFocused();
    await notes.pressSequentially("linha 1");
    await notes.press("Enter");
    await notes.pressSequentially("linha 2");
    await expect(notes).toHaveValue("linha 1\nlinha 2");
    await expect(stepCounter(page)).toHaveText("3/4");
    expect(await prisma.appointment.count({ where: { businessId } })).toBe(0);

    // O avanco e pelo botao Proximo. No passo 4 (Pagamento), Enter no ultimo campo salva.
    await popup(page).getByRole("button", { name: "Próximo" }).click();
    await expect(stepCounter(page)).toHaveText("4/4");
    await page.getByLabel("Meio de pagamento (opcional)").focus();
    await page.getByLabel("Meio de pagamento (opcional)").press("Enter");
    await expect(popup(page)).toHaveCount(0);
    expect(await prisma.appointment.count({ where: { businessId } })).toBe(1);
  });

  test("c2) Busca de cliente: setas mudam o destaque, Esc fecha a lista, sem resultado o Enter não faz nada", async ({ page }) => {
    test.setTimeout(90_000);
    const { businessId } = await setupBusiness(page, "enter-combo");
    await prisma.client.createMany({
      data: [
        { businessId, name: "Ana Souza Enter" },
        { businessId, name: "Ana Paula Enter" },
      ],
    });

    await openByOldUrl(page);
    const search = page.getByRole("combobox", { name: "Buscar cliente" });
    await search.fill("ana");
    const options = page.getByRole("listbox").getByRole("option");
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await search.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(search).toHaveAttribute("aria-activedescendant", (await options.nth(1).getAttribute("id"))!);

    await search.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(search).toHaveAttribute("aria-expanded", "false");

    await search.fill("zzz");
    await search.press("Enter");
    await expect(search).toBeFocused(); // sem resultado: nada acontece
    await expect(page.getByRole("button", { name: "Trocar" })).toHaveCount(0);
    await expect(stepCounter(page)).toHaveText("1/3"); // Enter com texto e sem resultado: nao avanca
  });

  test("d) Criar novo cliente (pop-up): Enter só navega nele; salvar cria o cliente e NÃO envia o agendamento; o mini-formulário de serviço confirma com Enter", async ({ page }) => {
    test.setTimeout(90_000);
    const { businessId } = await setupBusiness(page, "enter-mini");
    await prisma.product.create({ data: { businessId, name: "Corte Mini E2E", type: "SERVICO", defaultPrice: new Decimal(50) } });

    await openByOldUrl(page);
    await page.getByRole("button", { name: "+ Criar novo cliente" }).click();
    const dialog = clientDialog(page);
    await expect(dialog.getByLabel("Nome", { exact: true })).toBeFocused(); // pop-up abre com o foco no Nome
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Mini E2E");
    await dialog.getByLabel("Nome", { exact: true }).press("Enter");
    await expect(dialog.getByLabel("Nome fantasia (opcional)")).toBeFocused(); // Enter so navega
    expect(await prisma.client.count({ where: { businessId, name: "Cliente Mini E2E" } })).toBe(0);
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);

    await expect(page.getByText("Cliente Mini E2E")).toBeVisible();
    await expect(page.getByRole("button", { name: "Trocar" })).toBeVisible();
    await expect(page.getByLabel("País do WhatsApp")).toBeFocused();
    expect(await prisma.client.count({ where: { businessId, name: "Cliente Mini E2E" } })).toBe(1);
    expect(await prisma.appointment.count({ where: { businessId } })).toBe(0);
    await expect(popup(page)).toBeVisible();

    // Passo 2. Mini-formulario de servico: Enter no nome vai ao preco; Enter no preco cria o servico.
    await page.getByLabel("País do WhatsApp").press("Enter"); // segue para o numero
    await page.getByLabel("WhatsApp (opcional)").press("Enter"); // ultimo campo do passo 1: avanca
    await page.getByRole("button", { name: "Criar novo serviço" }).click();
    await page.getByLabel("Nome do serviço").fill("Escova Mini E2E");
    await page.getByLabel("Nome do serviço").press("Enter");
    await expect(page.getByLabel("Preço (opcional)")).toBeFocused();
    await fillMoney(page.getByLabel("Preço (opcional)"), "30");
    await page.getByLabel("Preço (opcional)").press("Enter");
    await expect(page.getByLabel("Valor unitário")).toBeVisible();
    expect(await prisma.product.count({ where: { businessId, name: "Escova Mini E2E" } })).toBe(1);
    expect(await prisma.appointment.count({ where: { businessId } })).toBe(0);
    await expect(popup(page)).toBeVisible();
  });

  test("e) Modal Nova receita: Enter avança e não salva; Observação aceita quebra de linha", async ({ page }) => {
    test.setTimeout(90_000);
    const { businessId } = await setupBusiness(page, "enter-modal");

    await gotoHydrated(page, "/financeiro/receitas");
    await page.getByRole("button", { name: "Nova receita" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Data").focus();
    await dialog.getByLabel("Data").press("Enter");
    await expect(dialog.getByLabel("Descrição")).toBeFocused();
    await dialog.getByLabel("Descrição").fill("Receita via Enter");
    await dialog.getByLabel("Descrição").press("Enter");
    await expect(dialog.getByLabel("Categoria")).toBeFocused();
    await dialog.getByLabel("Categoria").press("Enter");
    await expect(dialog.getByLabel("Valor")).toBeFocused();
    await fillMoney(dialog.getByLabel("Valor"), "120");
    await dialog.getByLabel("Valor").press("Enter"); // pula "Recorrente"
    const notes = dialog.getByLabel("Observação (opcional)");
    await expect(notes).toBeFocused();

    await notes.pressSequentially("linha 1");
    await notes.press("Enter");
    await notes.pressSequentially("linha 2");
    await expect(notes).toHaveValue("linha 1\nlinha 2");

    await page.waitForTimeout(500);
    await expect(dialog).toBeVisible(); // nada foi salvo
    expect(await prisma.financialEntry.count({ where: { businessId } })).toBe(0);
  });

  test("f) IME: Enter com isComposing (ou keyCode 229) não move o foco", async ({ page }) => {
    await gotoHydrated(page, "/login");
    await page.getByLabel("E-mail").focus();
    await page.evaluate(() => {
      const email = document.getElementById("email")!;
      email.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
      email.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }));
    });
    await expect(page.getByLabel("E-mail")).toBeFocused();

    // Fora da composicao, o mesmo Enter navega.
    await page.getByLabel("E-mail").press("Enter");
    await expect(page.getByLabel("Senha", { exact: true })).toBeFocused();
  });
});

test.afterAll(async () => {
  await prisma.$disconnect();
});
