import type { Page } from "@playwright/test";

// Espera TODAS as animacoes e transicoes CSS finitas da pagina terminarem (document.getAnimations() cobre CSS
// transitions, CSS animations e Web Animations). Chame logo antes de rodar o axe.
//
// Por que: o axe le a cor COMPUTADA de cada elemento. Logo depois de uma interacao (clicar num botao de alternancia,
// abrir um modal, trocar de tema) o botao ainda esta no meio de um `transition` de cor, e a cor computada naquele
// instante e uma mistura entre a de antes e a de depois (ex.: #b7b8ba sobre #525458, contraste 3,82). O resultado
// dependia de em que quadro o axe caia. Esperando as transicoes acabarem, o axe mede o estado final, o mesmo que
// o usuario ve parado. Nao e um timeout: resolve assim que a ultima animacao termina.
//
// Animacoes infinitas (spinners) nunca terminam, entao ficam de fora. Se uma animacao e cancelada no caminho
// (elemento removido), `finished` rejeita: Promise.allSettled trata isso como "terminou". Como uma animacao pode
// nascer durante a espera, repete ate nao sobrar nenhuma (com um limite de voltas).
export async function settleAnimations(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const finite = () =>
      document.getAnimations().filter((animation) => {
        const timing = animation.effect?.getComputedTiming();
        return timing !== undefined && timing.iterations !== Infinity && animation.playState !== "finished" && animation.playState !== "idle";
      });
    for (let round = 0; round < 10; round++) {
      const pending = finite();
      if (pending.length === 0) break;
      await Promise.allSettled(pending.map((animation) => animation.finished));
    }
    // Um quadro para o estilo refletir o estado final antes de o axe medir.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}
