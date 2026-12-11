import { Prisma, type ProductType } from "@prisma/client";
import { prisma } from "@/lib/db";

const { Decimal } = Prisma;

export type MutationResult<T> = { ok: true; value: T } | { ok: false; error: string };

type Db = Prisma.TransactionClient | typeof prisma;

// Confere que TODOS os produtos referenciados (itens de venda) sao da empresa.
// O productId vem do cliente; sem esta checagem uma venda podia apontar para o
// produto de outra empresa e a tela da venda mostrava o nome dele (vazamento
// entre empresas - mesmo molde de assertClientBelongsToBusiness). Nao exige
// produto ativo: editar uma venda antiga cujo produto foi desativado depois
// tem que continuar funcionando. Ids vazios/ausentes (item digitado a mao,
// sem produto do catalogo) sao ignorados.
export async function assertProductsBelongToBusiness(
  businessId: string,
  productIds: Array<string | null | undefined>,
  db: Db = prisma
): Promise<string | null> {
  const ids = [...new Set(productIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return null;

  const found = await db.product.count({ where: { id: { in: ids }, businessId } });
  if (found !== ids.length) return "Produto não encontrado.";
  return null;
}

export type ProductInput = {
  name: string;
  description?: string | null;
  defaultPrice?: number | string | null;
  type?: ProductType;
  durationMinutes?: number | null;
};

export async function createProduct(businessId: string, input: ProductInput): Promise<MutationResult<{ id: string }>> {
  const product = await prisma.product.create({
    data: {
      businessId,
      name: input.name,
      description: input.description || null,
      defaultPrice: input.defaultPrice !== null && input.defaultPrice !== undefined ? new Decimal(input.defaultPrice) : null,
      type: input.type ?? "PRODUTO",
      durationMinutes: input.durationMinutes ?? null,
    },
    select: { id: true },
  });

  return { ok: true, value: product };
}
