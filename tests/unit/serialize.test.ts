import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import { decimalToString, serializeForClient, type Serialized } from "@/lib/serialize";
import { expectSerializable } from "../helpers/serializable";

const { Decimal } = Prisma;

describe("decimalToString", () => {
  it("usa notacao normal, sem expoente, e zero sem sinal", () => {
    expect(decimalToString(new Decimal("10.50"))).toBe("10.5");
    expect(decimalToString(new Decimal("1000"))).toBe("1000");
    expect(decimalToString(new Decimal("0.0000001"))).toBe("0.0000001");
    expect(decimalToString(new Decimal("1e21"))).toBe("1000000000000000000000");
    expect(decimalToString(new Decimal("-0"))).toBe("0");
    expect(decimalToString(new Decimal("-12.34"))).toBe("-12.34");
  });
});

describe("serializeForClient", () => {
  it("converte Decimal em string e Date em ISO, em qualquer profundidade", () => {
    const input = {
      total: new Decimal("12.30"),
      when: new Date("2026-06-10T15:00:00.000Z"),
      nested: { list: [{ amount: new Decimal(5), maybe: null as Prisma.Decimal | null }] },
      label: "ok",
      count: 3,
      flag: true,
    };
    const output: Serialized<typeof input> = serializeForClient(input);

    expect(output).toEqual({
      total: "12.3",
      when: "2026-06-10T15:00:00.000Z",
      nested: { list: [{ amount: "5", maybe: null }] },
      label: "ok",
      count: 3,
      flag: true,
    });
    expectSerializable(output);
  });

  it("recusa instancia de classe desconhecida em vez de deixa-la vazar", () => {
    class Segredo {
      valor = 1;
    }
    expect(() => serializeForClient({ x: new Segredo() })).toThrow(/nao serializavel/);
    expect(() => serializeForClient({ x: () => 1 })).toThrow(/nao serializavel/);
  });
});

describe("expectSerializable (a checagem dos testes de loader)", () => {
  it("aceita dados planos", () => {
    expect(() => expectSerializable({ a: "x", b: [1, 2, { c: null }], d: true })).not.toThrow();
  });

  it("rejeita Decimal, Date, classe e numero nao finito", () => {
    expect(() => expectSerializable({ a: new Decimal(1) })).toThrow();
    expect(() => expectSerializable({ a: new Date() })).toThrow();
    expect(() => expectSerializable({ a: new Map() })).toThrow();
    expect(() => expectSerializable({ a: [Number.NaN] })).toThrow();
  });
});
