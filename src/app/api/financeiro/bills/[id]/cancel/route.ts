import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { cancelBill } from "@/lib/finance/bills/mutations";

export const POST = apiRoute(
  { limit: "write" },
  async (_request, context: RouteContext<"/api/financeiro/bills/[id]/cancel">, { business }) => {
    const { id } = await context.params;
    const result = await cancelBill(business.id, id);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.error.includes("não encontrada") ? 404 : 400 }
      );
    }

    return NextResponse.json({ id: result.value.id });
  }
);
