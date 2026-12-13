"use client";

import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import {
  SPLASH_DOT_COUNT,
  SPLASH_DOT_SIZE,
  SPLASH_LOCK_CLASS,
  SPLASH_LOGO_MAX_WIDTH,
  SPLASH_ON_CLASS,
  SPLASH_PAGE_RISE,
  SPLASH_PERFORMANCE_MARKS,
  SPLASH_RUNNING_ATTR,
  SPLASH_SKIP_EVENTS,
  SPLASH_TIMING as T,
  EASE_OUT,
} from "@/lib/splash";
import {
  buildExitTimeline,
  buildFullTimeline,
  endDelay,
  lockReleaseAt,
  pageReveal,
  reducedDelay,
  splashMode,
  symbolDashArray,
  type SplashGeometry,
  type SplashStep,
  type SplashTarget,
} from "./timeline";
import "./splash.css";

// Animacao de abertura (splash). A DECISAO de mostrar acontece antes da primeira pintura, no script inline do layout
// raiz (src/lib/splash.ts): ele poe `splash-on` na <html> (so se a sessao do navegador ainda nao viu o splash). O
// overlay com a LOGO PARADA ja vem no HTML do servidor (escondido por CSS sem a classe), entao a tela nunca fica so
// com o fundo enquanto o JavaScript carrega. Ao hidratar, este componente ou o remove (sem splash) ou assume: roda a
// linha do tempo (./timeline.ts) com a Web Animations API, ou so a saida curta se chegou tarde. A logo e a de sempre
// (BrandLogo), sem nenhuma alteracao: o desenho e alcancado por seletor. Ela e renderizada no SERVIDOR (layout raiz) e
// chega aqui como `children`, para o desenho nao entrar no JavaScript do cliente.

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const isActive = () => document.documentElement.classList.contains(SPLASH_ON_CLASS);
// No servidor (e na hidratacao) o overlay sempre vem: quem o esconde sem a classe e o CSS.
const isActiveOnServer = () => true;

export function Splash({ children }: { children: ReactNode }) {
  const active = useSyncExternalStore(subscribe, isActive, isActiveOnServer);
  return active ? <SplashOverlay>{children}</SplashOverlay> : null;
}

function SplashOverlay({ children }: { children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (rootRef.current ? runSplash(rootRef.current) : undefined), []);
  return (
    <div ref={rootRef} className="mw-splash" data-splash="" aria-hidden="true">
      <div className="mw-splash__bg" data-part="bg" />
      {Array.from({ length: SPLASH_DOT_COUNT }, (_, index) => (
        <div key={index} className="mw-splash__dot" data-dot={index} data-part={`dot${index}`} />
      ))}
      <div className="mw-splash__logo" data-part="logo">
        {children}
      </div>
    </div>
  );
}

function mark(name: string) {
  try {
    performance.mark(name);
  } catch {
    // sem Performance API: so perde a marca de medicao.
  }
}

// Elementos da pagina por baixo do overlay: os filhos diretos do <body> (menos o overlay e os scripts).
function pageElements(root: HTMLElement): HTMLElement[] {
  return Array.from(document.body.children).filter((el): el is HTMLElement => el instanceof HTMLElement && el !== root && el.tagName !== "SCRIPT");
}

function measure(root: HTMLElement): SplashGeometry | null {
  const svg = root.querySelector<SVGSVGElement>('svg[data-brand="logo"]');
  const symbolPath = svg?.querySelector<SVGPathElement>(":scope > g > path");
  const wordPaths = svg ? Array.from(svg.querySelectorAll<SVGPathElement>(":scope > path")) : [];
  if (!svg || !symbolPath || wordPaths.length === 0) return null;

  const logoRect = svg.getBoundingClientRect();
  const symbolRect = symbolPath.getBoundingClientRect();
  const viewBox = svg.viewBox.baseVal;
  const wordMinX = Math.min(...wordPaths.map((p) => p.getBBox().x));
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    symbolCenter: { x: symbolRect.left + symbolRect.width / 2, y: symbolRect.top + symbolRect.height / 2 },
    scale: logoRect.width / SPLASH_LOGO_MAX_WIDTH,
    symbolLength: symbolPath.getTotalLength(),
    wordFromX: wordMinX,
    wordToX: viewBox.x + viewBox.width,
    unitsPerPx: viewBox.width / logoRect.width,
  };
}

function runSplash(root: HTMLElement): (() => void) | undefined {
  const html = document.documentElement;
  // Sem splash nesta carga (ou o teto de 2,5 s ja passou): nada a fazer, o React remove o overlay.
  if (!html.classList.contains(SPLASH_ON_CLASS)) return undefined;

  const timers: number[] = [];
  const animations: Animation[] = [];
  let finished = false;

  // Quanto tempo passou desde a abertura quando o componente assumiu. Medido UMA vez e guardado no elemento: no
  // desenvolvimento o StrictMode monta, desmonta e monta de novo, e a segunda montagem nao pode mudar a decisao.
  const firstTakeover = root.dataset.takeover === undefined;
  if (firstTakeover) {
    const takeoverAt = performance.now();
    const openedAt = performance.getEntriesByName(SPLASH_PERFORMANCE_MARKS.open)[0]?.startTime ?? 0;
    root.dataset.takeover = String(takeoverAt - openedAt);
    root.dataset.takeoverAt = String(takeoverAt);
  }
  const elapsed = Number(root.dataset.takeover);
  // O instante exato do takeover (na escala de performance.now(), que e a do relogio das animacoes do documento).
  const takeoverAt = Number(root.dataset.takeoverAt);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const svg = root.querySelector<SVGSVGElement>('svg[data-brand="logo"]');
  const parts = (target: SplashTarget): HTMLElement[] => {
    if (target === "page") return pageElements(root);
    if (target === "symbol") return Array.from(svg?.querySelectorAll<SVGPathElement>(":scope > g > path") ?? []) as unknown as HTMLElement[];
    if (target === "divider") return Array.from(svg?.querySelectorAll<SVGRectElement>(":scope > rect") ?? []) as unknown as HTMLElement[];
    if (target === "word") return Array.from(svg?.querySelectorAll<SVGPathElement>(":scope > path") ?? []) as unknown as HTMLElement[];
    return Array.from(root.querySelectorAll<HTMLElement>(`[data-part="${target}"]`));
  };

  function play(steps: SplashStep[]) {
    const created: Animation[] = [];
    for (const s of steps) {
      for (const el of parts(s.target)) created.push(el.animate(s.keyframes, s.options));
    }
    // O tempo zero da linha do tempo e o instante do takeover (o mesmo de `elapsed`), nao o proximo quadro: cada
    // animacao nasce "pendente" e so comecaria no quadro seguinte (ate ~16 ms depois, e mais se a hidratacao segurar a
    // thread), o que empurraria o fim para depois da conta feita com o instante medido (takeover <= 450 ms => fim
    // <= 2,5 s). Ate o primeiro quadro, o preenchimento (fill) segura o primeiro keyframe, entao nada se mexe antes.
    if (Number.isFinite(takeoverAt)) for (const animation of created) animation.startTime = takeoverAt;
    animations.push(...created);
  }

  function release() {
    html.classList.remove(SPLASH_LOCK_CLASS);
  }

  // Fim: a classe sai (a pagina volta ao estado natural - o mesmo em que a ultima animacao terminou, entao nada pula),
  // as animacoes sao descartadas e o React remove o overlay do DOM.
  function end() {
    if (finished) return;
    finished = true;
    cleanup();
    html.classList.remove(SPLASH_ON_CLASS, SPLASH_LOCK_CLASS);
    html.removeAttribute(SPLASH_RUNNING_ATTR);
    for (const animation of animations) animation.cancel();
    mark(SPLASH_PERFORMANCE_MARKS.end);
    listeners.forEach((listener) => listener());
  }

  // Pular: qualquer clique, toque ou tecla. Saida rapida (200 ms) a partir do ponto em que a animacao esta.
  function skip() {
    if (finished) return;
    mark(SPLASH_PERFORMANCE_MARKS.skip);
    cleanup();
    release();
    const page = pageElements(root);
    const probe = page[0];
    const opacity = probe ? Number.parseFloat(getComputedStyle(probe).opacity) || 0 : 0;
    const rise = probe ? currentTranslateY(probe) : SPLASH_PAGE_RISE;
    for (const animation of animations) if (animation.effect && isPageAnimation(animation, page)) animation.cancel();
    const exit = root.animate([{ opacity: 1 }, { opacity: 0 }], { duration: T.skipExit, easing: EASE_OUT, fill: "both" });
    animations.push(exit);
    const reveal = pageReveal(opacity, 1, rise, 0, T.skipExit);
    for (const el of page) animations.push(el.animate(reveal.keyframes, reveal.options));
    timers.push(window.setTimeout(end, T.skipExit + 30));
  }

  const onSkip = () => skip();
  function cleanup() {
    for (const timer of timers.splice(0)) window.clearTimeout(timer);
    for (const type of SPLASH_SKIP_EVENTS) window.removeEventListener(type, onSkip, true);
  }

  html.setAttribute(SPLASH_RUNNING_ATTR, "");
  if (firstTakeover) mark(SPLASH_PERFORMANCE_MARKS.start);
  for (const type of SPLASH_SKIP_EVENTS) window.addEventListener(type, onSkip, { capture: true, passive: true });

  let mode = splashMode(elapsed, reducedMotion);
  const geometry = mode === "full" ? measure(root) : null;
  // Sem medida (a logo nao foi encontrada) cai na saida curta.
  if (mode === "full" && !geometry) mode = "late";
  if (firstTakeover) mark(SPLASH_PERFORMANCE_MARKS[mode]);

  const steps = geometry ? buildFullTimeline(geometry) : buildExitTimeline(mode === "reduced" ? reducedDelay(elapsed) : 0);

  if (geometry) {
    // Circulos: tamanho proporcional a logo (celular) e centro no simbolo.
    const size = SPLASH_DOT_SIZE * geometry.scale;
    for (const dot of root.querySelectorAll<HTMLElement>(".mw-splash__dot")) {
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      dot.style.left = `${geometry.symbolCenter.x - size / 2}px`;
      dot.style.top = `${geometry.symbolCenter.y - size / 2}px`;
    }
    // Traco do simbolo: o comprimento total vira o tracejado (a animacao move o deslocamento). Com deslocamento 0
    // o traco continua inteiro: a logo parada nao muda.
    for (const path of parts("symbol")) {
      (path as unknown as SVGPathElement).style.strokeDasharray = symbolDashArray(geometry.symbolLength);
    }
  }

  play(steps);

  timers.push(window.setTimeout(release, lockReleaseAt(steps)));
  // Fim da linha do tempo, nunca depois do teto de 2,5 s desde a abertura.
  timers.push(window.setTimeout(end, endDelay(steps, elapsed)));

  return () => {
    // Desmontagem (ex.: o StrictMode do desenvolvimento monta, desmonta e monta de novo): para tudo; o splash
    // continua ativo (classe na <html>) e a proxima montagem recomeca do zero.
    if (finished) return;
    cleanup();
    for (const animation of animations.splice(0)) animation.cancel();
  };
}

function currentTranslateY(el: HTMLElement): number {
  const transform = getComputedStyle(el).transform;
  if (!transform || transform === "none") return 0;
  try {
    return new DOMMatrix(transform).m42;
  } catch {
    return 0;
  }
}

function isPageAnimation(animation: Animation, page: HTMLElement[]): boolean {
  const target = (animation.effect as KeyframeEffect | null)?.target;
  return target instanceof HTMLElement && page.includes(target);
}
