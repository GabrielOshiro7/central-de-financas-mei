import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Fronteira do JavaScript do navegador: a partir de cada componente "use client", seguindo SO os imports estaticos que geram
// codigo (nao os `import type` nem o import() sob demanda):
//  - nada chega ao metadata "max" (phoneServer.ts / libphonenumber-js/max): ele e so do servidor;
//  - so o PhoneInputField chega a libphonenumber-js ("min"), e ele so entra por import() sob demanda.
const SRC = resolve(__dirname, "../../../src");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(dir, entry.name)] : []));
}

// "import ... from 'x'", "export ... from 'x'" e "import 'x'"; ignora os que so trazem tipos.
function staticImports(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(/^\s*(?:import|export)\s+(type\s+)?([^;'"]*?)\s*from\s+["']([^"']+)["']/gm)) {
    const [, typeOnly, clause, specifier] = match;
    if (typeOnly) continue;
    const named = clause.match(/^\{([\s\S]*)\}$/);
    if (named && named[1].split(",").map((s) => s.trim()).filter(Boolean).every((s) => s.startsWith("type "))) continue;
    out.push(specifier);
  }
  for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) out.push(match[1]);
  return out;
}

function resolveLocal(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? join(SRC, specifier.slice(2)) : specifier.startsWith(".") ? resolve(dirname(from), specifier) : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate;
  }
  return null;
}

// Todos os modulos (arquivos locais e pacotes) alcancados estaticamente a partir de um arquivo.
function reach(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  const reached = new Set<string>();
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const specifier of staticImports(readFileSync(file, "utf8"))) {
      const local = resolveLocal(file, specifier);
      if (local) {
        reached.add(relative(SRC, local).replaceAll("\\", "/"));
        queue.push(local);
      } else reached.add(specifier);
    }
  }
  return reached;
}

const clientComponents = files(SRC).filter((file) => /^\s*["']use client["']/.test(readFileSync(file, "utf8")));
const name = (file: string) => relative(SRC, file).replaceAll("\\", "/");

describe("fronteira do pacote do navegador (telefone)", () => {
  it("sanidade: acha os componentes de cliente e enxerga os imports", () => {
    expect(clientComponents.length).toBeGreaterThan(20);
    const field = reach(join(SRC, "components/ui/PhoneInputField.tsx"));
    expect(field.has("lib/phone/phone.ts")).toBe(true);
    expect(field.has("libphonenumber-js/min")).toBe(true);
    expect(reach(join(SRC, "lib/clients/contactLinks.ts")).has("libphonenumber-js/max")).toBe(true);
  });

  it("nenhum componente de cliente alcanca o metadata 'max' (so servidor)", () => {
    const offenders = clientComponents.filter((file) => {
      const modules = reach(file);
      return modules.has("lib/phone/phoneServer.ts") || [...modules].some((m) => /^libphonenumber-js\/max/.test(m));
    });
    expect(offenders.map(name)).toEqual([]);
  });

  it("so o PhoneInputField alcanca a libphonenumber-js; o resto o carrega sob demanda", () => {
    const offenders = clientComponents.filter((file) => name(file) !== "components/ui/PhoneInputField.tsx" && [...reach(file)].some((m) => m.startsWith("libphonenumber-js") || m === "lib/phone/phone.ts" || m === "components/ui/PhoneInputField.tsx"));
    expect(offenders.map(name)).toEqual([]);
  });
});
