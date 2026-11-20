import { z } from "@/lib/zod";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth/cookies";
import { confirmImport } from "@/lib/finance/importConfirm";
import { legalReacceptBlock } from "@/lib/legal/apiGate";
import { recordAudit } from "@/lib/audit/record";
import { MAX_IMPORT_ROWS } from "@/lib/finance/importParsing";
import { LIMITS, maxLengthMessage } from "@/lib/validation/limits";

const categoryDecisionSchema = z.discriminatedUnion("action", [
  z.object({ key: z.string().min(1).max(LIMITS.shortText * 2), action: z.literal("create") }),
  z.object({
    key: z.string().min(1).max(LIMITS.shortText * 2),
    action: z.literal("map"),
    mapToCategoryId: z.string().min(1).max(LIMITS.id),
  }),
]);

const confirmSchema = z.object({
  duplicateAction: z.enum(["skip", "import_anyway"]),
  categoryDecisions: z.array(categoryDecisionSchema).max(1000, "Decisões de categoria demais.").default([]),
  rows: z
    .array(
      z.object({
        rowNumber: z.number().int(),
        data: z.string().max(LIMITS.date, maxLengthMessage(LIMITS.date)).default(""),
        tipo: z.string().max(LIMITS.shortText, maxLengthMessage(LIMITS.shortText)).default(""),
        categoria: z.string().max(LIMITS.shortText, maxLengthMessage(LIMITS.shortText)).default(""),
        descricao: z.string().max(LIMITS.longText, maxLengthMessage(LIMITS.longText)).default(""),
        valor: z.string().max(LIMITS.shortText, maxLengthMessage(LIMITS.shortText)).default(""),
        observacao: z.string().max(LIMITS.longText, maxLengthMessage(LIMITS.longText)).default(""),
      })
    )
    .min(1, "Nenhum lançamento para importar.")
    // Antes so o preview limitava as linhas; o confirm aceitava qualquer
    // quantidade.
    .max(MAX_IMPORT_ROWS, `Máximo de ${MAX_IMPORT_ROWS} linhas por importação.`),
});

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  const legalBlock = legalReacceptBlock(user);
  if (legalBlock) return legalBlock;

  const business = await prisma.business.findUnique({ where: { userId: user.id } });
  if (!business) {
    return NextResponse.json({ error: "Empresa não encontrada." }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const parsed = confirmSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const result = await confirmImport(
    business.id,
    user.id,
    business.currency,
    business.timezone,
    parsed.data.rows,
    parsed.data.duplicateAction,
    parsed.data.categoryDecisions
  );

  recordAudit({
    action: "IMPORT_CONFIRMED",
    userId: user.id,
    businessId: business.id,
    request,
    metadata: { rows: parsed.data.rows.length, inserted: result.inserted, skippedDuplicates: result.skippedDuplicates },
  });
  return NextResponse.json(result);
}
