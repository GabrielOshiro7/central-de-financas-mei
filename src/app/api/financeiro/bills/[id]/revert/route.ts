import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { revertBillSettlement } from "@/lib/finance/bills/mutations";

export const POST = apiRoute(
  { limit: "write" },
  async (_request, context: RouteContext<"/api/financeiro/bills/[id]/revert">, { business }) => {
    const { id } = await context.params;
    const result = await revertBillSettlement(business.id, id);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.error.includes("não encontrada") ? 404 : 400 }
      );
    }

    return NextResponse.json({ id: result.value.id });
  }
);
