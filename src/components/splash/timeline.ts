import {
  SPLASH_FAILSAFE_MS,
  EASE_OUT,
  EASE_RISE,
  SPLASH_DOT_COUNT,
  SPLASH_LOGO_EXIT_RISE,
  SPLASH_LOGO_EXIT_SCALE,
  SPLASH_PAGE_RISE,
  SPLASH_TAKEOVER_MS,
  SPLASH_TIMING as T,
  SPLASH_WORD_RISE,
} from "@/lib/splash";

// Linha do tempo do splash como DADOS (sem DOM): o componente so mede a tela, chama estas funcoes e entrega cada
// passo a element.animate() (Web Animations API). Assim os tempos, as ordens e as curvas ficam testaveis sem navegador.

export type SplashTarget = "dot0" | "dot1" | "dot2" | "dot3" | "symbol" | "divider" | "word" | "logo" | "bg" | "page";

export type SplashStep = {
  id: string;
  target: SplashTarget;
  keyframes: Keyframe[];
  options: { delay: number; duration: number; fill: "both" | "forwards" | "none"; easing?: string };
};

export type SplashGeometry = {
  viewport: { width: number; height: number };
  // Centro do SIMBOLO da logo na tela (px, relativo a janela).
  symbolCenter: { x: number; y: number };
  // Largura da logo na tela / 340 px: os circulos escalam junto no celular.
  scale: number;
  // Comprimento total do traco do simbolo (getTotalLength).
  symbolLength: number;
  // Nome, em unidades do SVG: onde comeca (x da primeira letra) e onde termina a logo. A varredura vai de um ao outro.
  wordFromX: number;
  wordToX: number;
  // Quantas unidades do viewBox valem 1 px na tela (para a subida de 6 px do nome, que e desenhado em unidades do SVG).
  unitsPerPx: number;
};

// Recorte que revela o nome: tudo a esquerda de `x` aparece. Em coordenadas do PROPRIO desenho (a caixa `view-box`
// comeca na origem 0,0 e o viewBox da logo comeca em 59,37: porcentagens dessa caixa cortariam a metade de baixo).
// As outras bordas sao folgadas de proposito, para so a direita recortar.
const REVEAL_PAD = 1000;
export const wordClip = (x: number): string =>
  `polygon(${-REVEAL_PAD}px ${-REVEAL_PAD}px, ${x}px ${-REVEAL_PAD}px, ${x}px ${REVEAL_PAD}px, ${-REVEAL_PAD}px ${REVEAL_PAD}px) view-box`;

// Folga (em unidades do SVG) para o traco sumir por completo no inicio: a capa redonda de um tracejado que termina
// exatamente no inicio do caminho apareceria como um ponto. O espaco do tracejado e maior que o caminho (L + 2 folgas)
// para que o padrao, que se repete, nao mostre um pedaco do traco no FIM do caminho enquanto o inicio esta escondido.
export const DASH_HIDE_MARGIN = 24;

// `stroke-dasharray` do simbolo: um traco do tamanho do caminho e um espaco maior que ele.
export const symbolDashArray = (length: number): string => `${length} ${length + 2 * DASH_HIDE_MARGIN}`;

const step = (
  id: string,
  target: SplashTarget,
  keyframes: Keyframe[],
  delay: number,
  duration: number,
  easing?: string,
  fill: SplashStep["options"]["fill"] = "both"
): SplashStep => ({
  id,
  target,
  keyframes,
  options: { delay, duration, fill, ...(easing ? { easing } : {}) },
});

// A tela abre com a logo PARADA. Quando a animacao completa assume, cada parte some em `staticFadeOut` e fica
// escondida ate o instante em que e desenhada de novo (`until`). Por isso os passos de desenho usam fill "forwards":
// com "both" eles esconderiam a parte ja no primeiro quadro (um salto).
function hideStatic(target: SplashTarget, until: number): SplashStep {
  return step(
    `${target}-hide`,
    target,
    [
      { opacity: 1, offset: 0 },
      { opacity: 0, offset: T.staticFadeOut / until },
      { opacity: 0, offset: 1 },
    ],
    0,
    until,
    "linear",
    "none"
  );
}

// Cantos de onde os circulos entram, no sentido horario a partir do superior esquerdo.
export function dotStarts(geometry: SplashGeometry): { dx: number; dy: number }[] {
  const { width, height } = geometry.viewport;
  const { x, y } = geometry.symbolCenter;
  return [
    { dx: 0 - x, dy: 0 - y },
    { dx: width - x, dy: 0 - y },
    { dx: width - x, dy: height - y },
    { dx: 0 - x, dy: height - y },
  ].slice(0, SPLASH_DOT_COUNT);
}

export function buildFullTimeline(geometry: SplashGeometry): SplashStep[] {
  const steps: SplashStep[] = [];

  // 1) Circulos: 0-900 ms, escalonados de 60 ms. Sobem de opacidade 0 a .95 enquanto viajam, chegam ao simbolo com
  //    scale .8 e somem encolhendo (scale .2).
  dotStarts(geometry).forEach(({ dx, dy }, index) => {
    steps.push(
      step(
        `dot${index}`,
        `dot${index}` as SplashTarget,
        [
          { transform: `translate(${dx}px, ${dy}px) scale(1)`, opacity: 0, offset: 0, easing: EASE_OUT },
          { transform: "translate(0px, 0px) scale(0.8)", opacity: 0.95, offset: T.dotArriveAt, easing: EASE_OUT },
          { transform: "translate(0px, 0px) scale(0.2)", opacity: 0, offset: 1 },
        ],
        index * T.dotStagger,
        T.dotDuration
      )
    );
  });

  // 2) Simbolo desenhado pelo traco (as duas cores na mesma passada: os dois caminhos tem o mesmo d).
  steps.push(hideStatic("symbol", T.symbolStart));
  steps.push(
    step(
      "symbol",
      "symbol",
      [{ strokeDashoffset: geometry.symbolLength + DASH_HIDE_MARGIN }, { strokeDashoffset: 0 }],
      T.symbolStart,
      T.symbolEnd - T.symbolStart,
      EASE_OUT,
      "forwards"
    )
  );

  // 3) Barra divisoria cresce na vertical.
  steps.push(hideStatic("divider", T.dividerStart));
  steps.push(step("divider", "divider", [{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], T.dividerStart, T.dividerEnd - T.dividerStart, EASE_OUT, "forwards"));

  // 4) Nome: revelado da esquerda para a direita (um recorte unico sobre a area do nome) + subida de 6 px.
  const wordDuration = T.wordEnd - T.wordStart;
  steps.push(hideStatic("word", T.wordStart));
  steps.push(
    step(
      "word-reveal",
      "word",
      [{ clipPath: wordClip(geometry.wordFromX) }, { clipPath: wordClip(geometry.wordToX) }],
      T.wordStart,
      wordDuration,
      EASE_OUT,
      "none" // terminou a revelacao, nao sobra recorte nenhum
    )
  );
  steps.push(
    step(
      "word-rise",
      "word",
      [{ transform: `translateY(${SPLASH_WORD_RISE * geometry.unitsPerPx}px)` }, { transform: "translateY(0px)" }],
      T.wordStart,
      wordDuration,
      EASE_RISE,
      "forwards"
    )
  );

  // 5) Saida: a logo sobe ~12% e some; o fundo some e a pagina aparece (fade + subida de 10 px).
  steps.push(
    step(
      "logo-exit",
      "logo",
      [
        { opacity: 1, transform: "translateY(0%) scale(1)" },
        { opacity: 0, transform: `translateY(${-SPLASH_LOGO_EXIT_RISE * 100}%) scale(${SPLASH_LOGO_EXIT_SCALE})` },
      ],
      T.logoExitStart,
      T.logoExitEnd - T.logoExitStart,
      EASE_OUT
    )
  );
  steps.push(step("bg-exit", "bg", [{ opacity: 1 }, { opacity: 0 }], T.pageStart, T.pageEnd - T.pageStart, EASE_OUT));
  steps.push(pageReveal(0, 1, SPLASH_PAGE_RISE, T.pageStart, T.pageEnd - T.pageStart));

  return steps;
}

export function pageReveal(fromOpacity: number, toOpacity: number, fromRise: number, delay: number, duration: number): SplashStep {
  return step(
    "page-reveal",
    "page",
    [
      { opacity: fromOpacity, transform: `translateY(${fromRise}px)` },
      { opacity: toOpacity, transform: "translateY(0px)" },
    ],
    delay,
    duration,
    EASE_OUT
  );
}

// Saida curta: so um fade de 200 ms da logo parada (com o fundo) e a pagina aparecendo. Sem circulos, sem desenho,
// sem movimento. E o caminho de quem assumiu tarde (delay 0) e o do movimento reduzido (delay = o que falta).
export function buildExitTimeline(delay = 0): SplashStep[] {
  return [
    step("logo-exit", "logo", [{ opacity: 1 }, { opacity: 0 }], delay, T.shortExit, "linear"),
    step("bg-exit", "bg", [{ opacity: 1 }, { opacity: 0 }], delay, T.shortExit, "linear"),
    step("page-reveal", "page", [{ opacity: 0 }, { opacity: 1 }], delay, T.shortExit, "linear"),
  ];
}

export type SplashMode = "full" | "reduced" | "late";

// Que caminho seguir, dado quanto tempo passou desde a abertura quando o componente assumiu.
export function splashMode(elapsed: number, reducedMotion: boolean): SplashMode {
  if (elapsed > SPLASH_TAKEOVER_MS) return "late";
  return reducedMotion ? "reduced" : "full";
}

// Movimento reduzido: a logo parada (ja na tela) fica ate ~700 ms desde a abertura e some.
export const reducedDelay = (elapsed: number): number => Math.max(0, T.reducedVisible - elapsed);

// Quando termina a linha do tempo, em ms (o fim da ultima animacao).
export function timelineEnd(steps: SplashStep[]): number {
  return Math.max(...steps.map((s) => s.options.delay + s.options.duration));
}

// Folga entre o fim da ultima animacao e o fim do splash (a animacao termina sozinha; o timer so limpa a classe).
export const END_MARGIN = 30;

// Em quantos ms, a contar de quando o componente assumiu (`elapsed` ms apos a abertura), o splash termina:
// o fim da linha do tempo + a folga, mas nunca depois do teto de 2,5 s contado da ABERTURA. Com o limite de takeover
// (SPLASH_TAKEOVER_MS) o teto so corta a folga, nunca a animacao.
export function endDelay(steps: SplashStep[], elapsed: number): number {
  return Math.max(0, Math.min(timelineEnd(steps) + END_MARGIN, SPLASH_FAILSAFE_MS - elapsed));
}

// Instante em que a rolagem e liberada: o inicio da saida, com a pagina ainda escondida.
export function lockReleaseAt(steps: SplashStep[]): number {
  return steps.find((s) => s.id === "logo-exit")?.options.delay ?? 0;
}
