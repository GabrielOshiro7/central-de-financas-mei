import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth/cookies";
import { previewImport } from "@/lib/finance/importPreview";
import { legalReacceptBlock } from "@/lib/legal/apiGate";
import { MAX_IMPORT_FILE_SIZE_BYTES } from "@/lib/finance/importParsing";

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

  const formData = await request.formData().catch(() => null);
  const file = formData?.get("file");
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "Selecione um arquivo para importar." }, { status: 400 });
  }

  const name = file.name.toLowerCase();
  const format = name.endsWith(".csv") ? "csv" : name.endsWith(".xlsx") ? "xlsx" : null;
  if (!format) {
    return NextResponse.json(
      { error: "Formato de arquivo não suportado. Envie um arquivo .csv ou .xlsx." },
      { status: 400 }
    );
  }

  // Confere o tamanho ANTES de ler o arquivo para a memoria (o limite de
  // MAX_IMPORT_FILE_SIZE_BYTES em importParsing so rodava depois do
  // arrayBuffer()).
  if (file.size > MAX_IMPORT_FILE_SIZE_BYTES) {
    return NextResponse.json(
      { error: `O arquivo é grande demais (máximo de ${MAX_IMPORT_FILE_SIZE_BYTES / (1024 * 1024)} MB).` },
      { status: 413 }
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await previewImport(business.id, business.currency, business.timezone, buffer, format);

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }

  return NextResponse.json(result);
}
