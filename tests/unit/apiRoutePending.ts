// Rotas de API (relativas a src/app/api) que AINDA NAO usam apiRoute (src/lib/api/route.ts).
// O teste tests/unit/apiRouteSweep.test.ts exige apiRoute em toda rota fora de auth/, exceto estas.
// A lista so pode ENCOLHER: ao migrar uma rota, apague a linha aqui (o teste falha se uma rota da
// lista ja usa apiRoute, ou se o arquivo nao existe mais). Quando esvaziar, apague este arquivo.
// Tres blocos separados para a migracao correr em paralelo sem conflito de merge.

// Bloco 1: financeiro/.
export const PENDING_FINANCEIRO_ROUTES: readonly string[] = [
  "financeiro/bills/[id]/cancel/route.ts",
  "financeiro/bills/[id]/revert/route.ts",
  "financeiro/bills/[id]/route.ts",
  "financeiro/bills/[id]/settle/route.ts",
  "financeiro/bills/recurring/[id]/active/route.ts",
  "financeiro/bills/recurring/[id]/route.ts",
  "financeiro/bills/recurring/route.ts",
  "financeiro/bills/route.ts",
  "financeiro/categories/route.ts",
  "financeiro/import/confirm/route.ts",
  "financeiro/import/preview/route.ts",
  "financeiro/import/template/route.ts",
  "financeiro/recurring/[id]/active/route.ts",
  "financeiro/recurring/[id]/route.ts",
  "financeiro/recurring/route.ts",
  "financeiro/transactions/route.ts",
];

// Bloco 2: vendas, agenda, clientes e produtos.
export const PENDING_OPERACAO_ROUTES: readonly string[] = [
  "agenda/[id]/complete/route.ts",
  "agenda/[id]/route.ts",
  "agenda/[id]/status/route.ts",
  "agenda/[id]/undo/route.ts",
  "agenda/new-form-data/route.ts",
  "agenda/route.ts",
  "clientes/[id]/active/route.ts",
  "clientes/[id]/route.ts",
  "clientes/route.ts",
  "clientes/search/route.ts",
  "produtos/route.ts",
  "vendas/[id]/cancel/route.ts",
  "vendas/[id]/complete/route.ts",
  "vendas/[id]/confirm/route.ts",
  "vendas/[id]/route.ts",
  "vendas/route.ts",
];

// Bloco 3: conta, empresa, insights, legal e onboarding.
export const PENDING_CONTA_ROUTES: readonly string[] = [
  "account/profile/route.ts",
  "account/theme/route.ts",
  "business/opening-balance/route.ts",
  "business/route.ts",
  "business/timezone/route.ts",
  "insights/read/route.ts",
  "insights/route.ts",
  "legal/accept/route.ts",
  "onboarding/answer/route.ts",
  "onboarding/complete/route.ts",
];

export const PENDING_API_ROUTES: readonly string[] = [
  ...PENDING_FINANCEIRO_ROUTES,
  ...PENDING_OPERACAO_ROUTES,
  ...PENDING_CONTA_ROUTES,
];
