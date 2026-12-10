import crypto from "crypto";
import type { AuditAction, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getClientIp } from "@/lib/http";
import { runAfterResponse } from "@/lib/background";
import { logUnexpectedError } from "@/lib/errors";

// Trilha de auditoria de seguranca (fase 2). Regras:
// - NUNCA lanca: uma falha de auditoria (banco fora, etc.) nao pode derrubar
//   login, troca de senha nem nenhuma outra acao. O erro vai so para o log.
// - NUNCA grava segredo: senha, token e dado pessoal em texto puro ficam de
//   fora. O e-mail digitado em um login falho entra so como hash (emailHash)
//   para nao virar um despejo de e-mails (e de senhas digitadas no campo
//   errado). Alem disso, qualquer chave de metadata com cara de segredo e
//   descartada aqui, mesmo que um chamador a envie por engano.
// - Roda depois da resposta (runAfterResponse), sem atrasar a requisicao.
const USER_AGENT_MAX = 200;
const SECRET_KEY = /pass|senha|token|secret|cookie|authorization/i;

export type AuditEvent = {
  action: AuditAction;
  userId?: string | null;
  businessId?: string | null;
  /** Usada so para extrair IP e User-Agent. */
  request?: Request;
  metadata?: Record<string, unknown>;
};

export function emailHash(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function sanitizeMetadata(metadata: Record<string, unknown> | undefined): Prisma.InputJsonValue | undefined {
  if (!metadata) return undefined;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (!SECRET_KEY.test(key)) safe[key] = value;
  }
  return Object.keys(safe).length > 0 ? (safe as Prisma.InputJsonValue) : undefined;
}

// Le IP e User-Agent AGORA: o Request pode nao estar mais disponivel quando a
// gravacao rodar depois da resposta.
function toRow(event: AuditEvent): Prisma.AuditLogUncheckedCreateInput {
  return {
    action: event.action,
    userId: event.userId ?? null,
    businessId: event.businessId ?? null,
    ip: event.request ? getClientIp(event.request) : null,
    userAgent: event.request?.headers.get("user-agent")?.slice(0, USER_AGENT_MAX) ?? null,
    metadata: sanitizeMetadata(event.metadata),
  };
}

async function persist(row: Prisma.AuditLogUncheckedCreateInput): Promise<void> {
  try {
    await prisma.auditLog.create({ data: row });
  } catch (error) {
    logUnexpectedError(`audit ${row.action}`, error);
  }
}

// Grava na hora (e espera). Para quem ja roda dentro de uma tarefa em segundo
// plano ou nos testes.
export async function writeAuditLog(event: AuditEvent): Promise<void> {
  await persist(toRow(event));
}

// Agenda a gravacao para depois da resposta, sem atrasar a requisicao.
export function recordAudit(event: AuditEvent): void {
  const row = toRow(event);
  runAfterResponse(() => persist(row));
}
