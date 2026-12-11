import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api/route";
import { businessEditSchema } from "@/lib/onboarding/schema";
import { updateBusinessProfile } from "@/lib/onboarding/businessMutations";
import { recordAudit } from "@/lib/audit/record";

// Atualiza a empresa do usuario autenticado. O id da empresa nunca vem do
// cliente - e sempre resolvido via where: { userId: user.id }, entao nao ha
// como um usuario alterar os dados de outro mesmo manipulando o body/URL.
//
// Exige reautenticacao recente (step-up, mesma regra de excluir lancamento):
// a moeda e os dados da empresa afetam todos os valores do sistema, entao uma
// sessao roubada nao pode altera-los sem a senha. Verificado aqui no servidor,
// nao so no formulario (`elevated: true` do apiRoute: 403 REAUTH_REQUIRED, ver
// requireElevatedSession em guards.ts).
export const PATCH = apiRoute({ limit: "write", elevated: true }, async (request, _context, { user }) => {
  const body = await request.json().catch(() => null);
  const parsed = businessEditSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Dados inválidos." },
      { status: 400 }
    );
  }

  const result = await updateBusinessProfile(user.id, parsed.data);
  if (!result.ok) {
    const status = result.error === "Empresa não encontrada." ? 404 : 409;
    return NextResponse.json({ error: result.error }, { status });
  }

  recordAudit({
    action: "BUSINESS_UPDATED",
    userId: user.id,
    businessId: result.business.id,
    request,
    metadata: { fields: Object.keys(parsed.data) },
  });
  return NextResponse.json({ business: result.business });
});
