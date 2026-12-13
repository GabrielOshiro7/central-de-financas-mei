import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { settleAnimations } from "./helpers/axe";
import { waitForHydration } from "./helpers/hydration";
import { createOnboardedUser, newTestPrisma } from "./helpers/session";
import { SPLASH_DOT_COLORS, SPLASH_FAILSAFE_MS, SPLASH_PERFORMANCE_MARKS as MARKS, SPLASH_TAKEOVER_MS, SPLASH_TEST_COOKIE } from "../../src/lib/splash";
import { assertTestDatabase, loadTestEnv } from "../testEnv";

// ANIMACAO DE ABERTURA (splash). O servidor dos testes sobe com SPLASH_DISABLE=1 (playwright.config.ts), entao as
// telas dos outros specs nunca a mostram; ESTE spec a religa com o cookie `splash-test=on`. A "sessao do navegador"
// do splash e o sessionStorage da aba: um contexto novo = sessao nova = o splash aparece na primeira pagina.
loadTestEnv();
assertTestDatabase();
const prisma = newTestPrisma();
const createdUserIds: string[] = [];

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

type Options = {
  viewport?: { width: number; height: number };
  theme?: "light" | "dark";
  reducedMotion?: "reduce" | "no-preference";
  hasTouch?: boolean;
  javaScriptEnabled?: boolean;
  splash?: boolean; // padrao: liga (cookie splash-test=on)
};

async function splashContext(browser: Browser, baseURL: string, options: Options = {}): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1440, height: 900 },
    reducedMotion: options.reducedMotion,
    hasTouch: options.hasTouch,
    javaScriptEnabled: options.javaScriptEnabled,
  });
  const cookies: { name: string; value: string; url: string }[] = [{ name: "theme", value: options.theme ?? "light", url: baseURL }];
  if (options.splash !== false) cookies.push({ name: SPLASH_TEST_COOKIE, value: "on", url: baseURL });
  await context.addCookies(cookies);
  return context;
}

// O overlay (vem no HTML do servidor; sem splash o CSS o esconde e o React o remove ao hidratar).
const overlay = (page: Page) => page.locator("[data-splash]");
const splashLogo = (page: Page) => page.locator('[data-splash] svg[data-brand="logo"]');

// Instantes (ms desde o inicio do documento). Le por tipo: `pinOpening` altera a leitura POR NOME.
async function marks(page: Page) {
  return page.evaluate((names) => {
    const all = performance.getEntriesByType("mark");
    const read = (name: string) => all.find((m) => m.name === name)?.startTime ?? null;
    const mode = (["full", "reduced", "late"] as const).find((m) => read(names[m]) !== null) ?? null;
    return { open: read(names.open), start: read(names.start), skip: read(names.skip), end: read(names.end), mode };
  }, MARKS);
}

// Para os testes que examinam a ANIMACAO COMPLETA: o componente passa a ver a abertura como "agora", entao assume
// dentro da janela de 450 ms mesmo com a maquina carregada. (O teto de 2,5 s do script do <head> segue real.) A regra
// dos 450 ms com o relogio real e testada a parte. `agoMs` simula uma abertura ANTERIOR: o componente assume
// exatamente `agoMs` depois dela (a abertura simulada fica em window.__pinnedOpen, na escala de performance.now()).
async function pinOpening(page: Page, agoMs = 0) {
  await page.addInitScript(
    ({ open, ago }) => {
      const w = window as unknown as { __pinnedOpen?: number };
      const original = performance.getEntriesByName.bind(performance);
      performance.getEntriesByName = (name: string, type?: string) => {
        if (name !== open) return original(name, type);
        w.__pinnedOpen ??= performance.now() - ago; // fixada na primeira leitura (a do takeover)
        return [{ name, startTime: w.__pinnedOpen }] as unknown as PerformanceEntryList;
      };
    },
    { open: MARKS.open, ago: agoMs }
  );
}

// O componente assumiu (hidratou e esta no comando).
const waitForTakeover = (page: Page) => page.locator("html[data-splash-running]").waitFor({ state: "attached" });

// Quando a classe `splash-on` saiu da <html> (pelo componente OU pelo teto do script), e o que o titulo da landing
// mostrava nesse instante.
async function watchSplashOff(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __offAt?: number; __titleAtOff?: string };
    let was = false;
    new MutationObserver(() => {
      const on = document.documentElement.classList.contains("splash-on");
      if (was && !on && w.__offAt === undefined) {
        w.__offAt = performance.now();
        const title = document.querySelector('[data-anim="hero-title"]');
        if (title) w.__titleAtOff = getComputedStyle(title).opacity;
      }
      was = on;
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
  });
}
const offAt = (page: Page) => page.evaluate(() => (window as unknown as { __offAt?: number }).__offAt ?? null);

// Segura TODO o JavaScript do app por `ms` (contados do primeiro pedido): HTML e CSS chegam normalmente.
async function delayScripts(context: BrowserContext, ms: number) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await context.route("**/_next/static/**/*.js", async (route) => {
    timer ??= setTimeout(release, ms);
    await gate;
    await route.continue().catch(() => {});
  });
}

// Quadro a quadro, enquanto o overlay esta na tela: a logo (ou a pagina) tem de estar visivel - nunca so o fundo.
async function watchFrames(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: { total: number; minVisible: number; dotFrames: number } };
    w.__frames = { total: 0, minVisible: 1, dotFrames: 0 };
    const tick = () => {
      const root = document.querySelector<HTMLElement>(".mw-splash");
      const main = document.querySelector("main");
      if (root && getComputedStyle(root).display !== "none") {
        const parts = [...root.querySelectorAll('svg[data-brand="logo"] > g > path, svg[data-brand="logo"] > rect, svg[data-brand="logo"] > path')];
        if (parts.length > 0) {
          const logo = Number(getComputedStyle(root.querySelector('[data-part="logo"]')!).opacity) * Math.min(...parts.map((p) => Number(getComputedStyle(p).opacity)));
          const content = main ? Number(getComputedStyle(main).opacity) : 0;
          w.__frames.total++;
          w.__frames.minVisible = Math.min(w.__frames.minVisible, Math.max(logo, content));
          if ([...root.querySelectorAll(".mw-splash__dot")].some((d) => Number(getComputedStyle(d).opacity) > 0)) w.__frames.dotFrames++;
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __frames: { total: number; minVisible: number; dotFrames: number } }).__frames);

// Conta, EM CADA DOCUMENTO, toda vez que o splash APARECE: a classe `splash-on` ligando (desde o primeiro instante)
// ou, a cada quadro, o overlay com `display` diferente de none. O controle (primeira carga) prova que o detector
// enxerga; as cargas seguintes exigem ZERO.
async function watchSplashAppearances(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __splashSeen: number };
    w.__splashSeen = 0;
    new MutationObserver(() => {
      if (document.documentElement?.classList.contains("splash-on")) w.__splashSeen++;
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    const tick = () => {
      const root = document.querySelector(".mw-splash");
      if (root && getComputedStyle(root).display !== "none") w.__splashSeen++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const seenCount = (page: Page) => page.evaluate(() => (window as unknown as { __splashSeen: number }).__splashSeen);

// Mensagens de console que NAO sao da aplicacao (so estas duas):
const BROWSER_NOISE = [
  /debugger eval code/, // Firefox: aviso gerado pelo codigo do proprio Playwright ao consultar a pagina
  /delivered in report-only mode, but does not specify a 'report-to'/, // WebKit, sobre o cabecalho CSP de todo o site
];

// Console (erros e avisos), erros da pagina e violacoes de CSP (inclui as de Report-Only, pelo evento do DOM).
async function watchProblems(page: Page) {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (["error", "warning"].includes(msg.type()) && !BROWSER_NOISE.some((noise) => noise.test(msg.text()))) problems.push(`console.${msg.type()}: ${msg.text().slice(0, 300)}`);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message.slice(0, 300)}`));
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      const list = ((window as unknown as { __csp?: string[] }).__csp ??= []);
      list.push(`${e.disposition} ${e.violatedDirective} blocked=${e.blockedURI} sample=${e.sample}`);
    });
  });
  return async () => [...problems, ...((await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []).catch(() => [])) as string[]).map((v) => `csp: ${v}`)];
}

const hex = (value: string) => {
  const n = Number.parseInt(value.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};

async function waitForSplashToEnd(page: Page) {
  await expect(overlay(page)).toHaveCount(0);
  await waitForHydration(page);
}

test.describe("abertura (splash): primeira carga da sessao", () => {
  test("aparece na primeira pagina, anima, sai do DOM e a pagina fica interativa", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await pinOpening(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    // Enquanto visivel: tela cheia, escondido dos leitores de tela, rolagem travada, pagina por baixo escondida. Tudo lido de
    // UMA vez, no mesmo instante: o splash dura ~2 s, e varias idas e vindas ao navegador (lento na primeira carga do
    // Firefox) podiam passar da janela e achar o overlay ja removido.
    const during = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>("[data-splash]");
      const box = root?.getBoundingClientRect();
      return {
        ariaHidden: root?.getAttribute("aria-hidden"),
        classes: document.documentElement.className,
        overflow: getComputedStyle(document.body).overflow,
        box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
        // Sem armadilha de foco: o foco nao foi para dentro do overlay.
        focusInside: root?.contains(document.activeElement) ?? false,
      };
    });
    expect(during.ariaHidden).toBe("true");
    expect(during.classes).toMatch(/splash-on/);
    expect(during.classes).toMatch(/splash-lock/);
    expect(during.overflow).toBe("hidden");
    expect(during.box).toMatchObject({ x: 0, y: 0, width: 1440, height: 900 });
    expect(during.focusInside).toBe(false);

    await waitForSplashToEnd(page);
    const m = await marks(page);
    expect(m.mode).toBe("full");
    expect(m.end! - m.start!).toBeGreaterThanOrEqual(2000); // a sequencia inteira (~2,05 s), nao cortada
    expect(m.skip).toBeNull();

    // Removido do DOM, classes limpas, rolagem liberada e pagina interativa.
    await expect(page.locator(".mw-splash")).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveClass(/splash-(on|lock)/);
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe("hidden");
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-splash-running"))).toBe(false);
    await page.getByLabel("E-mail").fill("splash@example.com");
    await expect(page.getByLabel("E-mail")).toHaveValue("splash@example.com");
    await expect(page.getByRole("button", { name: "Entrar" })).toBeEnabled();
    await context.close();
  });

  test("pior caso permitido: assumindo em 449,5 ms, TODAS as animacoes (inclusive a revelacao da pagina) terminam dentro do teto de 2,5 s", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await pinOpening(page, SPLASH_TAKEOVER_MS - 0.5);
    await page.goto("/login", { waitUntil: "commit" });
    await waitForTakeover(page);
    const timing = await page.evaluate(() => {
      const open = (window as unknown as { __pinnedOpen: number }).__pinnedOpen;
      const pageEls = [...document.body.children].filter((el) => !el.matches(".mw-splash") && el.tagName !== "SCRIPT");
      const all = document.getAnimations().map((animation) => {
        const target = (animation.effect as KeyframeEffect).target as Element;
        return {
          startTime: Number(animation.startTime),
          end: Number(animation.startTime) + Number(animation.effect!.getComputedTiming().endTime) - open,
          isPage: pageEls.includes(target),
        };
      });
      return { all, pageEnds: all.filter((a) => a.isPage).map((a) => a.end), takeover: performance.now() - open };
    });
    const m = await marks(page);
    expect(m.mode).toBe("full");
    expect(timing.all.length, "animacoes da sequencia inteira").toBeGreaterThanOrEqual(15);
    expect(timing.pageEnds.length, "a revelacao da pagina esta entre elas").toBeGreaterThan(0);
    // Todas comecaram no instante do takeover (nao no quadro seguinte): o fim e o do calculo, sem atraso de quadro.
    const latest = Math.max(...timing.all.map((a) => a.end));
    expect(latest, "o fim da ultima animacao, desde a abertura").toBeLessThanOrEqual(SPLASH_FAILSAFE_MS);
    expect(Math.max(...timing.pageEnds), "o fim da revelacao da pagina, desde a abertura").toBeLessThanOrEqual(SPLASH_FAILSAFE_MS);
    await waitForSplashToEnd(page);
    await context.close();
  });

  test("logo acima do limite: assumindo em 451 ms so faz a saida curta (sem circulos nem desenho), pronta bem antes do teto", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await watchFrames(page);
    await pinOpening(page, SPLASH_TAKEOVER_MS + 1);
    await page.goto("/login", { waitUntil: "commit" });
    await waitForSplashToEnd(page);
    const m = await marks(page);
    expect(m.mode).toBe("late");
    expect(m.end! - m.start!).toBeLessThan(400); // so o fade de 200 ms
    expect((await frames(page)).dotFrames, "nenhum circulo").toBe(0);
    await context.close();
  });

  test("relogio real: assumindo ate 450 ms anima, depois so faz a saida curta; nunca passa de 2,5 s desde a abertura", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await watchSplashOff(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await waitForSplashToEnd(page);
    const m = await marks(page);
    expect(m.open).not.toBeNull();
    expect(m.start).not.toBeNull();
    const takeover = m.start! - m.open!;
    expect(m.mode, `assumiu em ${Math.round(takeover)} ms`).toBe(takeover <= SPLASH_TAKEOVER_MS ? "full" : "late");
    expect((await offAt(page))! - m.open!).toBeLessThanOrEqual(SPLASH_FAILSAFE_MS + 200); // + folga do timer
    await context.close();
  });

  test("tambem aparece na landing e na pagina do app (a primeira pagina da sessao, qualquer que seja)", async ({ browser, baseURL }) => {
    for (const path of ["/", "/register"]) {
      const context = await splashContext(browser, baseURL!);
      const page = await context.newPage();
      await page.goto(path, { waitUntil: "commit" });
      await expect(overlay(page)).toBeVisible();
      await waitForSplashToEnd(page);
      await context.close();
    }

    const user = await createOnboardedUser(prisma, "splash-app");
    createdUserIds.push(user.userId);
    const context = await splashContext(browser, baseURL!);
    await user.signIn(context, baseURL!);
    const page = await context.newPage();
    await page.goto("/dashboard", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await waitForSplashToEnd(page);
    await expect(page.locator("main")).toBeVisible();
    await context.close();
  });

  test("a pagina por baixo nao se mexe: termina exatamente onde ficaria sem splash e nenhum layout shift", async ({ browser, baseURL }) => {
    // Posicao natural: a mesma pagina, mesmo tamanho de janela, SEM splash.
    const plain = await splashContext(browser, baseURL!, { splash: false });
    const plainPage = await plain.newPage();
    await plainPage.goto("/login", { waitUntil: "commit" });
    await waitForHydration(plainPage);
    const natural = await plainPage.getByRole("heading", { name: "Entrar" }).boundingBox();
    await plain.close();

    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await pinOpening(page);
    await page.addInitScript(() => {
      const w = window as unknown as { __cls: number };
      w.__cls = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!entry.hadRecentInput) w.__cls += entry.value;
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await waitForHydration(page);
    const heading = page.getByRole("heading", { name: "Entrar" });
    // Durante o splash a pagina so tem o deslocamento de 10 px da propria animacao de entrada (transform: nao mexe no layout).
    const during = await heading.boundingBox();
    expect(Math.abs(during!.y - natural!.y)).toBeLessThanOrEqual(10);
    expect(during!.x).toBe(natural!.x);
    await waitForSplashToEnd(page);
    await expect(heading).toBeVisible();
    expect(await heading.boundingBox()).toEqual(natural);
    expect(await page.evaluate(() => (window as unknown as { __cls: number }).__cls)).toBe(0);
    await context.close();
  });
});

test.describe("abertura (splash): so uma vez por sessao", () => {
  test("navegacao seguinte e recarga na mesma sessao nao mostram (nem por um quadro)", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await watchSplashAppearances(page);

    // Controle: na primeira carga o detector ENXERGA o splash (o "zero" abaixo nao e cegueira).
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await waitForSplashToEnd(page);
    expect(await seenCount(page)).toBeGreaterThan(0);

    await page.goto("/register", { waitUntil: "commit" }); // navegacao completa a outra pagina
    await waitForHydration(page);
    await expect(page.locator("html")).not.toHaveClass(/splash-on/);
    expect(await page.locator(".mw-splash").count()).toBe(0);
    expect(await seenCount(page)).toBe(0);

    await page.reload({ waitUntil: "commit" }); // recarga
    await waitForHydration(page);
    expect(await page.locator(".mw-splash").count()).toBe(0);
    expect(await seenCount(page)).toBe(0);

    await page.goto("/", { waitUntil: "commit" }); // landing, mesma sessao
    await waitForHydration(page);
    expect(await seenCount(page)).toBe(0);

    // A pagina nao fica escondida por baixo: o corpo esta opaco.
    expect(await page.evaluate(() => Number(getComputedStyle(document.body.firstElementChild!).opacity))).toBe(1);
    await context.close();
  });

  test("recarregar NO MEIO do splash nao o repete (a sessao e marcada na decisao)", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await watchSplashAppearances(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await page.reload({ waitUntil: "commit" });
    await waitForHydration(page);
    expect(await page.locator(".mw-splash").count()).toBe(0);
    expect(await seenCount(page)).toBe(0);
    await context.close();
  });

  test("uma aba nova e uma sessao nova (sessionStorage e por aba): mostra de novo", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const first = await context.newPage();
    await first.goto("/login", { waitUntil: "commit" });
    await waitForSplashToEnd(first);
    const second = await context.newPage();
    await second.goto("/login", { waitUntil: "commit" });
    await expect(overlay(second)).toBeVisible();
    await waitForSplashToEnd(second);
    await context.close();
  });

  test("sem o cookie de teste (servidor com SPLASH_DISABLE=1) o splash nunca aparece: e o que protege os outros specs", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!, { splash: false });
    const page = await context.newPage();
    await watchSplashAppearances(page);
    await page.goto("/login", { waitUntil: "commit" });
    await waitForHydration(page);
    await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible(); // visivel e clicavel na hora
    expect(await page.locator(".mw-splash").count()).toBe(0);
    expect(await seenCount(page)).toBe(0);
    expect(await page.evaluate(() => sessionStorage.getItem("mw-splash"))).toBeNull(); // nem marcou a sessao
    await context.close();
  });
});

test.describe("abertura (splash): pular", () => {
  test("um clique encerra na hora (saida rapida de 200 ms), a rolagem e liberada e a pagina responde", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await pinOpening(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await waitForTakeover(page);
    await page.mouse.click(30, 30);
    await expect(overlay(page)).toHaveCount(0);
    const m = await marks(page);
    expect(m.skip).not.toBeNull();
    expect(m.end! - m.skip!).toBeLessThan(400); // 200 ms de saida + folga
    expect(m.end! - m.start!).toBeLessThan(2000); // bem antes dos ~2,05 s da sequencia inteira
    await expect(page.locator("html")).not.toHaveClass(/splash-(on|lock)/);
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe("hidden");
    await page.getByLabel("E-mail").fill("pulou@example.com");
    await expect(page.getByLabel("E-mail")).toHaveValue("pulou@example.com");
    await context.close();
  });

  test("uma tecla encerra na hora", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await pinOpening(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await waitForTakeover(page);
    await page.keyboard.press("x");
    await expect(overlay(page)).toHaveCount(0);
    const m = await marks(page);
    expect(m.skip).not.toBeNull();
    expect(m.end! - m.skip!).toBeLessThan(400);
    await expect(page.locator("html")).not.toHaveClass(/splash-(on|lock)/);
    await context.close();
  });

  test("o toque (celular) encerra na hora", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!, { viewport: { width: 375, height: 812 }, hasTouch: true });
    const page = await context.newPage();
    await pinOpening(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(overlay(page)).toBeVisible();
    await waitForTakeover(page);
    await page.touchscreen.tap(40, 40);
    await expect(overlay(page)).toHaveCount(0);
    const m = await marks(page);
    expect(m.skip).not.toBeNull();
    expect(m.end! - m.skip!).toBeLessThan(400);
    await expect(page.locator("html")).not.toHaveClass(/splash-(on|lock)/);
    await context.close();
  });

  test("trava de seguranca: se o JS do app nao carregar, a logo aparece e aos 2,5 s a pagina volta sozinha", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    await context.route("**/_next/static/**/*.js", (route) => route.abort());
    const page = await context.newPage();
    await watchSplashOff(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(splashLogo(page)).toBeVisible();
    await expect(overlay(page)).toBeHidden(); // aos 2,5 s o CSS o esconde (sem o React ele continua no DOM)
    const m = await marks(page);
    expect((await offAt(page))! - m.open!).toBeGreaterThanOrEqual(SPLASH_FAILSAFE_MS - 50);
    expect((await offAt(page))! - m.open!).toBeLessThanOrEqual(SPLASH_FAILSAFE_MS + 200);
    await expect(page.locator("html")).not.toHaveClass(/splash-(on|lock)/);
    await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible();
    expect(await page.evaluate(() => Number(getComputedStyle(document.querySelector("main")!).opacity))).toBe(1);
    await context.close();
  });
});

test.describe("abertura (splash): JavaScript atrasado (rede lenta)", () => {
  test("atraso de 1,5 s: a logo parada aparece na hora, nunca ha tela so com o fundo, a animacao e pulada e tudo some ate 2,5 s", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    await delayScripts(context, 1500);
    const page = await context.newPage();
    await watchFrames(page);
    await watchSplashOff(page);
    await page.goto("/login", { waitUntil: "commit" });

    // Antes de qualquer JavaScript do app: a logo inteira na tela, parada, e os circulos invisiveis.
    await expect(splashLogo(page)).toBeVisible();
    expect((await marks(page)).start).toBeNull(); // o componente ainda nao assumiu
    const opacities = await page.evaluate(() =>
      [...document.querySelectorAll('[data-splash] svg[data-brand="logo"] > g > path, [data-splash] svg[data-brand="logo"] > rect, [data-splash] svg[data-brand="logo"] > path')].map((el) => getComputedStyle(el).opacity)
    );
    expect(opacities.length).toBeGreaterThanOrEqual(5);
    expect(new Set(opacities)).toEqual(new Set(["1"]));

    await waitForSplashToEnd(page);
    const m = await marks(page);
    expect(m.start! - m.open!).toBeGreaterThan(SPLASH_TAKEOVER_MS);
    expect(m.mode).toBe("late");
    expect((await offAt(page))! - m.open!).toBeLessThanOrEqual(SPLASH_FAILSAFE_MS + 150);
    const seen = await frames(page);
    expect(seen.total).toBeGreaterThan(10);
    expect(seen.minVisible).toBeGreaterThanOrEqual(0.4); // no cruzamento logo -> pagina (linear) o minimo e 0,5
    expect(seen.dotFrames).toBe(0); // sem circulos: a animacao foi pulada
    await expect(page.getByLabel("E-mail")).toBeVisible();
    await context.close();
  });

  test("atraso maior que 2,5 s: o proprio script do <head> tira o overlay; quando o JS chega, o elemento sai do DOM", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    await delayScripts(context, 4000);
    const page = await context.newPage();
    await watchFrames(page);
    await watchSplashOff(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(splashLogo(page)).toBeVisible();

    await expect(overlay(page)).toBeHidden();
    const m = await marks(page);
    expect(m.start).toBeNull(); // nenhum JavaScript do app participou
    expect((await offAt(page))! - m.open!).toBeGreaterThanOrEqual(SPLASH_FAILSAFE_MS - 50);
    expect((await offAt(page))! - m.open!).toBeLessThanOrEqual(SPLASH_FAILSAFE_MS + 200);
    await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible();
    expect((await frames(page)).minVisible).toBe(1); // a logo ficou inteira ate a pagina aparecer

    await waitForHydration(page);
    await expect(overlay(page)).toHaveCount(0);
    expect((await marks(page)).start).toBeNull(); // chegou tarde: nao anima nada
    await context.close();
  });

  test("antes de o JavaScript chegar, um clique tambem encerra", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    await delayScripts(context, 4000);
    const page = await context.newPage();
    await watchSplashOff(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(splashLogo(page)).toBeVisible();
    await page.mouse.click(30, 30);
    await expect(overlay(page)).toBeHidden();
    const m = await marks(page);
    expect((await offAt(page))! - m.open!).toBeLessThan(SPLASH_FAILSAFE_MS - 500); // foi o clique, nao o teto
    await context.close();
  });
});

test.describe("abertura (splash): animacao de entrada da landing", () => {
  const title = (page: Page) => page.locator('[data-anim="hero-title"]').first();
  const opacity = (page: Page) => title(page).evaluate((el) => Number(getComputedStyle(el).opacity));

  test("com splash: a entrada da Hero fica parada no estado inicial e so comeca quando o splash sai", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await pinOpening(page);
    await watchSplashOff(page);
    await page.goto("/", { waitUntil: "commit" });
    await waitForTakeover(page);
    await waitForHydration(page);
    expect(await opacity(page)).toBe(0);
    await page.waitForTimeout(800); // sem a espera, o titulo ja teria entrado (a entrada dele termina em ~1 s)
    await expect(page.locator("html")).toHaveClass(/splash-on/);
    expect(await opacity(page)).toBe(0);

    await waitForSplashToEnd(page);
    expect(await page.evaluate(() => (window as unknown as { __titleAtOff?: string }).__titleAtOff)).toBe("0");
    await expect.poll(() => opacity(page)).toBe(1);
    await context.close();
  });

  test("sem splash (sessao ja marcada): a entrada da Hero comeca normalmente", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await page.goto("/login", { waitUntil: "commit" }); // primeira pagina da sessao: marca
    await waitForSplashToEnd(page);
    await page.goto("/", { waitUntil: "commit" });
    await waitForHydration(page);
    await expect(page.locator("html")).not.toHaveClass(/splash-on/);
    await expect(overlay(page)).toHaveCount(0);
    await expect.poll(() => opacity(page)).toBe(1);
    await context.close();
  });
});

test.describe("abertura (splash): acessibilidade e preferencias", () => {
  test("prefers-reduced-motion: so a logo em fade, sem circulos nem desenho, e some em menos de 1 s", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!, { reducedMotion: "reduce" });
    const page = await context.newPage();
    await watchFrames(page);
    // Abertura fixada: o componente assume DENTRO da janela de 450 ms (caminho "reduced"), em qualquer maquina. Sem isso,
    // num navegador lento ele assume tarde (caminho "late", que dura so ~230 ms) e a espera abaixo pelo atributo
    // data-splash-running (que so existe enquanto o splash corre) pode perder a janela. A regra dos 450 ms com o
    // relogio real e do teste "relogio real".
    await pinOpening(page);
    await page.goto("/login", { waitUntil: "commit" });
    await expect(splashLogo(page)).toBeVisible();
    await waitForTakeover(page);
    // So a logo, o fundo e a pagina animam: nenhum circulo e nenhum traco do simbolo.
    const animated = await page.evaluate(() =>
      document
        .getAnimations()
        .map((a) => (a.effect as KeyframeEffect).target as Element | null)
        .filter((t): t is Element => !!t)
        .map((t) => t.getAttribute("data-part") ?? t.tagName.toLowerCase())
    );
    expect(animated.length).toBeGreaterThan(0);
    expect(animated.some((part) => /^dot\d$/.test(part))).toBe(false);
    expect(animated.some((part) => part === "path" || part === "rect")).toBe(false);
    expect(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".mw-splash__dot")].map((d) => getComputedStyle(d).opacity))).toEqual(["0", "0", "0", "0"]);

    await waitForSplashToEnd(page);
    const m = await marks(page);
    expect(m.mode).toBe("reduced");
    expect(m.end! - m.start!).toBeLessThan(1000);
    // 700 ms na tela + 200 de saida, contados da abertura FIXADA (a marca real splash:open nao e a que o componente usou).
    const pinnedOpen = await page.evaluate(() => (window as unknown as { __pinnedOpen: number }).__pinnedOpen);
    expect(m.end! - pinnedOpen).toBeLessThan(1100);
    expect((await frames(page)).dotFrames).toBe(0);
    await expect(page.getByLabel("E-mail")).toBeVisible();
    await context.close();
  });

  test("JavaScript desligado: o conteudo aparece e o splash nunca fica visivel nem esconde a pagina", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!, { javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Entrar" })).toBeVisible();
    await expect(page.getByLabel("E-mail")).toBeVisible();
    await expect(page.locator("html")).not.toHaveClass(/splash-on/);
    // O overlay vem no HTML do servidor, mas sem a classe o CSS o esconde.
    await expect(overlay(page)).toHaveCount(1);
    await expect(overlay(page)).toBeHidden();
    await context.close();
  });

  test("nenhum erro de console, aviso, erro de pagina nem violacao de CSP (Report-Only incluido), nem requisicao externa", async ({ browser, baseURL }) => {
    for (const path of ["/login", "/"]) {
      const context = await splashContext(browser, baseURL!);
      const page = await context.newPage();
      const collect = await watchProblems(page);
      const external: string[] = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (!["localhost", "127.0.0.1"].includes(url.hostname) && !["data:", "blob:"].includes(url.protocol)) external.push(request.url());
      });
      await page.goto(path, { waitUntil: "commit" });
      await expect(overlay(page)).toBeVisible();
      await waitForSplashToEnd(page);
      // Um instante depois do fim: o que o splash pudesse disparar na saida ja teria aparecido.
      await page.waitForTimeout(300);
      expect(await collect(), `problemas de console/CSP em ${path}`).toEqual([]);
      expect(external, `requisicoes externas em ${path}`).toEqual([]);
      await context.close();
    }
  });

  test("axe: 0 violacoes na pagina depois do splash (claro e escuro)", async ({ browser, baseURL }) => {
    for (const theme of ["light", "dark"] as const) {
      const context = await splashContext(browser, baseURL!, { theme });
      const page = await context.newPage();
      await page.goto("/login", { waitUntil: "commit" });
      await expect(overlay(page)).toBeVisible();
      await waitForSplashToEnd(page);
      await settleAnimations(page);
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`), `axe (${theme})`).toEqual([]);
      await context.close();
    }
  });
});

test.describe("abertura (splash): tela e tema", () => {
  const VIEWS = [
    { name: "celular 375x812", viewport: { width: 375, height: 812 }, hasTouch: true, logoWidth: 300 }, // 80vw
    { name: "desktop 1440x900", viewport: { width: 1440, height: 900 }, hasTouch: false, logoWidth: 340 }, // teto de 340 px
  ];

  for (const view of VIEWS) {
    test(`${view.name}: logo dentro da tela, sem rolagem horizontal, largura min(340px, 80vw)`, async ({ browser, baseURL }) => {
      const context = await splashContext(browser, baseURL!, { viewport: view.viewport, hasTouch: view.hasTouch });
      const page = await context.newPage();
      await pinOpening(page);
      await page.goto("/login", { waitUntil: "commit" });
      await expect(overlay(page)).toBeVisible();
      await waitForTakeover(page);
      const logo = page.locator('[data-splash] svg[data-brand="logo"]');
      const box = (await logo.boundingBox())!;
      expect(box.width).toBeCloseTo(view.logoWidth, 0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(view.viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(view.viewport.height);
      // Centrada (tolerancia de 2 px).
      expect(Math.abs(box.x + box.width / 2 - view.viewport.width / 2)).toBeLessThanOrEqual(2);
      expect(Math.abs(box.y + box.height / 2 - view.viewport.height / 2)).toBeLessThanOrEqual(2);
      // Sem rolagem horizontal, durante e depois.
      const overflow = () => page.evaluate(() => ({ html: document.documentElement.scrollWidth - document.documentElement.clientWidth, body: document.body.scrollWidth - document.body.clientWidth }));
      expect(await overflow()).toEqual({ html: 0, body: 0 });
      // Os circulos escalam junto com a logo (100 px na logo de 340 px).
      const dot = (await page.locator('[data-splash] [data-dot="0"]').evaluate((el) => (el as HTMLElement).getBoundingClientRect().width)) as number;
      expect(dot).toBeGreaterThan(0);
      await waitForSplashToEnd(page);
      expect(await overflow()).toEqual({ html: 0, body: 0 });
      await context.close();
    });
  }

  test("os circulos medem 100 px na logo de 340 px e escalam proporcionalmente no celular", async ({ browser, baseURL }) => {
    const sizes: Record<string, number> = {};
    for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["celular", { width: 375, height: 812 }]] as const) {
      const context = await splashContext(browser, baseURL!, { viewport });
      const page = await context.newPage();
      await pinOpening(page);
      await page.goto("/login", { waitUntil: "commit" });
      await expect(overlay(page)).toBeVisible();
      await waitForTakeover(page);
      sizes[name] = await page.locator('[data-splash] [data-dot="1"]').evaluate((el) => Number.parseFloat((el as HTMLElement).style.width));
      await context.close();
    }
    expect(sizes.desktop).toBeCloseTo(100, 1);
    expect(sizes.celular).toBeCloseTo(100 * (300 / 340), 1);
  });

  test("tudo desenhado = logo parada: o nome inteiro aparece (nada fica cortado pelo recorte da revelacao)", async ({ browser, baseURL }) => {
    const context = await splashContext(browser, baseURL!);
    const page = await context.newPage();
    await pinOpening(page);
    // Pausa cada animacao ao nascer (o instante e escolhido abaixo; ver `shot`) e congela os timers do splash.
    await page.addInitScript(() => {
      const w = window as unknown as { __anims: Animation[] };
      w.__anims = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (this: Element, ...args: Parameters<Element["animate"]>) {
        const animation = animate.apply(this, args);
        animation.pause();
        w.__anims.push(animation);
        return animation;
      };
      const original = window.setTimeout.bind(window);
      window.setTimeout = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) =>
        typeof ms === "number" && ms >= 1500 && ms <= 2600 ? 0 : original(handler, ms, ...rest)) as typeof window.setTimeout;
    });
    await page.goto("/login", { waitUntil: "commit" });
    await waitForTakeover(page);
    const shot = async (time: number) => {
      // O app ancora cada animacao no instante do takeover (startTime), o que as poe para correr de novo: pausa de novo
      // antes de posicionar, para o instante escolhido ficar parado durante a captura.
      await page.evaluate(
        (t) =>
          (window as unknown as { __anims: Animation[] }).__anims.forEach((a) => {
            a.pause();
            a.currentTime = t;
          }),
        time
      );
      return (await splashLogo(page).screenshot()).toString("base64");
    };
    // Fracao de pixels visivelmente diferentes entre duas capturas, no trecho horizontal [de, ate] (0 a 1).
    const diff = (a: string, b: string, from: number, to: number) =>
      page.evaluate(
        async ({ a, b, from, to }) => {
          const pixels = async (data: string) => {
            const image = new Image();
            image.src = `data:image/png;base64,${data}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const g = canvas.getContext("2d")!;
            g.drawImage(image, 0, 0);
            const x = Math.floor(image.width * from);
            return g.getImageData(x, 0, Math.floor(image.width * to) - x, image.height).data;
          };
          const [one, two] = [await pixels(a), await pixels(b)];
          let different = 0;
          for (let i = 0; i < one.length; i += 4) if (Math.abs(one[i] - two[i]) + Math.abs(one[i + 1] - two[i + 1]) + Math.abs(one[i + 2] - two[i + 2]) > 96) different++;
          return different / (one.length / 4);
        },
        { a, b, from, to }
      );

    const still = await shot(0); // a logo parada, como na primeira pintura
    const hidden = await shot(990); // antes de o nome comecar a ser revelado
    const done = await shot(1500); // tudo desenhado, antes da saida
    const NAME = [0.4, 1] as const; // a metade direita: o nome
    expect(await diff(still, hidden, ...NAME), "o nome some antes de ser revelado").toBeGreaterThan(0.03);
    expect(await diff(still, done, ...NAME), "o nome revelado e igual ao da logo parada").toBeLessThan(0.005);
    expect(await diff(still, done, 0, 0.4), "o simbolo e a barra desenhados sao iguais aos da logo parada").toBeLessThan(0.01);
    await context.close();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`tema ${theme}: fundo do tema, cores dos circulos e logo na cor de texto do tema`, async ({ browser, baseURL }) => {
      const context = await splashContext(browser, baseURL!, { theme });
      const page = await context.newPage();
      await pinOpening(page);
      await page.goto("/login", { waitUntil: "commit" });
      await expect(overlay(page)).toBeVisible();
      await waitForTakeover(page);
      const read = await page.evaluate(() => {
        const root = document.querySelector<HTMLElement>("[data-splash]")!;
        const css = getComputedStyle(root);
        const bg = getComputedStyle(root.querySelector('[data-part="bg"]')!).backgroundColor;
        const dots = [...root.querySelectorAll<HTMLElement>(".mw-splash__dot")].map((d) => getComputedStyle(d).backgroundColor);
        const darkPart = root.querySelector<SVGPathElement>('svg[data-brand="logo"] > path:not([class])')!;
        const ember = root.querySelector<SVGPathElement>('svg[data-brand="logo"] > path[class]')!;
        return {
          bg,
          dots,
          text: css.color,
          wordDark: getComputedStyle(darkPart).fill,
          wordEmber: getComputedStyle(ember).fill,
          pageBg: getComputedStyle(document.body).backgroundColor,
          dataTheme: document.documentElement.getAttribute("data-theme"),
        };
      });
      expect(read.dataTheme).toBe(theme);
      expect(read.bg).toBe(theme === "light" ? hex("#F3EEE3") : hex("#2B2D31"));
      expect(read.dots).toEqual(SPLASH_DOT_COLORS[theme].map(hex));
      expect(read.wordDark).toBe(read.text); // a parte escura da logo usa a cor de texto do tema
      expect(read.text).toBe(theme === "light" ? hex("#111111") : hex("#D9DADC")); // token --foreground do tema
      expect(read.wordEmber).toBe(hex("#D9541E"));
      await waitForSplashToEnd(page);
      await context.close();
    });
  }
});
