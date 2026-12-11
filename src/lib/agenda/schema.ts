import { z } from "@/lib/zod";
import type { Currency } from "@prisma/client";
import { isIntegerCurrency } from "@/lib/money";
import { APPOINTMENT_TITLE_MAX_LENGTH } from "@/lib/agenda/options";
import { clientSchema } from "@/lib/clients/schema";
import { LIMITS, maxLengthMessage } from "@/lib/validation/limits";

// Validação dos parâmetros de URL do redesign do calendário (?month=,
// ?day=) - ano aceito 2000-2100 (requisito explícito), formato estrito
// "YYYY-MM"/"YYYY-MM-DD". Um parâmetro ausente ou inválido devolve `null` -
// quem chama cai para "hoje" nesse caso, nunca quebra a página.
const monthParamSchema = z
  .string()
  .regex(/^(\d{4})-(0[1-9]|1[0-2])$/)
  .refine((v) => {
    const year = Number(v.slice(0, 4));
    return year >= 2000 && year <= 2100;
  });

const dayParamSchema = z
  .string()
  .regex(/^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  .refine((v) => {
    const year = Number(v.slice(0, 4));
    return year >= 2000 && year <= 2100;
  });

export function parseMonthParam(value: unknown): { year: number; month: number } | null {
  if (typeof value !== "string") return null;
  const result = monthParamSchema.safeParse(value);
  if (!result.success) return null;
  const [year, month] = result.data.split("-").map(Number);
  return { year, month };
}

// Devolve a própria string "YYYY-MM-DD" (já é o formato usado como chave em
// toda a Agenda - agendaDateKey) em vez de um Date, para
// quem chama nunca precisar reconstruir o instante a partir de um fuso
// errado.
export function parseDayParam(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const result = dayParamSchema.safeParse(value);
  return result.success ? result.data : null;
}

// Um servico por linha - `position` NUNCA vem do cliente (evita gaps/
// duplicatas mandados pelo frontend); e sempre atribuido pelo backend como o
// indice do item no array (ver updateAppointment em mutations.ts).
const appointmentServiceInputSchema = z.object({
  productId: z.string().trim().max(LIMITS.id, maxLengthMessage(LIMITS.id)).min(1, "Selecione um serviço."),
});

const appointmentStatusForCreateValues = ["AGENDADO", "CONFIRMADO", "CONCLUIDO", "CANCELADO", "FALTOU"] as const;

// Payload de editar/remarcar um TIMED existente (desde a Agenda A6 nao ha
// criacao TIMED; a rota POST /api/agenda cria DAY) - startAt no formato de
// <input type="datetime-local"> ("YYYY-MM-DDTHH:mm"), SEMPRE interpretado
// no fuso da empresa (ver parseAgendaDateTimeInput em time.ts), nunca o
// fuso do navegador/servidor. `allowOverlap` so importa quando o backend ja
// devolveu uma lista de conflitos numa tentativa anterior (aviso, nao
// bloqueio - ver detectOverlap em calculations.ts).
export function appointmentInputSchema() {
  return z.object({
    clientId: z.string().trim().max(LIMITS.id, maxLengthMessage(LIMITS.id)).min(1, "Selecione um cliente."),
    startAt: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Formato de data/hora inválido."),
    services: z.array(appointmentServiceInputSchema).min(1, "Adicione ao menos um serviço.").max(LIMITS.services, `Use no máximo ${LIMITS.services} serviços.`),
    notes: z
      .string()
      .trim()
      .max(500, "A observação pode ter no máximo 500 caracteres.")
      .optional()
      .or(z.literal("")),
    allowOverlap: z.boolean().optional(),
  });
}

// --- Fluxo por dia (DAY, Agenda A3) ---------------------------------------

const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function moneyAmount(currency: Currency | null) {
  return z.coerce
    .number()
    .refine(Number.isFinite, "Valor inválido.")
    .refine((n) => !currency || !isIntegerCurrency(currency) || Number.isInteger(n), "Valores em iene não têm casas decimais.");
}

// Centavos inteiros (2 casas) - soma exata sem ponto flutuante, para comparar
// a soma das parcelas com o total. O backend grava com Decimal.
const toCents = (n: number) => Math.round(n * 100);

// Total do agendamento DAY em centavos inteiros (soma exata).
export function dayInputTotalCents(input: { services: { quantity: number; unitPrice: number }[] }): number {
  return input.services.reduce((sum, s) => sum + toCents(s.unitPrice) * s.quantity, 0);
}

// "Sem valor" (ex.: reuniao): total zero - sem servicos, ou so servicos de valor 0.
export function isNoValueDayInput(input: { services: { quantity: number; unitPrice: number }[] }): boolean {
  return dayInputTotalCents(input) === 0;
}

// Criar/editar um agendamento DAY. Espelha as CHECKs do banco
// (appointments_day_fields_check: dia obrigatorio; appointments_payment_coherence_check:
// categoria e pagamento ambos nulos ou ambos preenchidos;
// appointment_installments_amount_check: parcela > 0) e as regras das parcelas
// de venda: a vista = nenhuma parcela planejada (a unica parcela e o proprio
// dia, paga na conclusao); a prazo = 1+ parcelas, soma = total, vencimento >=
// dia do atendimento. `position` dos servicos e das parcelas nunca vem do
// cliente (indice do array, atribuido no backend).
//
// Regras que dependem do TOTAL (e por isso vivem aqui, nao no banco):
// - COM valor (total > 0): cliente, categoria de receita e condicao de
//   pagamento obrigatorios.
// - SEM valor (total = 0): categoria, pagamento e parcelas NAO sao exigidos
//   e, se vierem, sao IGNORADOS (nao sao gravados - ver dayAppointmentFields
//   em mutations.ts); cliente e servicos sao opcionais.
// - Sempre: ao menos um entre cliente, servico e titulo.
//
// clientWhatsapp (SO na criacao - a rota POST liga `allowClientWhatsapp`): WhatsApp do cliente escolhido, gravado
// na MESMA transacao do agendamento (createDayAppointment). Ausente = nao mexe no cadastro; "" = remove o WhatsApp
// do cliente; texto = grava. Mesmo schema (e limite) do campo whatsapp do clientSchema. Exige clientId. Na edicao
// (PATCH) o campo e recusado como desconhecido, como qualquer outro campo fora do schema (.strict()).
export function dayAppointmentInputSchema(currency: Currency | null, options: { allowClientWhatsapp?: boolean } = {}) {
  return z
    .object({
      clientWhatsapp: clientSchema().shape.whatsapp,
      clientId: z.string().trim().max(LIMITS.id, maxLengthMessage(LIMITS.id)).optional().or(z.literal("")),
      title: z
        .string()
        .trim()
        .max(APPOINTMENT_TITLE_MAX_LENGTH, `O título pode ter no máximo ${APPOINTMENT_TITLE_MAX_LENGTH} caracteres.`)
        .optional()
        .or(z.literal("")),
      scheduledOn: z.string().regex(DATE_KEY_REGEX, "Informe a data do atendimento."),
      services: z
        .array(
          z.object({
            productId: z.string().trim().max(LIMITS.id, maxLengthMessage(LIMITS.id)).min(1, "Selecione um serviço."),
            quantity: z.coerce.number().int("A quantidade deve ser um número inteiro.").min(1, "A quantidade precisa ser ao menos 1."),
            unitPrice: moneyAmount(currency).pipe(z.number().nonnegative("O valor do serviço não pode ser negativo.")),
          })
        )
        .optional()
        .default([]),
      categoryId: z.string().trim().max(LIMITS.id, maxLengthMessage(LIMITS.id)).optional().or(z.literal("")),
      paymentTiming: z.enum(["AVISTA", "APRAZO"], { message: "Escolha a condição de pagamento." }).optional(),
      paymentMethod: z.string().trim().max(50).optional().or(z.literal("")),
      installments: z
        .array(
          z.object({
            dueOn: z.string().regex(DATE_KEY_REGEX, "Data de vencimento inválida."),
            amount: moneyAmount(currency).pipe(z.number().positive("O valor da parcela precisa ser maior que zero.")),
          })
        )
        .optional()
        .default([]),
      notes: z.string().trim().max(500, "A observação pode ter no máximo 500 caracteres.").optional().or(z.literal("")),
    })
    .strict()
    .superRefine((data, ctx) => {
      if (data.clientWhatsapp !== undefined) {
        if (!options.allowClientWhatsapp) {
          ctx.addIssue({ code: "custom", message: "Campo não permitido: clientWhatsapp.", path: ["clientWhatsapp"] });
        } else if (!data.clientId) {
          ctx.addIssue({ code: "custom", message: "Selecione um cliente para informar o WhatsApp.", path: ["clientWhatsapp"] });
        }
      }

      const productIds = data.services.map((s) => s.productId);
      if (new Set(productIds).size !== productIds.length) {
        ctx.addIssue({ code: "custom", message: "O mesmo serviço foi adicionado duas vezes - use a quantidade.", path: ["services"] });
      }

      if (!data.clientId && data.services.length === 0 && !data.title) {
        ctx.addIssue({ code: "custom", message: "Informe ao menos um título, cliente ou serviço.", path: ["title"] });
        return;
      }

      const total = dayInputTotalCents(data);
      if (total === 0) return; // sem valor: nada de cliente/categoria/pagamento/parcelas a exigir

      if (!data.clientId) {
        ctx.addIssue({ code: "custom", message: "Selecione um cliente.", path: ["clientId"] });
      }
      if (!data.categoryId) {
        ctx.addIssue({ code: "custom", message: "Selecione uma categoria de receita.", path: ["categoryId"] });
      }
      if (!data.paymentTiming) {
        ctx.addIssue({ code: "custom", message: "Escolha a condição de pagamento.", path: ["paymentTiming"] });
        return;
      }

      if (data.paymentTiming === "AVISTA") {
        if (data.installments.length > 0) {
          ctx.addIssue({ code: "custom", message: "Pagamento à vista não tem parcelas.", path: ["installments"] });
        }
        return;
      }

      if (data.installments.length === 0) {
        ctx.addIssue({ code: "custom", message: "Informe ao menos uma parcela.", path: ["installments"] });
        return;
      }
      if (data.installments.some((i) => i.dueOn < data.scheduledOn)) {
        ctx.addIssue({ code: "custom", message: "O vencimento de uma parcela não pode ser antes do dia do atendimento.", path: ["installments"] });
      }
      const installmentsSum = data.installments.reduce((sum, i) => sum + toCents(i.amount), 0);
      if (installmentsSum !== total) {
        ctx.addIssue({ code: "custom", message: "A soma das parcelas não bate com o total do atendimento.", path: ["installments"] });
      }
    });
}

export type DayAppointmentInput = z.infer<ReturnType<typeof dayAppointmentInputSchema>>;

export function appointmentStatusChangeSchema() {
  return z.object({
    status: z.enum(appointmentStatusForCreateValues),
    // So relevante ao reabrir (CANCELADO/FALTOU -> AGENDADO), que reaplica a
    // checagem de sobreposicao - ignorado pelas demais transicoes.
    allowOverlap: z.boolean().optional(),
  });
}

// Desfazer uma conclusao (Agenda A4): o destino escolhido pelo usuario -
// AGENDADO = "concluí por engano", FALTOU = "o cliente não veio", CANCELADO.
export const UNDO_TARGETS = ["AGENDADO", "FALTOU", "CANCELADO"] as const;
export type UndoTarget = (typeof UNDO_TARGETS)[number];

export function undoCompletionSchema() {
  return z.object({ to: z.enum(UNDO_TARGETS, { message: "Escolha para qual situação o atendimento volta." }) }).strict();
}

// Item final de "concluir atendimento" - quantidade SEMPRE inteira (>0),
// diferente do item de venda geral (src/lib/sales/schema.ts), que so exige
// inteiro quando a moeda e sem casas decimais: um servico e sempre uma
// unidade discreta, nunca uma quantidade fracionaria (kg/horas), então a
// regra e mais estrita aqui de proposito, nao por acaso.
function completeItemSchema(currency: Currency | null) {
  return z.object({
    productId: z.string().trim().max(LIMITS.id, maxLengthMessage(LIMITS.id)).optional().or(z.literal("")),
    description: z.string().trim().max(LIMITS.shortText, maxLengthMessage(LIMITS.shortText)).min(1, "Digite a descrição do item."),
    quantity: z.coerce.number().int("A quantidade deve ser um número inteiro.").positive("A quantidade precisa ser maior que zero."),
    unitPrice: z.coerce
      .number()
      .nonnegative("O preço unitário não pode ser negativo.")
      .refine(
        (n) => !currency || !isIntegerCurrency(currency) || Number.isInteger(n),
        "Valores em iene não têm casas decimais."
      ),
  });
}

// Mesmo formato de parcela que Sales ja usa (dueDate/amount/paidNow) -
// reaproveitado, nao reinventado (ver instrucao explicita do prompt da
// Etapa 8: "reaproveite o schema/validação existente, não invente opções
// novas"). `dueDate` de uma parcela paidNow=true e ignorado pelo backend
// (completeAppointment sempre usa o dia do proprio atendimento nesse
// caso - ver resolveSaleDayFromAppointment em calculations.ts), mas o
// campo continua obrigatorio no schema pra manter o mesmo formato de
// instalments em toda a base.
function completeInstallmentSchema(currency: Currency | null) {
  return z.object({
    dueDate: z.string().max(LIMITS.date, maxLengthMessage(LIMITS.date)).refine((v) => !Number.isNaN(Date.parse(v)), "Data de vencimento inválida."),
    amount: z.coerce
      .number()
      .positive("O valor da parcela precisa ser maior que zero.")
      .refine(
        (n) => !currency || !isIntegerCurrency(currency) || Number.isInteger(n),
        "Valores em iene não têm casas decimais."
      ),
    paidNow: z.boolean().optional(),
  });
}

// Schema de "concluir atendimento" (Etapa 8, incremento 3). categoryId e
// SEMPRE exigido (decisao aprovada: usuario escolhe no modal, mesmo seletor
// REVENUE do formulario de venda - createSale/assertCategoryMatches
// revalidam de qualquer forma, isso aqui e so a forma do payload). O backend
// SEMPRE recalcula os totais a partir de items/installments - nunca confia
// em nenhum total computado no frontend.
export function appointmentCompleteSchema(currency: Currency | null) {
  return z
    .object({
      categoryId: z.string().trim().max(LIMITS.id, maxLengthMessage(LIMITS.id)).min(1, "Selecione uma categoria de receita."),
      items: z.array(completeItemSchema(currency)).min(1, "Adicione ao menos um item.").max(LIMITS.items, `Use no máximo ${LIMITS.items} itens.`),
      paymentMethod: z.string().trim().max(LIMITS.shortText, maxLengthMessage(LIMITS.shortText)).optional().or(z.literal("")),
      installments: z.array(completeInstallmentSchema(currency)).min(1, "Informe ao menos uma parcela.").max(LIMITS.installments, `Use no máximo ${LIMITS.installments} parcelas.`),
    })
    .superRefine((data, ctx) => {
      // Mesma restricao que o formulario de venda ja impoe estruturalmente
      // (SaleForm so envia paidNow=true quando ha EXATAMENTE 1 parcela e o
      // modo e "a vista") - aqui e validada explicitamente no backend, nao
      // so garantida pela UI, porque o formulario de conclusao da Agenda e
      // um caminho de entrada diferente e o backend nunca deve confiar
      // apenas na UI pra impor essa regra (mesmo principio de "nunca confia
      // em calculo do frontend" ja usado em toda a base).
      const paidNowCount = data.installments.filter((installment) => installment.paidNow).length;

      if (paidNowCount > 1) {
        ctx.addIssue({
          code: "custom",
          message: "Apenas uma parcela pode ser marcada como paga agora.",
          path: ["installments"],
        });
        return;
      }

      if (paidNowCount === 1 && data.installments.length !== 1) {
        ctx.addIssue({
          code: "custom",
          message: "Pagamento à vista só é permitido com uma única parcela.",
          path: ["installments"],
        });
      }
    });
}
