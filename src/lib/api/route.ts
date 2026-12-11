import { NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import type { Business } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getCurrentUser, getCurrentUserWithSession } from "@/lib/auth/cookies";
import { requireElevatedSession } from "@/lib/auth/guards";
import { rateLimit } from "@/lib/auth/rateLimit";
import type { SessionUser } from "@/lib/auth/session";
import { legalReacceptBlock } from "@/lib/legal/apiGate";
import { DomainError, toClientErrorMessage } from "@/lib/errors";
import { API_RATE_LIMITS, type RateLimitCategory } from "@/lib/api/rateLimits";

// Wrapper central das rotas de API autenticadas do app (tudo em src/app/api fora de auth/).
// Faz num lugar so o que cada rota repetia a mao, nesta ordem:
//
//   1. autenticacao                  -> 401 "Não autenticado."
//   2. reaceite dos documentos legais -> 403 LEGAL_REACCEPT_REQUIRED (salvo `legal: false`)
//   3. rate limit POR USUARIO         -> 429 RATE_LIMITED + Retry-After
//   4. reautenticacao (`elevated`)    -> 403 REAUTH_REQUIRED
//   5. carga da empresa (`business`)  -> 404 / 403 ONBOARDING_REQUIRED
//   6. o handler, dentro de try/catch -> 400 com a mensagem para DomainError; 500 generico no resto
//
// O rate limit vem ANTES de o handler ler o corpo (request.json()/formData()): um abuso e barrado
// sem o servidor parsear nada. O corpo e lido dentro do handler, depois do wrapper.
//
// Uso:
//   export const POST = apiRoute({ limit: "write" }, async (request, _context, { user, business }) => {...});
//   export const PATCH = apiRoute(
//     { limit: "write" },
//     async (request, context: RouteContext<"/api/clientes/[id]">, { business }) => {
//       const { id } = await context.params;
//       ...
//     }
//   );
// O 2o argumento (context) e tipado pela anotacao do handler (`RouteContext<'/api/...'>`, tipo
// global gerado por `npx next typegen`); em rota sem parametros de URL basta ignora-lo (`_context`).

export type BusinessMode = "onboarded" | "any" | "none";

export type ApiRouteOptions = {
  // Categoria do limite por usuario (src/lib/api/rateLimits.ts). Obrigatoria.
  limit: RateLimitCategory;
  // "onboarded" (padrao): empresa com onboarding concluido (404 sem empresa, 403 se nao concluiu).
  // "any": empresa obrigatoria, mas sem exigir onboarding (rotas onboarding/*).
  // "none": nao carrega empresa (account/*, legal/accept).
  business?: BusinessMode;
  // `false` pula o bloqueio de reaceite. SO a rota legal/accept (a que libera o reaceite) pode usar;
  // tests/unit/legalReacceptRoutes.test.ts falha se outra usar.
  legal?: boolean;
  // `true` expoe `sessionId` e `elevatedUntil` em `auth` (getCurrentUserWithSession). O wrapper NAO
  // faz a reautenticacao sozinho por causa disso: a rota que precisa dela chama
  // requireElevatedSession(auth) (guards.ts) ou, mais simples e seguro, usa `elevated`.
  session?: boolean;
  // `true` exige sessao reautenticada (step-up) antes do handler: 403 "REAUTH_REQUIRED" (mesmo
  // corpo de requireElevatedSession). Implica `session: true`. Preferivel a chamar
  // requireElevatedSession na rota: nao da para esquecer a chamada, e a checagem fica na mesma
  // posicao em toda rota (antes de carregar a empresa e de ler o corpo).
  elevated?: boolean;
  // Rotulo para o log de erro inesperado (padrao: "METODO /caminho").
  name?: string;
};

type WithBusiness<O extends ApiRouteOptions> = O["business"] extends "none" ? unknown : { business: Business };
type WithSession<O extends ApiRouteOptions> = O["session"] extends true
  ? { sessionId: string; elevatedUntil: Date | null }
  : O["elevated"] extends true
    ? { sessionId: string; elevatedUntil: Date | null }
    : unknown;

// O que o handler recebe: `user` sempre; `business` (nao nulo) quando a opcao `business` carrega a
// empresa; `sessionId`/`elevatedUntil` quando `session` ou `elevated`. Com `business: "none"` nao ha
// `business` no tipo (acessar e erro de compilacao).
export type ApiAuth<O extends ApiRouteOptions> = { user: SessionUser } & WithBusiness<O> & WithSession<O>;

export type ApiHandler<O extends ApiRouteOptions, Ctx> = (
  request: Request,
  context: Ctx,
  auth: ApiAuth<O>
) => Promise<Response> | Response;

export const RATE_LIMITED_MESSAGE = "Muitas requisições. Aguarde um instante e tente novamente.";
export const ONBOARDING_REQUIRED_MESSAGE = "Conclua o cadastro da empresa para continuar.";

function routeLabel(request: Request): string {
  try {
    return `${request.method} ${new URL(request.url).pathname}`;
  } catch {
    return request.method;
  }
}

export function apiRoute<const O extends ApiRouteOptions, Ctx = unknown>(
  options: O,
  handler: ApiHandler<O, Ctx>
): (request: Request, context: Ctx) => Promise<Response> {
  const businessMode: BusinessMode = options.business ?? "onboarded";
  const needsSession = options.session === true || options.elevated === true;
  const rule = API_RATE_LIMITS[options.limit];

  return async function route(request, context) {
    try {
      // 1. Autenticacao.
      let user: SessionUser;
      let sessionPart: { sessionId: string; elevatedUntil: Date | null } | null = null;
      if (needsSession) {
        const current = await getCurrentUserWithSession();
        if (!current) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
        user = current.user;
        sessionPart = { sessionId: current.sessionId, elevatedUntil: current.elevatedUntil };
      } else {
        const current = await getCurrentUser();
        if (!current) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
        user = current;
      }

      // 2. Reaceite dos documentos legais.
      if (options.legal !== false) {
        const legalBlock = legalReacceptBlock(user);
        if (legalBlock) return legalBlock;
      }

      // 3. Rate limit por usuario (nunca por IP), antes de ler o corpo.
      const limited = rateLimit(`api:${options.limit}:${user.id}`, rule.limit, rule.windowMs);
      if (!limited.allowed) {
        return NextResponse.json(
          { error: RATE_LIMITED_MESSAGE, code: "RATE_LIMITED" },
          { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000))) } }
        );
      }

      // 4. Reautenticacao (step-up) recente, quando a rota pede.
      if (options.elevated === true && sessionPart) {
        const reauthError = requireElevatedSession(sessionPart);
        if (reauthError) return NextResponse.json({ error: reauthError }, { status: 403 });
      }

      // 5. Empresa do usuario da sessao (nunca um id vindo da requisicao).
      const auth: Record<string, unknown> = { user, ...sessionPart };
      if (businessMode !== "none") {
        const business = await prisma.business.findUnique({ where: { userId: user.id } });
        if (!business) {
          return NextResponse.json({ error: "Empresa não encontrada." }, { status: 404 });
        }
        if (businessMode === "onboarded" && !business.onboardingCompleted) {
          return NextResponse.json(
            { error: ONBOARDING_REQUIRED_MESSAGE, code: "ONBOARDING_REQUIRED" },
            { status: 403 }
          );
        }
        auth.business = business;
      }

      // 6. O handler.
      return await handler(request, context, auth as ApiAuth<O>);
    } catch (error) {
      // redirect()/notFound() e as APIs dinamicas do Next sao implementadas com throw: relancar.
      unstable_rethrow(error);
      // Regra de negocio que escapou do handler: e erro do pedido, nao do servidor (400 com a
      // mensagem, que e segura para o usuario por definicao).
      if (error instanceof DomainError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      // Todo o resto vira 500 generico, com o detalhe so no log. Um valor lancado que nao e Error
      // (throw "x") e embrulhado: toClientErrorMessage relancaria e o cliente levaria o 500 cru.
      const reason = error instanceof Error ? error : new Error(`valor lancado que nao e Error: ${String(error)}`);
      return NextResponse.json(
        { error: toClientErrorMessage(reason, options.name ?? routeLabel(request)) },
        { status: 500 }
      );
    }
  };
}
