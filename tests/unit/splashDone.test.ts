// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { SPLASH_ON_CLASS, whenSplashDone } from "@/lib/splash";

// A animacao de entrada da landing espera o splash sair (src/components/landing/useHeroEntranceAnimation.ts).
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const element = (classes: string) => {
  const el = document.createElement("div");
  el.className = classes;
  return el;
};

describe("whenSplashDone", () => {
  it("sem splash: chama na hora", () => {
    const done = vi.fn();
    whenSplashDone(done, element("h-full"));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("com splash: espera a classe sair e chama uma unica vez (outras mudancas de classe nao contam)", async () => {
    const root = element(SPLASH_ON_CLASS);
    const done = vi.fn();
    whenSplashDone(done, root);
    root.classList.add("splash-lock");
    root.classList.remove("splash-lock");
    await tick();
    expect(done).not.toHaveBeenCalled();
    root.classList.remove(SPLASH_ON_CLASS);
    await tick();
    root.classList.add("outra");
    await tick();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("cancelar (desmontagem) desiste da espera", async () => {
    const root = element(SPLASH_ON_CLASS);
    const done = vi.fn();
    whenSplashDone(done, root)();
    root.classList.remove(SPLASH_ON_CLASS);
    await tick();
    expect(done).not.toHaveBeenCalled();
  });
});
