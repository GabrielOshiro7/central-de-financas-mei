import { Prisma } from "@prisma/client";

// Serializacao de DTOs de pagina (contrato backend x frontend, ver CLAUDE.md):
// o loader de uma pagina devolve so dados "planos" - Decimal vira string, Date
// vira string ISO (instante), nada de classe. Assim o DTO passa pelo
// JSON.stringify e pela fronteira servidor -> componente cliente sem surpresa.
//
// Dia de calendario (@db.Date) NAO passa por aqui: o loader o converte antes
// para "YYYY-MM-DD" (dbDateToKey). Esta funcao so cuida do que sobrar
// (Decimal e instantes) quando o DTO reaproveita o formato de uma query.
type Decimal = Prisma.Decimal;

export type Serialized<T> = T extends Decimal
  ? string
  : T extends Date
    ? string
    : T extends readonly (infer U)[]
      ? Serialized<U>[]
      : T extends object
        ? { [K in keyof T]: Serialized<T[K]> }
        : T;

// Decimal -> texto em notacao normal (nunca "1e-7"); zero negativo vira "0".
export function decimalToString(value: Decimal): string {
  return value.isZero() ? "0" : value.toFixed();
}

export function serializeForClient<T>(value: T): Serialized<T> {
  return serializeValue(value) as Serialized<T>;
}

function serializeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Prisma.Decimal.isDecimal(value)) return decimalToString(value as Decimal);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serializeValue);
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      // Instancia de classe que nao e Decimal/Date: nao sabemos serializar - melhor falhar alto do
      // que deixar vazar um objeto estranho para o cliente.
      throw new TypeError(`serializeForClient: objeto nao serializavel (${proto.constructor?.name ?? "desconhecido"})`);
    }
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, serializeValue(item)]));
  }
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    throw new TypeError(`serializeForClient: ${typeof value} nao serializavel`);
  }
  return value;
}
