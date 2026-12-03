import { describe, it, expect } from "vitest";
import { clientSchema } from "@/lib/clients/schema";
import { dayAppointmentInputSchema } from "@/lib/agenda/schema";
import { validateStep, type AppointmentDraft } from "@/lib/agenda/newAppointmentSteps";

// Onde a validade do telefone NAO e conferida (schemas: so o limite de tamanho) e onde e (passo 1 do popup, a partir do que
// o campo viu; o servidor, nas mutacoes - tests/unit/phone/phoneServer.test.ts e tests/integration/clients/phoneRules.test.ts).
const base = { name: "Fulano", clientType: "PESSOA_FISICA" as const };

describe("schemas: so o limite; a validade depende do valor salvo e fica nas mutacoes", () => {
  it("clientSchema aceita o texto (um numero antigo ou estranho ja salvo nao impede editar o resto)", () => {
    expect(clientSchema().safeParse({ ...base, phone: "+55 11 1234", whatsapp: "090-1234" }).success).toBe(true);
  });

  it("o limite de 40 caracteres continua", () => {
    const result = clientSchema().safeParse({ ...base, phone: `+55 ${"1".repeat(40)}` });
    expect(result.success ? [] : result.error.issues.map((i) => i.message)).toEqual(["Use no máximo 40 caracteres."]);
  });

  it("clientWhatsapp do agendamento: mesma coisa", () => {
    const schema = dayAppointmentInputSchema("BRL", { allowClientWhatsapp: true });
    expect(schema.safeParse({ scheduledOn: "2026-10-20", clientId: "c1", services: [], clientWhatsapp: "+55 11 1234" }).success).toBe(true);
  });
});

describe("passo 1 do popup", () => {
  const problem = "Número inválido para Brasil (+55).";
  const draft = (whatsapp: string, originalWhatsapp: string, whatsappProblem: string | null): AppointmentDraft => ({
    title: "", clientId: "c1", whatsapp, originalWhatsapp, whatsappProblem, rows: [], scheduledOn: "2026-11-20", notes: "", categoryId: "cat",
    paymentTiming: "AVISTA", paymentMethod: "", installments: [{ dueDateInput: "2026-11-20", amount: "" }],
  });

  it("WhatsApp mexido com problema visto pelo campo: erro junto do campo", () => {
    expect(validateStep("cliente", draft("+5511912", "", problem), 0, 2)).toEqual({ step: "cliente", message: problem, fieldId: "clientWhatsapp" });
  });

  it("sem problema, ou igual ao que veio do cadastro: passa", () => {
    expect(validateStep("cliente", draft("+55 11 91234 5678", "", null), 0, 2)).toBeNull();
    expect(validateStep("cliente", draft("090-1234", "090-1234", problem), 0, 2)).toBeNull();
    expect(validateStep("cliente", draft("", "+55 11 91234 5678", null), 0, 2)).toBeNull(); // apagado
  });
});
