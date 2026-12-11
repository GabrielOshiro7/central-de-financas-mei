import { afterEach, describe, expect, it, vi } from "vitest";
import { DomainError, GENERIC_ERROR_MESSAGE, logUnexpectedError, toClientErrorMessage } from "@/lib/errors";

// Log de erros inesperados sem dado pessoal de cliente: erro do Prisma loga so nome/codigo/modelo/campos;
// os demais mantem mensagem e pilha.
afterEach(() => vi.restoreAllMocks());

const prismaValidation = () =>
  Object.assign(
    new Error('Invalid `prisma.client.create()` invocation:\n  data: { name: "Maria Silva", phone: "+55 11 91234-5678", email: "maria@example.com", document: "123.456.789-09", notes: "alergia" }'),
    { name: "PrismaClientValidationError" }
  );

describe("toClientErrorMessage / logUnexpectedError", () => {
  it("erro do Prisma: o log NAO traz os valores da consulta (nem como argumento extra)", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(toClientErrorMessage(prismaValidation(), "clientes")).toBe(GENERIC_ERROR_MESSAGE);
    const logged = JSON.stringify(spy.mock.calls);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toHaveLength(1); // so a linha de texto, sem o objeto Error
    expect(logged).toContain("clientes");
    expect(logged).toContain("PrismaClientValidationError");
    expect(logged).not.toMatch(/Maria|91234|maria@|123\.456|alergia|invocation/);
  });

  it("erro conhecido do Prisma: nome, codigo, modelo e campos", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = Object.assign(new Error("Unique constraint failed on the fields: (`email`) valor maria@example.com"), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
      meta: { modelName: "Client", target: ["email"] },
    });
    logUnexpectedError("clientes", error);
    expect(String(spy.mock.calls[0][0])).toContain("PrismaClientKnownRequestError [P2002] modelo=Client campos=email");
    expect(JSON.stringify(spy.mock.calls)).not.toContain("maria@");
  });

  it("erro comum: segue logando o proprio erro (mensagem e pilha)", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("falha qualquer");
    expect(toClientErrorMessage(error, "vendas")).toBe(GENERIC_ERROR_MESSAGE);
    expect(spy.mock.calls[0][1]).toBe(error);
  });

  it("DomainError repassa a mensagem e nao loga", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(toClientErrorMessage(new DomainError("Cliente não encontrado."), "x")).toBe("Cliente não encontrado.");
    expect(spy).not.toHaveBeenCalled();
  });
});
