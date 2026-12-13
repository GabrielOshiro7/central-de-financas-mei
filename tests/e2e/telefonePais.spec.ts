import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { settleAnimations } from "./helpers/axe";
import { gotoHydrated } from "./helpers/hydration";
import { createOnboardedUser, newTestPrisma } from "./helpers/session";
import { businessToday } from "./helpers/businessDate";
import { clientDialog, next, openFromAgenda, popup, save } from "./helpers/newAppointment";
import { assertTestDatabase, loadTestEnv } from "../testEnv";

// Telefone/WhatsApp do cliente com PAIS: select de pais (usados por ultimo no topo) + numero com mascara; o valor e salvo com
// o codigo do pais ("+55 11 91234 5678"), entao o atalho WhatsApp do cartao da Agenda sempre funciona (empresa JP, cliente BR).
loadTestEnv();
assertTestDatabase();
const prisma = newTestPrisma();

let seed: { userId: string; businessId: string };

test.beforeEach(async ({ context, baseURL }) => {
  const user = await createOnboardedUser(prisma, "telpais");
  const business = await prisma.business.findUniqueOrThrow({ where: { userId: user.userId } });
  expect(business.country).toBe("JP"); // empresa no Japao: o cliente brasileiro precisa do codigo +55
  seed = { userId: user.userId, businessId: business.id };
  await context.addCookies([{ name: "cookie-notice", value: "1", url: baseURL! }]);
  await user.signIn(context, baseURL!);
});

test.afterEach(async () => {
  await prisma.user.deleteMany({ where: { id: seed.userId } });
});

test.afterAll(async () => {
  await prisma.$disconnect();
});

async function openNewClient(page: Page): Promise<Locator> {
  await gotoHydrated(page, "/clientes");
  await page.getByRole("button", { name: "Novo cliente", exact: true }).first().click();
  const dialog = clientDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

const editDialog = (page: Page): Locator => page.getByRole("dialog", { name: "Editar cliente" });
const countrySelect = (dialog: Locator, which: "WhatsApp" | "telefone") => dialog.getByLabel(`País do ${which}`);
const numberField = (dialog: Locator, which: "WhatsApp" | "Telefone") => dialog.getByLabel(`${which} (opcional)`);
const clientByName = (name: string) => prisma.client.findFirst({ where: { businessId: seed.businessId, name } });

async function scanAxe(page: Page, label: string) {
  await settleAnimations(page);
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 120)}`).join(" | ")}`), label).toEqual([]);
}

test.describe("fluxo completo: cliente brasileiro numa empresa do Japao", () => {
  test("cadastra com Brasil, agenda e o cartao tem o link wa.me/5511912345678; o cadastro mostra 'Brasil +55' no topo dos recentes", async ({ page }) => {
    test.setTimeout(120_000);
    // 1) Cadastro: escolhe o pais e digita so o numero; a mascara aparece.
    const dialog = await openNewClient(page);
    await expect(countrySelect(dialog, "WhatsApp")).toHaveValue("JP"); // sem numeros com +: o pais da empresa
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Brasil Tel");
    await countrySelect(dialog, "WhatsApp").selectOption("BR");
    await numberField(dialog, "WhatsApp").fill("11912345678");
    await expect(numberField(dialog, "WhatsApp")).toHaveValue("(11) 91234-5678");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);
    const saved = await clientByName("Cliente Brasil Tel");
    expect(saved?.whatsapp).toBe("+55 11 91234 5678"); // salvo com o codigo do pais
    expect(saved?.phone).toBeNull();

    // 2) Agendamento para ele (empresa JP): o cartao tem o numero e o link do WhatsApp com o codigo do Brasil.
    await openFromAgenda(page);
    await page.getByRole("combobox", { name: "Buscar cliente" }).fill("Brasil Tel");
    await page.getByRole("option", { name: "Cliente Brasil Tel" }).click();
    // 4) O popup tem o MESMO campo: pais Brasil e o numero com a mascara.
    await expect(countrySelect(popup(page), "WhatsApp")).toHaveValue("BR");
    await expect(numberField(popup(page), "WhatsApp")).toHaveValue("(11) 91234-5678");
    await next(page);
    await next(page);
    await save(page);
    await expect(popup(page)).toHaveCount(0);
    const card = page.getByTestId("appointment-row").filter({ hasText: "Cliente Brasil Tel" });
    await expect(card.getByTestId("appointment-contact")).toContainText("+55 11 91234 5678");
    await expect(card.getByRole("link", { name: "Abrir WhatsApp de Cliente Brasil Tel" })).toHaveAttribute("href", "https://wa.me/5511912345678");
    await expect(card.getByRole("link", { name: "Ligar para Cliente Brasil Tel" })).toHaveAttribute("href", "tel:+5511912345678");

    // 3) Cadastro de novo: "Brasil +55" no topo de "Usados recentemente" e selecionado.
    const again = await openNewClient(page);
    const select = countrySelect(again, "WhatsApp");
    await expect(select).toHaveValue("BR");
    const firstRecent = select.locator('optgroup[label="Usados recentemente"] option').first();
    await expect(firstRecent).toHaveText("Brasil +55");
    await expect(select.locator('optgroup[label="Todos os países"] option')).not.toHaveCount(0);
    await expect(select.locator('optgroup[label="Todos os países"] option', { hasText: "Japão +81" })).toHaveCount(1);
    await again.getByRole("button", { name: "Cancelar" }).click();

    // Editar o cliente: o pais do numero salvo vem selecionado, com a mascara.
    await gotoHydrated(page, "/clientes");
    await page.getByRole("row", { name: /Cliente Brasil Tel/ }).getByRole("button", { name: "Editar" }).click();
    const edit = editDialog(page);
    await expect(countrySelect(edit, "WhatsApp")).toHaveValue("BR");
    await expect(numberField(edit, "WhatsApp")).toHaveValue("(11) 91234-5678");
    // Abrir e salvar sem mexer no telefone mantem o valor como esta.
    await edit.getByLabel("Nome", { exact: true }).fill("Cliente Brasil Tel Editado");
    await edit.getByRole("button", { name: "Salvar" }).click();
    await expect(edit).toHaveCount(0);
    expect((await clientByName("Cliente Brasil Tel Editado"))?.whatsapp).toBe("+55 11 91234 5678");
  });

  test("cliente antigo (sem +): nao e reescrito ao editar outro campo; aparece formatado para o pais da empresa", async ({ page }) => {
    await prisma.client.create({ data: { businessId: seed.businessId, name: "Cliente Antigo Tel", whatsapp: "09012345678", phone: "0312345678" } });
    await gotoHydrated(page, "/clientes");
    await page.getByRole("row", { name: /Cliente Antigo Tel/ }).getByRole("button", { name: "Editar" }).click();
    const dialog = editDialog(page);
    await expect(countrySelect(dialog, "WhatsApp")).toHaveValue("JP");
    await expect(numberField(dialog, "WhatsApp")).toHaveValue("090-1234-5678"); // so a exibicao e formatada
    await expect(numberField(dialog, "Telefone")).toHaveValue("03-1234-5678");
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Antigo Tel Editado");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);
    const after = await clientByName("Cliente Antigo Tel Editado");
    expect([after?.whatsapp, after?.phone]).toEqual(["09012345678", "0312345678"]); // exatamente como estava
  });
});

test.describe("validacao", () => {
  test("numero invalido mostra o erro com o pais e nao salva; corrigido, salva", async ({ page }) => {
    const dialog = await openNewClient(page);
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Invalido Tel");
    await countrySelect(dialog, "WhatsApp").selectOption("BR");
    await numberField(dialog, "WhatsApp").fill("11 1234");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    const alert = dialog.getByRole("alert").filter({ hasText: "Número inválido para Brasil (+55)." });
    await expect(alert).toBeVisible();
    await expect(numberField(dialog, "WhatsApp")).toHaveAttribute("aria-invalid", "true");
    await expect(numberField(dialog, "WhatsApp")).toBeFocused();
    await expect(dialog).toBeVisible(); // nao fechou
    expect(await clientByName("Cliente Invalido Tel")).toBeNull();

    await numberField(dialog, "WhatsApp").fill("11912345678");
    await expect(alert).toHaveCount(0); // o erro some ao mexer no campo
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await clientByName("Cliente Invalido Tel"))?.whatsapp).toBe("+55 11 91234 5678");
  });

  test("vazio continua valido (o campo e opcional)", async ({ page }) => {
    const dialog = await openNewClient(page);
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Sem Tel");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);
    const saved = await clientByName("Cliente Sem Tel");
    expect([saved?.whatsapp, saved?.phone]).toEqual([null, null]);
  });

  test("popup: WhatsApp mexido e invalido e recusado no Proximo, com o erro no campo", async ({ page }) => {
    await prisma.client.create({ data: { businessId: seed.businessId, name: "Cliente Popup Tel", whatsapp: "090-1111-2222" } });
    await openFromAgenda(page);
    await page.getByRole("combobox", { name: "Buscar cliente" }).fill("Popup Tel");
    await page.getByRole("option", { name: "Cliente Popup Tel" }).click();
    await countrySelect(popup(page), "WhatsApp").selectOption("BR");
    await numberField(popup(page), "WhatsApp").fill("11 1234");
    await next(page);
    await expect(popup(page).getByRole("alert").filter({ hasText: "Número inválido para Brasil (+55)." })).toBeVisible();
    await expect(popup(page).getByTestId("step-counter")).toContainText("1/3");
    await numberField(popup(page), "WhatsApp").fill("11912345678");
    await next(page);
    await next(page);
    await save(page);
    await expect(popup(page)).toHaveCount(0);
    expect((await clientByName("Cliente Popup Tel"))?.whatsapp).toBe("+55 11 91234 5678");
  });
});

test.describe("edicao do campo no navegador", () => {
  test("mascara ao digitar (BR, JP e fixo de Toyohashi) e trocar o pais reformata", async ({ page }) => {
    const dialog = await openNewClient(page);
    const number = numberField(dialog, "Telefone");
    await countrySelect(dialog, "telefone").selectOption("BR");
    await number.pressSequentially("11912345678");
    await expect(number).toHaveValue("(11) 91234-5678");
    await countrySelect(dialog, "telefone").selectOption("JP");
    await number.fill("");
    await number.pressSequentially("09012345678");
    await expect(number).toHaveValue("090-1234-5678");
    await number.fill("");
    await number.pressSequentially("0532123456");
    await expect(number).toHaveValue("0532-12-3456");
    // Trocar o pais reformata o que ja foi digitado (os mesmos digitos).
    await countrySelect(dialog, "telefone").selectOption("BR");
    expect((await number.inputValue()).replace(/\D/g, "")).toBe("0532123456");
    expect(await number.inputValue()).not.toBe("0532-12-3456");
  });

  test("colar com + troca o pais; colar com letras e pontuacao nao quebra o campo", async ({ page }) => {
    const dialog = await openNewClient(page);
    const number = numberField(dialog, "WhatsApp");
    await expect(countrySelect(dialog, "WhatsApp")).toHaveValue("JP");
    await number.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text", "+55 11 91234-5678");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(countrySelect(dialog, "WhatsApp")).toHaveValue("BR");
    await expect(number).toHaveValue("(11) 91234-5678");
    await number.fill("tel: 11.9abc1234-5678 ramal");
    await expect(number).toHaveValue("(11) 91234-5678");
    await number.fill("abc");
    await expect(number).toHaveValue("");
  });

  test("cursor nao pula ao digitar no meio; Backspace sobre o hifen apaga o digito anterior", async ({ page }) => {
    const dialog = await openNewClient(page);
    const number = numberField(dialog, "WhatsApp");
    await countrySelect(dialog, "WhatsApp").selectOption("BR");
    await number.pressSequentially("11912345678");
    await expect(number).toHaveValue("(11) 91234-5678");

    // Digita "0" depois do 2o digito: o cursor fica logo depois dele, nao no fim.
    await number.evaluate((element: HTMLInputElement) => element.setSelectionRange(3, 3));
    await number.press("0");
    const afterInsert = await number.evaluate((element: HTMLInputElement) => ({ value: element.value, before: element.value.slice(0, element.selectionStart ?? 0) }));
    expect(afterInsert.value.replace(/\D/g, "")).toBe("110912345678");
    expect(afterInsert.before.replace(/\D/g, "")).toBe("110"); // 3 digitos antes do cursor
    expect(afterInsert.before.length).toBeLessThan(afterInsert.value.length);

    // Backspace logo depois de um hifen: apaga o digito anterior (a mascara nao devolve o hifen e prende o cursor).
    await number.fill("");
    await number.pressSequentially("11912345678");
    await number.evaluate((element: HTMLInputElement) => element.setSelectionRange(11, 11)); // "(11) 91234-|5678"
    await number.press("Backspace");
    expect((await number.inputValue()).replace(/\D/g, "")).toBe("1191235678");
  });
});

test.describe("acessibilidade e celular", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`axe: 0 violações no cadastro de cliente e no popup, com os campos de telefone — tema ${theme}`, async ({ page, context, baseURL }) => {
      test.setTimeout(120_000);
      await context.addCookies([{ name: "theme", value: theme, url: baseURL! }]);
      await prisma.client.create({ data: { businessId: seed.businessId, name: "Cliente Axe Tel", whatsapp: "+55 11 91234 5678" } });
      const dialog = await openNewClient(page);
      await expect(countrySelect(dialog, "WhatsApp")).toBeVisible();
      await scanAxe(page, `cadastro (${theme})`);
      // Com erro de numero invalido visivel.
      await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Axe Erro");
      await numberField(dialog, "WhatsApp").fill("11 1234");
      await countrySelect(dialog, "WhatsApp").selectOption("BR");
      await dialog.getByRole("button", { name: "Salvar" }).click();
      await expect(dialog.getByRole("alert").filter({ hasText: "Número inválido" })).toBeVisible();
      await scanAxe(page, `cadastro com erro (${theme})`);
      await dialog.getByRole("button", { name: "Cancelar" }).click();

      await openFromAgenda(page);
      await page.getByRole("combobox", { name: "Buscar cliente" }).fill("Axe Tel");
      await page.getByRole("option", { name: "Cliente Axe Tel" }).click();
      await expect(countrySelect(popup(page), "WhatsApp")).toBeVisible();
      await scanAxe(page, `popup (${theme})`);
    });
  }

  test("celular (375 px): select e numero cabem no cadastro, sem estouro horizontal", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const dialog = await openNewClient(page);
    for (const which of ["telefone", "WhatsApp"] as const) {
      const select = countrySelect(dialog, which);
      const input = numberField(dialog, which === "telefone" ? "Telefone" : "WhatsApp");
      await select.scrollIntoViewIfNeeded();
      const selectBox = (await select.boundingBox())!;
      const inputBox = (await input.boundingBox())!;
      expect(selectBox.x, `${which}: select dentro da tela`).toBeGreaterThanOrEqual(0);
      expect(selectBox.x + selectBox.width, `${which}: select dentro da tela`).toBeLessThanOrEqual(375);
      expect(inputBox.x + inputBox.width, `${which}: numero dentro da tela`).toBeLessThanOrEqual(375);
      expect(inputBox.y, `${which}: no celular, o numero fica abaixo do pais`).toBeGreaterThan(selectBox.y);
    }
    const overflow = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow, "rolagem horizontal do cadastro").toBeLessThanOrEqual(0);
    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(pageOverflow, "rolagem horizontal da pagina").toBeLessThanOrEqual(0);
  });

  test("desktop: select e numero ficam na mesma linha", async ({ page }) => {
    const dialog = await openNewClient(page);
    const selectBox = (await countrySelect(dialog, "WhatsApp").boundingBox())!;
    const inputBox = (await numberField(dialog, "WhatsApp").boundingBox())!;
    expect(Math.abs(inputBox.y - selectBox.y)).toBeLessThan(4);
    expect(inputBox.x).toBeGreaterThan(selectBox.x + selectBox.width - 1);
  });
});

test.describe("numero antigo brasileiro numa empresa do Japao (regra do DDD)", () => {
  test("sem editar o cadastro, o cartao tem wa.me/5511912345678; o cadastro abre em 'Brasil +55' e salvar outro campo nao reescreve o numero", async ({ page }) => {
    const client = await prisma.client.create({ data: { businessId: seed.businessId, name: "Cliente DDD Antigo", whatsapp: "(11) 91234-5678" } });
    const category = await prisma.category.findFirstOrThrow({ where: { businessId: null, type: "REVENUE", name: "Venda de serviços" } });
    await prisma.appointment.create({
      data: {
        businessId: seed.businessId, clientId: client.id, kind: "DAY", status: "AGENDADO", autoCompleteEligible: true,
        scheduledOn: new Date(`${businessToday()}T00:00:00Z`), categoryId: category.id, paymentTiming: "AVISTA",
        services: { create: [{ nameSnapshot: "Corte DDD", unitPrice: 80, quantity: 1, position: 0 }] },
      },
    });
    await gotoHydrated(page, "/agenda");
    const card = page.getByTestId("appointment-row").filter({ hasText: "Cliente DDD Antigo" });
    await expect(card.getByTestId("appointment-contact")).toContainText("(11) 91234-5678");
    await expect(card.getByRole("link", { name: "Abrir WhatsApp de Cliente DDD Antigo" })).toHaveAttribute("href", "https://wa.me/5511912345678");

    await gotoHydrated(page, "/clientes");
    await page.getByRole("row", { name: /Cliente DDD Antigo/ }).getByRole("button", { name: "Editar" }).click();
    const dialog = editDialog(page);
    await expect(countrySelect(dialog, "WhatsApp")).toHaveValue("BR");
    await expect(countrySelect(dialog, "WhatsApp").locator("option:checked")).toHaveText("Brasil +55");
    await expect(numberField(dialog, "WhatsApp")).toHaveValue("(11) 91234-5678");
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente DDD Antigo Editado");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await clientByName("Cliente DDD Antigo Editado"))?.whatsapp).toBe("(11) 91234-5678");
  });

  test("numero antigo invalido: editar so o nome salva e nao altera o numero", async ({ page }) => {
    await prisma.client.create({ data: { businessId: seed.businessId, name: "Cliente Invalido Antigo", whatsapp: "+55 11 1234", phone: "090123456789" } });
    await gotoHydrated(page, "/clientes");
    await page.getByRole("row", { name: /Cliente Invalido Antigo/ }).getByRole("button", { name: "Editar" }).click();
    const dialog = editDialog(page);
    await expect(countrySelect(dialog, "WhatsApp")).toHaveValue("BR");
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Invalido Antigo Editado");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);
    const after = await clientByName("Cliente Invalido Antigo Editado");
    expect([after?.whatsapp, after?.phone]).toEqual(["+55 11 1234", "090123456789"]);
  });
});

// "(11) 1234-5678" passa na checagem frouxa do navegador ("min") e e recusado pelo servidor ("max").
test.describe("numero que passa na tela e o servidor recusa", () => {
  const message = "Número inválido para Brasil (+55).";

  test("cadastro: a mensagem aparece junto do campo, nada se perde e nada e salvo; corrigido, salva", async ({ page }) => {
    const dialog = await openNewClient(page);
    await dialog.getByLabel("Nome", { exact: true }).fill("Cliente Servidor Recusa");
    await dialog.getByLabel("Documento (CPF/CNPJ/outro, opcional)").fill("DOC-123");
    await countrySelect(dialog, "WhatsApp").selectOption("BR");
    await numberField(dialog, "WhatsApp").fill("1112345678");
    const refused = page.waitForResponse((response) => response.url().endsWith("/api/clientes") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "Salvar" }).click();
    expect((await refused).status()).toBe(400); // passou na tela: quem recusou foi o servidor

    await expect(dialog.getByRole("alert")).toHaveText(message); // uma mensagem so, nao um erro generico a mais
    const number = numberField(dialog, "WhatsApp");
    await expect(number).toHaveAttribute("aria-invalid", "true");
    await expect(number).toHaveAttribute("aria-describedby", /whatsapp-error/);
    await expect(dialog.locator("#whatsapp-error")).toHaveText(message);
    await expect(number).toBeFocused();
    await expect(dialog.getByLabel("Nome", { exact: true })).toHaveValue("Cliente Servidor Recusa");
    await expect(dialog.getByLabel("Documento (CPF/CNPJ/outro, opcional)")).toHaveValue("DOC-123");
    await expect(countrySelect(dialog, "WhatsApp")).toHaveValue("BR");
    expect((await number.inputValue()).replace(/\D/g, "")).toBe("1112345678");
    expect(await clientByName("Cliente Servidor Recusa")).toBeNull();

    await number.fill("11912345678");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Salvar" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await clientByName("Cliente Servidor Recusa"))?.whatsapp).toBe("+55 11 91234 5678");
  });

  test("popup: volta ao passo 1 com a mensagem junto do campo, sem perder o que foi digitado e sem criar o agendamento", async ({ page }) => {
    await prisma.client.create({ data: { businessId: seed.businessId, name: "Cliente Popup Servidor", whatsapp: "090-1111-2222" } });
    await openFromAgenda(page);
    await page.getByLabel("Título (opcional)").fill("Titulo que fica");
    await page.getByRole("combobox", { name: "Buscar cliente" }).fill("Popup Servidor");
    await page.getByRole("option", { name: "Cliente Popup Servidor" }).click();
    await countrySelect(popup(page), "WhatsApp").selectOption("BR");
    await numberField(popup(page), "WhatsApp").fill("1112345678");
    await next(page); // passa na tela
    await expect(popup(page).getByTestId("step-counter")).toContainText("2/3");
    await next(page);
    await popup(page).getByLabel("Observação (opcional)").fill("Obs que fica");
    await save(page);

    await expect(popup(page).getByTestId("step-counter")).toContainText("1/3");
    await expect(popup(page).locator("#clientWhatsapp-error")).toHaveText(message);
    await expect(popup(page).getByRole("alert")).toHaveText(message);
    const number = numberField(popup(page), "WhatsApp");
    await expect(number).toHaveAttribute("aria-invalid", "true");
    await expect(number).toBeFocused();
    expect((await number.inputValue()).replace(/\D/g, "")).toBe("1112345678");
    await expect(page.getByLabel("Título (opcional)")).toHaveValue("Titulo que fica");
    expect(await prisma.appointment.count({ where: { businessId: seed.businessId } })).toBe(0);
    expect((await clientByName("Cliente Popup Servidor"))?.whatsapp).toBe("090-1111-2222");

    await number.fill("11912345678");
    await next(page);
    await next(page);
    await expect(popup(page).getByLabel("Observação (opcional)")).toHaveValue("Obs que fica");
    await save(page);
    await expect(popup(page)).toHaveCount(0);
    expect(await prisma.appointment.count({ where: { businessId: seed.businessId } })).toBe(1);
    expect((await clientByName("Cliente Popup Servidor"))?.whatsapp).toBe("+55 11 91234 5678");
  });
});

test.describe("sem aviso de hydration", () => {
  test("/clientes (cadastro e edicao) e o popup da agenda: nenhum aviso de hydration no console", async ({ page }) => {
    await prisma.client.create({ data: { businessId: seed.businessId, name: "Cliente Hydration", whatsapp: "+55 11 91234 5678" } });
    const problems: string[] = [];
    page.on("console", (message) => {
      if (/hydrat|did not match|server rendered/i.test(message.text())) problems.push(message.text().slice(0, 300));
    });
    page.on("pageerror", (error) => problems.push(error.message.slice(0, 300)));

    const dialog = await openNewClient(page);
    await expect(countrySelect(dialog, "WhatsApp")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await page.getByRole("row", { name: /Cliente Hydration/ }).getByRole("button", { name: "Editar" }).click();
    await expect(countrySelect(editDialog(page), "WhatsApp")).toHaveValue("BR");

    await gotoHydrated(page, "/agenda?novo=1"); // popup aberto ja no carregamento da pagina
    await expect(popup(page)).toBeVisible();
    await page.getByRole("combobox", { name: "Buscar cliente" }).fill("Hydration");
    await page.getByRole("option", { name: "Cliente Hydration" }).click();
    await expect(countrySelect(popup(page), "WhatsApp")).toHaveValue("BR");
    expect(problems).toEqual([]);
  });
});
