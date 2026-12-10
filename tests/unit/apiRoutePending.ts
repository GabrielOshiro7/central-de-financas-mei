// Rotas de API (relativas a src/app/api) que AINDA NAO usam apiRoute (src/lib/api/route.ts).
// O teste tests/unit/apiRouteSweep.test.ts exige apiRoute em toda rota fora de auth/, exceto estas.
// A lista so pode ENCOLHER: ao migrar uma rota, apague a linha aqui (o teste falha se uma rota da
// lista ja usa apiRoute, ou se o arquivo nao existe mais). Quando esvaziar, apague este arquivo.
// Tres blocos separados para a migracao correr em paralelo sem conflito de merge.

// Bloco 1: financeiro/.
export const PENDING_FINANCEIRO_ROUTES: readonly string[] = [];

// Bloco 2: vendas, agenda, clientes e produtos.
export const PENDING_OPERACAO_ROUTES: readonly string[] = [];

// Bloco 3: conta, empresa, insights, legal e onboarding.
export const PENDING_CONTA_ROUTES: readonly string[] = [];

export const PENDING_API_ROUTES: readonly string[] = [
  ...PENDING_FINANCEIRO_ROUTES,
  ...PENDING_OPERACAO_ROUTES,
  ...PENDING_CONTA_ROUTES,
];
