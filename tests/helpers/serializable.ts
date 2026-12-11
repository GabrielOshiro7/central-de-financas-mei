import { expect } from "vitest";
import { Prisma } from "@prisma/client";

// Garante que o DTO e "plano": nenhum Decimal, Date ou instancia de classe em qualquer profundidade, nenhum
// numero nao finito, e o round-trip por JSON devolve exatamente o mesmo valor.
export function expectSerializable(dto: unknown): void {
  const problems: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (value === null || value === undefined) return;
    if (Prisma.Decimal.isDecimal(value)) return void problems.push(`${path}: Decimal`);
    if (value instanceof Date) return void problems.push(`${path}: Date`);
    if (Array.isArray(value)) return value.forEach((item, i) => walk(item, `${path}[${i}]`));
    if (typeof value === "object") {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return void problems.push(`${path}: instancia de ${proto.constructor?.name}`);
      for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`);
      return;
    }
    if (typeof value === "number" && !Number.isFinite(value)) problems.push(`${path}: numero nao finito`);
    if (typeof value === "function" || typeof value === "bigint" || typeof value === "symbol") problems.push(`${path}: ${typeof value}`);
  };
  walk(dto, "dto");
  expect(problems).toEqual([]);
  expect(JSON.parse(JSON.stringify(dto))).toEqual(dto);
}
