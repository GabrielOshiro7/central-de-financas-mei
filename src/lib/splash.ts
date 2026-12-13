// Animacao de abertura (splash) - parte pura, sem React: chave da sessao, o script de decisao que roda
// antes da primeira pintura, o interruptor de teste e todas as medidas da animacao (tempos, cores, easing).
// Fonte unica: o componente (src/components/splash/Splash.tsx), o layout raiz e os testes leem daqui.

// ---------------------------------------------------------------------------------------------
// Decisao "mostrar ou nao" (antes da primeira pintura)
// ---------------------------------------------------------------------------------------------

// Marca em sessionStorage: existir = o splash ja foi mostrado nesta aba/sessao do navegador.
export const SPLASH_SESSION_KEY = "mw-splash";

// Classes na <html>: `splash-on` = splash ativo (o overlay aparece e a pagina fica escondida por baixo);
// `splash-lock` = rolagem travada (sai ANTES da pagina reaparecer, para a barra de rolagem voltar com a
// pagina ainda escondida e nada se mexer quando ela aparece). Atributo `data-splash-running`: o componente ja
// assumiu (dai em diante pular e com ele, nao com o script de decisao).
export const SPLASH_ON_CLASS = "splash-on";
export const SPLASH_LOCK_CLASS = "splash-lock";
export const SPLASH_RUNNING_ATTR = "data-splash-running";

// Teto: o splash sai aos 2,5 s CONTADOS DA ABERTURA, aconteca o que acontecer (o timer e do script inline,
// nao depende do JavaScript do app).
export const SPLASH_FAILSAFE_MS = 2500;

// Se o componente assumir ate aqui (ms desde a abertura), roda a animacao; depois disso, so a saida curta.
// 450 = teto (2500) menos a duracao da animacao completa (2050, o fim da revelacao da pagina): assumindo em 450 ms,
// a ultima animacao termina exatamente no teto, nunca depois. Quem assume mais tarde nao teria tempo de terminar.
export const SPLASH_TAKEOVER_MS = 450;

export const SPLASH_SKIP_EVENTS = ["pointerdown", "keydown", "touchstart"] as const;

export const SPLASH_PERFORMANCE_MARKS = {
  open: "splash:open", // gravada pelo script inline: o instante da abertura (logo antes da primeira pintura)
  start: "splash:start", // o componente assumiu
  full: "splash:full",
  reduced: "splash:reduced",
  late: "splash:late",
  skip: "splash:skip",
  end: "splash:end",
} as const;

// Script inline do <head> (recebe o nonce da CSP). Sem JS ele nao roda: a classe nunca entra, o overlay (que vem
// no HTML do servidor) fica escondido pelo CSS e nada e bloqueado. Ele:
//  - marca a sessao NA HORA da decisao (recarregar no meio do splash nao o repete);
//  - grava o instante da abertura e agenda a retirada das classes aos 2,5 s;
//  - enquanto o componente nao assume, um clique, toque ou tecla tambem encerra.
export function buildSplashInitScript(): string {
  const key = JSON.stringify(SPLASH_SESSION_KEY);
  const on = JSON.stringify(SPLASH_ON_CLASS);
  const lock = JSON.stringify(SPLASH_LOCK_CLASS);
  const running = JSON.stringify(SPLASH_RUNNING_ATTR);
  const open = JSON.stringify(SPLASH_PERFORMANCE_MARKS.open);
  const events = JSON.stringify(SPLASH_SKIP_EVENTS);
  return (
    `try{var h=document.documentElement,s=window.sessionStorage;` +
    `if(!s.getItem(${key})&&!window.matchMedia("print").matches){` +
    `s.setItem(${key},"1");performance.mark(${open});h.classList.add(${on},${lock});` +
    `var off=function(){h.classList.remove(${on},${lock})},skip=function(){if(!h.hasAttribute(${running}))off()};` +
    `${events}.forEach(function(t){addEventListener(t,skip,{capture:true,once:true,passive:true})});` +
    `setTimeout(off,${SPLASH_FAILSAFE_MS})}` +
    `}catch(e){}`
  );
}

// Chama `callback` quando o splash sair (a classe `splash-on` deixa a <html>), ou na hora se ele nao esta ativo.
// Devolve a funcao que cancela a espera. Usado pela animacao de entrada da landing.
export function whenSplashDone(callback: () => void, root: HTMLElement = document.documentElement): () => void {
  if (!root.classList.contains(SPLASH_ON_CLASS)) {
    callback();
    return () => {};
  }
  const observer = new MutationObserver(() => {
    if (root.classList.contains(SPLASH_ON_CLASS)) return;
    observer.disconnect();
    callback();
  });
  observer.observe(root, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

// ---------------------------------------------------------------------------------------------
// Interruptor de teste (so fora de producao)
// ---------------------------------------------------------------------------------------------

// O servidor do Playwright sobe com SPLASH_DISABLE=1 (playwright.config.ts): nenhuma tela dos testes existentes
// mostra o splash. O spec do splash o religa com o cookie `splash-test=on`. Em producao a variavel e IGNORADA
// (mesmo padrao de LEGAL_REACCEPT_FORCE).
export const SPLASH_DISABLE_ENV = "SPLASH_DISABLE";
export const SPLASH_TEST_COOKIE = "splash-test";

export function isSplashEnabled(cookieValue: string | undefined, env: Record<string, string | undefined> = process.env): boolean {
  if (env.NODE_ENV === "production") return true;
  if (env[SPLASH_DISABLE_ENV] !== "1") return true;
  return cookieValue === "on";
}

// ---------------------------------------------------------------------------------------------
// Medidas da animacao (ms a partir do inicio)
// ---------------------------------------------------------------------------------------------

export const EASE_OUT = "cubic-bezier(.22,1,.36,1)";
export const EASE_RISE = "cubic-bezier(.34,1.3,.64,1)";

export const SPLASH_TIMING = {
  // Circulos: janela 0-900 ms, escalonados de 60 ms (o ultimo comeca em 180 e dura 720, terminando em 900).
  dotStagger: 60,
  dotDuration: 720,
  dotArriveAt: 0.7, // fracao da duracao em que o circulo chega ao simbolo (scale .8); o resto e o encolher
  symbolStart: 660,
  symbolEnd: 1220,
  dividerStart: 960,
  dividerEnd: 1220,
  wordStart: 1000,
  wordEnd: 1420,
  logoExitStart: 1650,
  logoExitEnd: 1950,
  pageStart: 1700,
  pageEnd: 2050,
  skipExit: 200,
  failsafe: SPLASH_FAILSAFE_MS,
  // Animacao completa: a logo parada (a da primeira pintura) some neste tempo, enquanto os circulos entram.
  staticFadeOut: 150,
  // Saida curta (componente atrasado ou movimento reduzido): so o fade.
  shortExit: 200,
  // Movimento reduzido: a logo parada fica visivel ate este instante (desde a abertura) e some com a saida curta.
  reducedVisible: 700,
} as const;

export const SPLASH_DOT_COUNT = 4;
export const SPLASH_DOT_SIZE = 100; // px, na largura de logo de 340 px; no celular escala junto com a logo
export const SPLASH_LOGO_MAX_WIDTH = 340; // px; a logo tem largura min(340px, 80vw)
export const SPLASH_LOGO_VW = 80;
export const SPLASH_PAGE_RISE = 10; // px
export const SPLASH_WORD_RISE = 6; // px
export const SPLASH_LOGO_EXIT_RISE = 0.12; // fracao da altura da logo
export const SPLASH_LOGO_EXIT_SCALE = 0.96;

export const SPLASH_DOT_COLORS = {
  light: ["#D9541E", "#111111", "#E3D8C6", "#F0C3AC"],
  dark: ["#D9541E", "#3A3C42", "#4A4C52", "#8C4A2E"],
} as const;

