import { after } from "next/server";
import { logUnexpectedError } from "@/lib/errors";

// Roda uma tarefa DEPOIS de a resposta ser enviada (next/server `after`),
// sem nunca derrubar nem atrasar a requisicao. Usado onde o tempo de resposta
// nao pode depender de um fato secreto (ex.: "esqueci minha senha" demorava
// mais quando a conta existia) e para trabalho de manutencao/auditoria.
//
// Fora de um escopo de requisicao do Next (testes de integracao que chamam o
// route handler direto) o `after` lanca; nesse caso a tarefa roda na hora e
// fica registrada em `pending`, para o teste esperar com flushBackgroundTasks().
const pending = new Set<Promise<void>>();

export function runAfterResponse(task: () => Promise<void>): void {
  const safe = async () => {
    try {
      await task();
    } catch (error) {
      logUnexpectedError("background", error);
    }
  };

  try {
    after(safe);
  } catch {
    const promise = safe().finally(() => pending.delete(promise));
    pending.add(promise);
  }
}

// So para testes: espera as tarefas que rodaram fora do escopo do Next.
export async function flushBackgroundTasks(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }
}
