import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { GENERIC_ERROR_MESSAGE } from "@/lib/errors";
import { undoAppointmentCompletion } from "@/lib/agenda/undoCompletion";
import { completeAppointment } from "@/lib/agenda/mutations";
import { completeDayAppointment } from "@/lib/agenda/dayCompletion";
import { clockFor } from "@/lib/time/zoned";

// Seguranca, fase 2: o catch das transacoes da agenda devolvia error.message
// para o cliente, inclusive de erros do Prisma (nomes de tabela/coluna/query).
const INTERNAL = 'Invalid `prisma.appointment.updateMany()` invocation: relation "appointments" column "secret_col" violates constraint';

describe("agenda: erros internos nao chegam ao cliente", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function failTransactionWithInternalError() {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error(INTERNAL));
  }

  it("desfazer conclusao: erro inesperado vira mensagem generica", async () => {
    failTransactionWithInternalError();
    const result = await undoAppointmentCompletion(randomUUID(), randomUUID(), "AGENDADO");
    expect(result).toEqual({ ok: false, error: GENERIC_ERROR_MESSAGE });
    expect(JSON.stringify(result)).not.toContain("secret_col");
  });

  it("concluir atendimento (com horario): erro inesperado vira mensagem generica", async () => {
    failTransactionWithInternalError();
    const result = await completeAppointment(randomUUID(), randomUUID(), randomUUID(), {} as never, "Asia/Tokyo" as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe(GENERIC_ERROR_MESSAGE);
  });

  it("concluir atendimento (por dia): erro inesperado vira mensagem generica", async () => {
    failTransactionWithInternalError();
    const clock = clockFor({ timezone: "Asia/Tokyo" } as never);
    const result = await completeDayAppointment(randomUUID(), randomUUID(), clock);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe(GENERIC_ERROR_MESSAGE);
  });

  it("o erro real continua indo para o log do servidor", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error(INTERNAL));
    await undoAppointmentCompletion(randomUUID(), randomUUID(), "AGENDADO");
    expect(log).toHaveBeenCalled();
  });

  it("erro de regra de negocio (DomainError) continua com a mensagem original", async () => {
    const result = await undoAppointmentCompletion(randomUUID(), randomUUID(), "AGENDADO");
    expect(result).toEqual({ ok: false, error: "Agendamento não encontrado." });
  });
});
