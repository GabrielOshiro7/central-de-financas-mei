import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { previewImport } from "@/lib/finance/importPreview";
import { MAX_IMPORT_FILE_SIZE_BYTES } from "@/lib/finance/importParsing";

export const POST = apiRoute({ limit: "import" }, async (request, _context, { business }) => {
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
});
