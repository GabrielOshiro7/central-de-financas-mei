import { describeError } from "@/lib/logging";

// Erros de REGRA DE NEGOCIO que podem ser mostrados ao usuario.
//
// Varias transacoes (agenda) usam `throw` para abortar e desfazer tudo, e o
// catch devolvia `error.message` ao cliente - inclusive para erros do Prisma
// e bugs, cujas mensagens trazem nomes de tabelas, colunas e trechos de query
// (seguranca, fase 2). Agora so uma DomainError tem a mensagem repassada;
// qualquer outro erro vira a mensagem generica abaixo e o detalhe fica so no
// log do servidor.
export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DomainError";
  }
}

export const GENERIC_ERROR_MESSAGE = "Não foi possível concluir a operação. Tente novamente.";

// Registra no log do servidor um erro inesperado SEM vazar dado pessoal (seguranca, fase 3). Erros do
// Prisma (PrismaClientValidationError, KnownRequestError...) trazem na mensagem o trecho da consulta e os
// VALORES enviados (nome, telefone, e-mail, observacoes do cliente...): para eles loga so nome, codigo e
// modelo/campos (describeError). Os demais erros seguem com a mensagem e a pilha completas, que ajudam
// a depurar e nao carregam dados de cliente.
export function logUnexpectedError(context: string, error: unknown): void {
  if (error instanceof Error && error.name.startsWith("PrismaClient")) {
    console.error(`[${context}] erro inesperado: ${describeError(error)}`);
    return;
  }
  console.error(`[${context}] erro inesperado:`, error);
}

// Converte um erro capturado em mensagem segura para o cliente. Valores que
// nao sao Error sao relancados (comportamento anterior).
export function toClientErrorMessage(error: unknown, context: string): string {
  if (error instanceof DomainError) return error.message;
  if (error instanceof Error) {
    logUnexpectedError(context, error);
    return GENERIC_ERROR_MESSAGE;
  }
  throw error;
}
