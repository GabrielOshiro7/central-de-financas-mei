import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { apiRoute } from "@/lib/api/route";
import { profileSchema } from "@/lib/validation/auth";
import { recordAudit } from "@/lib/audit/record";

// Atualiza so o nome. O e-mail nao e editavel por aqui (ver comentario de
// profileSchema em src/lib/validation/auth.ts).
export const PATCH = apiRoute({ limit: "write", business: "none" }, async (request, _context, { user }) => {
  const body = await request.json().catch(() => null);
  const parsed = profileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { name: parsed.data.name },
    select: { name: true, email: true },
  });

  recordAudit({ action: "PROFILE_UPDATED", userId: user.id, request, metadata: { fields: ["name"] } });
  return NextResponse.json({ user: updated });
});
