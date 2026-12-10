import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PENDING_API_ROUTES } from "./apiRoutePending";

// Toda rota de API autenticada (tudo em src/app/api fora de auth/) exporta seus metodos via
// apiRoute (src/lib/api/route.ts): autenticacao, reaceite legal, rate limit por usuario, empresa e
// erro 500 generico num lugar so. As rotas ainda nao migradas ficam em tests/unit/apiRoutePending.ts
// (lista que so encolhe). As de auth/ tem rate limit proprio, por e-mail e IP, e ficam de fora.
const API_DIR = join(process.cwd(), "src", "app", "api");
const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === "route.ts" ? [path] : [];
  });
}

const rel = (file: string) => relative(API_DIR, file).split("\\").join("/");
const files = routeFiles(API_DIR).map((file) => ({ path: rel(file), source: readFileSync(file, "utf8") }));
const covered = files.filter((f) => !f.path.startsWith("auth/"));
const pending = new Set(PENDING_API_ROUTES);

describe("varredura: rotas de API usam apiRoute", () => {
  it("encontra as rotas (sanidade)", () => {
    expect(files.length).toBeGreaterThan(40);
    expect(covered.length).toBeGreaterThan(30);
  });

  it("toda rota fora de auth/ e fora da lista de pendentes exporta os metodos via apiRoute", () => {
    const missing = covered.filter((f) => !pending.has(f.path) && !f.source.includes("apiRoute(")).map((f) => f.path);
    expect(missing, `Rotas sem apiRoute (use o wrapper de src/lib/api/route.ts): ${missing.join(", ")}`).toEqual([]);
  });

  it("nenhuma rota migrada exporta um metodo direto (export async function GET/POST/...)", () => {
    const direct = new RegExp(`export\\s+(async\\s+)?function\\s+(${METHODS})\\b`);
    const bad = covered.filter((f) => !pending.has(f.path) && direct.test(f.source)).map((f) => f.path);
    expect(bad, `Rotas migradas que ainda exportam funcao direta: ${bad.join(", ")}`).toEqual([]);
  });

  it("todo metodo exportado de uma rota migrada e um apiRoute(...) (sem export const GET = async ..., sem export { ... })", () => {
    const bad: string[] = [];
    for (const f of covered.filter((x) => !pending.has(x.path))) {
      const consts = [...f.source.matchAll(new RegExp(`export\\s+const\\s+(${METHODS})\\s*=\\s*(apiRoute\\s*[<(])?`, "g"))];
      if (consts.length === 0) bad.push(`${f.path} (nenhum metodo exportado)`);
      for (const m of consts) {
        // Vale `= apiRoute(` e `= apiRoute<...>(`, inclusive com a quebra de linha depois do "=".
        if (!m[2]) bad.push(`${f.path} (${m[1]})`);
      }
      if (/export\s*\{[^}]*\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/.test(f.source)) bad.push(`${f.path} (export { ... })`);
    }
    expect(bad).toEqual([]);
  });

  it("a lista de pendentes nao tem rota de auth/, duplicata, arquivo inexistente nem rota que ja usa apiRoute", () => {
    expect(PENDING_API_ROUTES.length).toBe(pending.size);
    const problems: string[] = [];
    for (const path of PENDING_API_ROUTES) {
      if (path.startsWith("auth/")) problems.push(`${path}: rotas de auth/ nao entram na lista`);
      if (!existsSync(join(API_DIR, path))) {
        problems.push(`${path}: nao existe mais (apague da lista)`);
        continue;
      }
      if (readFileSync(join(API_DIR, path), "utf8").includes("apiRoute(")) problems.push(`${path}: ja usa apiRoute (apague da lista)`);
    }
    expect(problems).toEqual([]);
  });
});
