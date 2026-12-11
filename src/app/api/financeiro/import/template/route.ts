import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { generateCsvTemplate, generateXlsxTemplate } from "@/lib/finance/templates";

// `business: "none"`: o modelo e um arquivo estatico, nao depende da empresa (a rota nunca a
// carregou); assim o comportamento de antes e mantido (so exige login e reaceite legal).
export const GET = apiRoute({ limit: "read", business: "none" }, async (request) => {
  const format = new URL(request.url).searchParams.get("format");

  if (format === "csv") {
    return new NextResponse(generateCsvTemplate(), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="template-lancamentos.csv"',
      },
    });
  }

  if (format === "xlsx") {
    const buffer = await generateXlsxTemplate();
    return new NextResponse(buffer as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="template-lancamentos.xlsx"',
      },
    });
  }

  return NextResponse.json({ error: "Formato inválido. Use csv ou xlsx." }, { status: 400 });
});
