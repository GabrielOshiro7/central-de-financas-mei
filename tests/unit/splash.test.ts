import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EASE_OUT,
  EASE_RISE,
  SPLASH_DOT_COLORS,
  SPLASH_DOT_COUNT,
  SPLASH_FAILSAFE_MS,
  SPLASH_LOCK_CLASS,
  SPLASH_ON_CLASS,
  SPLASH_RUNNING_ATTR,
  SPLASH_SESSION_KEY,
  SPLASH_PERFORMANCE_MARKS,
  SPLASH_SKIP_EVENTS,
  SPLASH_TAKEOVER_MS,
  SPLASH_TEST_COOKIE,
  buildSplashInitScript,
  isSplashEnabled,
} from "@/lib/splash";
import {
  DASH_HIDE_MARGIN,
  buildExitTimeline,
  buildFullTimeline,
  dotStarts,
  endDelay,
  lockReleaseAt,
  reducedDelay,
  splashMode,
  symbolDashArray,
  timelineEnd,
  type SplashGeometry,
  type SplashStep,
} from "@/components/splash/timeline";
import { Splash } from "@/components/splash/Splash";
import { BrandLogo } from "@/components/brand/BrandLogo";

// Animacao de abertura: parte pura (sem navegador). O comportamento em tela real esta em tests/e2e/splash.spec.ts.

const geometry: SplashGeometry = {
  viewport: { width: 1440, height: 900 },
  symbolCenter: { x: 595, y: 450 },
  scale: 1,
  symbolLength: 500,
  wordFromX: 208,
  wordToX: 445,
  unitsPerPx: 1.5,
};
const find = (steps: SplashStep[], id: string) => steps.find((s) => s.id === id)!;
const span = (step: SplashStep) => [step.options.delay, step.options.delay + step.options.duration];

describe("splash: linha do tempo (tempos do prototipo aprovado)", () => {
  const steps = buildFullTimeline(geometry);

  it("circulos: 4, escalonados de 60 ms, todos dentro de 0-900 ms", () => {
    const dots = [0, 1, 2, 3].map((i) => find(steps, `dot${i}`));
    expect(dots).toHaveLength(SPLASH_DOT_COUNT);
    expect(dots.map((d) => d.options.delay)).toEqual([0, 60, 120, 180]);
    expect(Math.max(...dots.map((d) => span(d)[1]))).toBe(900);
  });

  it("circulos: opacidade 0 -> .95, chegam ao simbolo com scale .8 e somem encolhendo (scale .2), easing do prototipo", () => {
    const dot = find(steps, "dot0");
    const [start, arrive, end] = dot.keyframes as { transform: string; opacity: number; offset: number; easing?: string }[];
    expect(start.opacity).toBe(0);
    expect(arrive.opacity).toBe(0.95);
    expect(arrive.transform).toBe("translate(0px, 0px) scale(0.8)");
    expect(end.transform).toBe("translate(0px, 0px) scale(0.2)");
    expect(start.easing).toBe(EASE_OUT);
    expect(EASE_OUT).toBe("cubic-bezier(.22,1,.36,1)");
  });

  it("circulos entram dos 4 cantos da janela e convergem para o centro do simbolo", () => {
    const starts = dotStarts(geometry);
    expect(starts).toEqual([
      { dx: -595, dy: -450 },
      { dx: 845, dy: -450 },
      { dx: 845, dy: 450 },
      { dx: -595, dy: 450 },
    ]);
  });

  it("simbolo 660-1220 (dashoffset do comprimento total ate 0), barra 960-1220 (scaleY 0 -> 1), nome 1000-1420", () => {
    expect(span(find(steps, "symbol"))).toEqual([660, 1220]);
    const symbol = find(steps, "symbol").keyframes as { strokeDashoffset: number }[];
    expect(symbol[0].strokeDashoffset).toBeGreaterThanOrEqual(geometry.symbolLength);
    expect(symbol[1].strokeDashoffset).toBe(0);

    expect(span(find(steps, "divider"))).toEqual([960, 1220]);
    expect(find(steps, "divider").keyframes).toEqual([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }]);

    expect(span(find(steps, "word-reveal"))).toEqual([1000, 1420]);
    expect(span(find(steps, "word-rise"))).toEqual([1000, 1420]);
  });

  it("nome: revelado da esquerda para a direita (recorte) e sobe 6 px (em unidades do SVG), com o easing da subida", () => {
    const reveal = find(steps, "word-reveal").keyframes as { clipPath: string }[];
    // So a borda direita anda, em unidades do desenho; as outras sao folgadas (nada e cortado em cima ou embaixo).
    expect(reveal[0].clipPath).toBe("polygon(-1000px -1000px, 208px -1000px, 208px 1000px, -1000px 1000px) view-box");
    expect(reveal[1].clipPath).toBe("polygon(-1000px -1000px, 445px -1000px, 445px 1000px, -1000px 1000px) view-box");
    expect(find(steps, "word-reveal").options.fill).toBe("none"); // acabou a revelacao, nao sobra recorte
    const rise = find(steps, "word-rise");
    expect((rise.keyframes as { transform: string }[])[0].transform).toBe("translateY(9px)"); // 6 px x 1,5 unidade/px
    expect(rise.options.easing).toBe(EASE_RISE);
    expect(EASE_RISE).toBe("cubic-bezier(.34,1.3,.64,1)");
  });

  it("saida: logo 1650-1950 (sobe ~12%, some, scale .96); pagina 1700-2050 (fade + 10 px)", () => {
    const exit = find(steps, "logo-exit");
    expect(span(exit)).toEqual([1650, 1950]);
    const [from, to] = exit.keyframes as { opacity: number; transform: string }[];
    expect(from.opacity).toBe(1);
    expect(to.opacity).toBe(0);
    expect(to.transform).toBe("translateY(-12%) scale(0.96)");

    const page = find(steps, "page-reveal");
    expect(span(page)).toEqual([1700, 2050]);
    expect(page.keyframes).toEqual([
      { opacity: 0, transform: "translateY(10px)" },
      { opacity: 1, transform: "translateY(0px)" },
    ]);
    expect(timelineEnd(steps)).toBe(2050);
  });

  it("a rolagem e liberada no comeco da saida (pagina ainda escondida)", () => {
    expect(lockReleaseAt(steps)).toBe(1650);
  });

  it("parte da logo parada: cada parte some em 150 ms e fica escondida ate ser desenhada de novo, sem salto", () => {
    for (const [target, until] of [["symbol", 660], ["divider", 960], ["word", 1000]] as const) {
      const hide = find(steps, `${target}-hide`);
      expect(hide.target).toBe(target);
      expect(span(hide)).toEqual([0, until]);
      expect(hide.options.fill).toBe("none"); // devolve a opacidade no instante em que o desenho assume
      expect((hide.keyframes as { opacity: number; offset: number }[]).map((k) => [k.opacity, k.offset])).toEqual([
        [1, 0],
        [0, 150 / until],
        [0, 1],
      ]);
    }
    // Os passos de desenho NAO podem agir antes da hora (com "both" a parte sumiria no primeiro quadro).
    for (const id of ["symbol", "divider", "word-rise"]) expect(find(steps, id).options.fill, id).toBe("forwards");
  });

  it("o tracejado do simbolo esconde o inicio por completo (espaco maior que o caminho)", () => {
    expect(symbolDashArray(500)).toBe(`500 ${500 + 2 * DASH_HIDE_MARGIN}`);
    // deslocamento inicial = comprimento + folga: o espaco que sobra depois do caminho (L + folga) cobre o caminho todo
    const start = (find(steps, "symbol").keyframes as { strokeDashoffset: number }[])[0].strokeDashoffset;
    expect(start).toBeLessThan(500 + 2 * DASH_HIDE_MARGIN);
  });
});

describe("splash: saida curta, movimento reduzido e a janela de 450 ms", () => {
  it("assumiu ate 450 ms da abertura: animacao completa (ou o fade, com movimento reduzido); depois, so a saida curta", () => {
    expect(SPLASH_TAKEOVER_MS).toBe(450);
    expect(splashMode(0, false)).toBe("full");
    expect(splashMode(450, false)).toBe("full");
    expect(splashMode(450.01, false)).toBe("late");
    expect(splashMode(451, false)).toBe("late");
    expect(splashMode(300, true)).toBe("reduced");
    expect(splashMode(450, true)).toBe("reduced");
    expect(splashMode(451, true)).toBe("late");
    expect(splashMode(900, true)).toBe("late");
  });

  it("PIOR CASO permitido: assumindo em 450 ms a revelacao da pagina (e tudo o mais) termina antes ou NO teto de 2,5 s, nunca depois", () => {
    const steps = buildFullTimeline(geometry);
    const reveal = find(steps, "page-reveal");
    const fullEnd = timelineEnd(steps);
    expect(fullEnd).toBe(2050);
    expect(span(reveal)[1]).toBe(2050);
    // Para TODO instante de takeover dentro da janela (de 0,5 em 0,5 ms, mais o extremo), cada passo termina dentro do teto.
    for (let elapsed = 0; elapsed <= SPLASH_TAKEOVER_MS; elapsed += 0.5) {
      for (const s of steps) {
        expect(elapsed + span(s)[1], `${s.id} assumindo em ${elapsed} ms`).toBeLessThanOrEqual(SPLASH_FAILSAFE_MS);
      }
      // E o timer de fim nunca corta a animacao: so a folga de 30 ms pode ser aparada.
      expect(endDelay(steps, elapsed), `assumindo em ${elapsed} ms`).toBeGreaterThanOrEqual(fullEnd);
      expect(elapsed + endDelay(steps, elapsed)).toBeLessThanOrEqual(SPLASH_FAILSAFE_MS);
    }
    expect(SPLASH_TAKEOVER_MS + fullEnd).toBe(SPLASH_FAILSAFE_MS);
    // Fora da janela a conta nao fecha (e por isso so a saida curta roda).
    expect(SPLASH_TAKEOVER_MS + 1 + fullEnd).toBeGreaterThan(SPLASH_FAILSAFE_MS);
  });

  it("saida curta e movimento reduzido tambem cabem no teto em qualquer takeover dentro da janela e depois dela", () => {
    for (const elapsed of [0, 200, 450, 451, 1500, 2400]) {
      expect(elapsed + endDelay(buildExitTimeline(0), elapsed)).toBeLessThanOrEqual(Math.max(SPLASH_FAILSAFE_MS, elapsed));
    }
  });

  it("saida curta: so um fade de 200 ms da logo, do fundo e da pagina (sem circulos, desenho nem movimento)", () => {
    const steps = buildExitTimeline();
    expect(steps.map((s) => s.target).sort()).toEqual(["bg", "logo", "page"]);
    for (const s of steps) expect(span(s), s.id).toEqual([0, 200]);
    expect(find(steps, "logo-exit").keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(JSON.stringify(steps)).not.toContain("transform");
    expect(timelineEnd(steps)).toBe(200);
    expect(lockReleaseAt(steps)).toBe(0);
  });

  it("movimento reduzido: a logo fica ate ~700 ms da abertura e some em 200 ms (menos de 1 s no total)", () => {
    expect(reducedDelay(300)).toBe(400);
    expect(reducedDelay(900)).toBe(0);
    for (const elapsed of [0, 150, 400, SPLASH_TAKEOVER_MS]) {
      const steps = buildExitTimeline(reducedDelay(elapsed));
      expect(elapsed + timelineEnd(steps), `assumindo em ${elapsed} ms`).toBe(900);
    }
  });
});

describe("splash: HTML do servidor", () => {
  // A logo vem do servidor (o layout a renderiza e a passa como children): o componente de cliente nao a importa.
  const html = renderToStaticMarkup(createElement(Splash, null, createElement(BrandLogo, { height: 66 })));

  it("o overlay ja vem do servidor COM a logo (a primeira pintura nunca e so o fundo), escondido dos leitores de tela", () => {
    expect(html).toContain('class="mw-splash"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('data-brand="logo"');
    expect(html.match(/class="mw-splash__dot"/g)).toHaveLength(SPLASH_DOT_COUNT);
  });

  it("o componente de cliente NAO importa a logo (o desenho nao entra no JavaScript do navegador por causa do splash)", () => {
    const source = readFileSync(join(process.cwd(), "src/components/splash/Splash.tsx"), "utf8");
    expect(source).not.toMatch(/from\s+["']@\/components\/brand/);
    expect(source).not.toMatch(/brandPaths/);
    const layout = readFileSync(join(process.cwd(), "src/app/layout.tsx"), "utf8");
    expect(layout).toMatch(/<Splash>\s*<BrandLogo /);
  });

  it("sem a classe o overlay nao aparece; com html.splash-on, aparece (CSS), e nada na logo nasce escondido", () => {
    const css = readFileSync(join(process.cwd(), "src/components/splash/splash.css"), "utf8");
    expect(css).toMatch(/\.mw-splash\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/html\.splash-on \.mw-splash\s*\{\s*display:\s*grid/);
    expect(css).not.toMatch(/mw-splash__logo svg[^{]*\{[^}]*opacity:\s*0/);
  });
});

describe("splash: cores", () => {
  const css = readFileSync(join(process.cwd(), "src/components/splash/splash.css"), "utf8");
  const dotVars = (block: string) => [1, 2, 3, 4].map((n) => new RegExp(`--splash-dot-${n}:\\s*(#[0-9a-fA-F]{6})`).exec(block)?.[1]?.toUpperCase());

  it("claro: #D9541E, #111111, #E3D8C6, #F0C3AC (CSS = configuracao)", () => {
    const light = css.slice(css.indexOf(".mw-splash {"), css.indexOf('[data-theme="dark"] .mw-splash'));
    expect(dotVars(light)).toEqual([...SPLASH_DOT_COLORS.light]);
    expect(SPLASH_DOT_COLORS.light).toEqual(["#D9541E", "#111111", "#E3D8C6", "#F0C3AC"]);
  });

  it("escuro: #D9541E, #3A3C42, #4A4C52, #8C4A2E (CSS = configuracao)", () => {
    const dark = css.slice(css.indexOf('[data-theme="dark"] .mw-splash'));
    expect(dotVars(dark)).toEqual([...SPLASH_DOT_COLORS.dark]);
    expect(SPLASH_DOT_COLORS.dark).toEqual(["#D9541E", "#3A3C42", "#4A4C52", "#8C4A2E"]);
  });

  it("fundo e cor da logo vem dos tokens do tema; circulos solidos (sem degrade, blur nem sombra)", () => {
    expect(css).toMatch(/\.mw-splash__bg\s*\{[^}]*background:\s*var\(--background\)/);
    expect(css).toMatch(/\.mw-splash\s*\{[^}]*color:\s*var\(--foreground\)/);
    expect(css).not.toMatch(/gradient|blur\(|box-shadow|drop-shadow/);
  });

  it("logo com largura min(340px, 80vw); a pagina so some sob html.splash-on (sem a classe nada e escondido)", () => {
    expect(css).toMatch(/\.mw-splash__logo\s*\{[^}]*width:\s*min\(340px,\s*80vw\)/);
    expect(css).toMatch(/html\.splash-on body > :not\(\.mw-splash\)\s*\{\s*opacity:\s*0/);
  });
});

describe("splash: script de decisao (antes da primeira pintura)", () => {
  type Env = {
    stored: Record<string, string>;
    classes: Set<string>;
    attrs: Set<string>;
    timers: { fn: () => void; ms: number }[];
    marks: string[];
    listeners: Record<string, () => void>;
    print: boolean;
    storageThrows: boolean;
  };

  function run(env: Partial<Env> = {}) {
    const state: Env = { stored: {}, classes: new Set(), attrs: new Set(), timers: [], marks: [], listeners: {}, print: false, storageThrows: false, ...env };
    const html = {
      classList: {
        add: (...names: string[]) => names.forEach((n) => state.classes.add(n)),
        remove: (...names: string[]) => names.forEach((n) => state.classes.delete(n)),
      },
      hasAttribute: (name: string) => state.attrs.has(name),
    };
    const window = {
      get sessionStorage() {
        if (state.storageThrows) throw new Error("storage bloqueado");
        return { getItem: (k: string) => state.stored[k] ?? null, setItem: (k: string, v: string) => void (state.stored[k] = v) };
      },
      matchMedia: (q: string) => ({ matches: q === "print" ? state.print : false }),
    };
    const setTimeout = (fn: () => void, ms: number) => state.timers.push({ fn, ms });
    const performance = { mark: (name: string) => void state.marks.push(name) };
    const addEventListener = (type: string, fn: () => void) => void (state.listeners[type] = fn);
    new Function("document", "window", "setTimeout", "performance", "addEventListener", buildSplashInitScript())(
      { documentElement: html },
      window,
      setTimeout,
      performance,
      addEventListener
    );
    return state;
  }

  it("primeira vez na sessao: marca a sessao, grava o instante da abertura e liga as classes", () => {
    const s = run();
    expect(s.stored[SPLASH_SESSION_KEY]).toBe("1");
    expect(s.marks).toEqual([SPLASH_PERFORMANCE_MARKS.open]);
    expect([...s.classes].sort()).toEqual([SPLASH_LOCK_CLASS, SPLASH_ON_CLASS].sort());
  });

  it("ja viu nesta sessao: nada acontece (nem classe, nem timer, nem ouvinte)", () => {
    const s = run({ stored: { [SPLASH_SESSION_KEY]: "1" } });
    expect(s.classes.size).toBe(0);
    expect(s.timers).toHaveLength(0);
    expect(Object.keys(s.listeners)).toHaveLength(0);
  });

  it("impressao: nao liga e nao marca a sessao", () => {
    const s = run({ print: true });
    expect(s.classes.size).toBe(0);
    expect(s.stored[SPLASH_SESSION_KEY]).toBeUndefined();
  });

  it("sessionStorage bloqueado (excecao): ignora em silencio, sem splash e sem erro", () => {
    expect(() => run({ storageThrows: true })).not.toThrow();
    expect(run({ storageThrows: true }).classes.size).toBe(0);
  });

  it("teto: aos 2,5 s da abertura tira as classes, com ou sem o componente no comando", () => {
    for (const attrs of [new Set<string>(), new Set([SPLASH_RUNNING_ATTR])]) {
      const s = run({ attrs });
      expect(s.timers).toHaveLength(1);
      expect(s.timers[0].ms).toBe(SPLASH_FAILSAFE_MS);
      s.timers[0].fn();
      expect(s.classes.size).toBe(0);
    }
  });

  it("antes de o componente assumir, clique, toque ou tecla encerram; depois, quem pula e o componente", () => {
    for (const type of SPLASH_SKIP_EVENTS) {
      const early = run();
      early.listeners[type]();
      expect(early.classes.size, type).toBe(0);

      const taken = run();
      taken.attrs.add(SPLASH_RUNNING_ATTR);
      taken.listeners[type]();
      expect(taken.classes.size, type).toBe(2);
    }
  });

  it("e um script minusculo (cabe inline no <head>)", () => {
    expect(buildSplashInitScript().length).toBeLessThan(700);
  });
});

describe("splash: interruptor de teste", () => {
  it("em producao a variavel e ignorada: o splash esta sempre ligado", () => {
    expect(isSplashEnabled(undefined, { NODE_ENV: "production", SPLASH_DISABLE: "1" })).toBe(true);
  });

  it("sem SPLASH_DISABLE (uso normal em dev): ligado", () => {
    expect(isSplashEnabled(undefined, { NODE_ENV: "development" })).toBe(true);
  });

  it("com SPLASH_DISABLE=1 (servidor dos testes): desligado, salvo o cookie splash-test=on", () => {
    const env = { NODE_ENV: "development", SPLASH_DISABLE: "1" };
    expect(isSplashEnabled(undefined, env)).toBe(false);
    expect(isSplashEnabled("off", env)).toBe(false);
    expect(isSplashEnabled("on", env)).toBe(true);
    expect(SPLASH_TEST_COOKIE).toBe("splash-test");
  });

  it("o servidor do Playwright sobe com SPLASH_DISABLE=1 (os specs existentes nao veem o splash)", () => {
    const config = readFileSync(join(process.cwd(), "playwright.config.ts"), "utf8");
    expect(config).toMatch(/SPLASH_DISABLE:\s*"1"/);
  });
});
