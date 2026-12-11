import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });

// Log do Prisma. Em desenvolvimento, completo (os dados sao do proprio desenvolvedor). Fora dele, a
// mensagem de erro do Prisma pode repetir os valores da query (nome, telefone, e-mail de cliente), e o
// erro de qualquer forma sobe para o codigo, que o registra sem esses valores (logUnexpectedError em
// src/lib/errors.ts). Entao aqui so fica um aviso de que houve erro, sem a mensagem.
function createPrismaClient(): PrismaClient {
  if (process.env.NODE_ENV === "development") {
    return new PrismaClient({ adapter, log: ["warn", "error"] });
  }
  const client = new PrismaClient({ adapter, log: [{ emit: "event", level: "error" }] });
  client.$on("error", (event) => {
    console.error(`[prisma] erro no banco (${event.target}); detalhe omitido do log de proposito.`);
  });
  return client as unknown as PrismaClient;
}

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
