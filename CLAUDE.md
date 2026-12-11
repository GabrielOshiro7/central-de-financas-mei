# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Project

A multi-step business-management system being built in stages (see `docs-etapa1-prompt.md` and
subsequent stage prompts in the conversation history for the authoritative spec of each stage).
Etapa 1 delivered auth; Etapa 2 delivered onboarding + a placeholder financial dashboard. Treat
each stage's prompt as the source of truth for scope — don't add features from a future stage
without being asked.

## Commands

```bash
npm install
cp .env.example .env          # defaults already match docker-compose.yml, except:
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # paste into FIELD_ENCRYPTION_KEY (.env and .env.test)
docker compose up -d          # Postgres on localhost:5432
npx prisma migrate dev        # apply migrations (also runs generate implicitly on first use)
npm run clients:encrypt-documents   # once after the client-document encryption migration (idempotent)
npx prisma generate           # regenerate the Prisma client after schema.prisma changes
npx next typegen              # regenerate route types (see "Typed routes" below)
npm run dev                   # http://localhost:3000

npm run lint
npx tsc --noEmit

npm run test:db:prepare       # cria/migra o banco de teste (app_db_test) - rodar depois de puxar migracoes novas
npm run test                  # Vitest: unit + integration (needs Postgres running; usa app_db_test)
npx vitest run tests/unit/money.test.ts   # single file
npx vitest run -t "some test name"        # single test by name

npm run test:e2e              # Playwright E2E (spawns its own dev server, see below)
npx playwright test tests/e2e/onboarding.spec.ts   # single file
npx playwright show-trace test-results/<dir>/trace.zip   # inspect a failed run
```

Prisma Studio: `npm run prisma:studio`.

## Architecture

### Auth (own implementation, not Auth.js/NextAuth)

- Sessions are DB-backed (`Session` model), keyed by the **SHA-256 hash** of a random token; the
  raw token is the only thing stored in the `session` cookie (httpOnly, `sameSite=lax`, secure in
  prod). See `src/lib/auth/session.ts` for the create/validate/invalidate primitives and
  `src/lib/auth/cookies.ts` for the Next-facing wrappers (`getCurrentUser`,
  `getCurrentUserWithSession`, `createUserSession`, `destroyUserSession`).
- Two-layer route protection, deliberately split:
  - `src/proxy.ts` (Next 16 renamed `middleware.ts` → `proxy.ts`; same mechanics) roda em toda
    requisição que não seja arquivo estático. Faz quatro coisas, nunca consulta o banco: (1) para
    `/api/*`, a checagem de Origin (403) e o limite de corpo (413); (2) uma checagem **otimista, só
    de presença do cookie** nas rotas de `PROTECTED_PREFIXES` (redireciona para `/login`); (3) a
    CSP com nonce em modo observação; (4) os cabeçalhos fixos nas respostas que o próprio proxy
    devolve. Uma página protegida nova entra em `PROTECTED_PREFIXES`, não no `matcher`.
  - The real check happens in `src/app/(app)/layout.tsx`, which calls
    `requireOnboardedUser()` (`src/lib/auth/guards.ts`) **once** for every page under the `(app)`
    route group — it validates the session against the DB and redirects to `/onboarding` if the
    user's `Business.onboardingCompleted` is false. `/onboarding` itself does its own lighter
    check (logged in, not yet onboarding-complete) directly in its `page.tsx`.
  - Route groups don't affect the URL — `(app)/dashboard` still serves `/dashboard`. When adding a
    new protected page, put it under `src/app/(app)/` to inherit the guard + nav for free, and add
    its path to `PROTECTED_PREFIXES` in `proxy.ts`.
- Password reset and "change password while logged in" are separate flows with separate session
  semantics: reset-password invalidates **all** sessions (`invalidateAllUserSessions`); changing
  the password from Configurações invalidates all **other** sessions but keeps the current one
  alive (`invalidateOtherSessions`, needs the current session id from
  `getCurrentUserWithSession`).
- Rate limiting (`src/lib/auth/rateLimit.ts`) is an in-memory fixed-window limiter, per-process —
  it will not work correctly across multiple server instances (would need Redis/Upstash for that).
  It's bypassed only when `DISABLE_RATE_LIMIT=1`, which `playwright.config.ts` sets for its spawned
  dev server so the E2E suite's rapid, same-IP requests don't trip it. Never set that var in dev
  or production.
- The client IP (`getClientIp`, `src/lib/http.ts`) is read **only** from the header named in
  `TRUSTED_IP_HEADER` — one the hosting proxy overwrites, so the client can't forge it (Railway:
  `x-real-ip`; confirm on the first deploy that it carries the real visitor IP and that a forged
  value is overwritten). In production without the variable it returns `"unknown"` for everyone (no
  header is trusted, the per-IP limit becomes one shared bucket). Outside production without it, the
  first `X-Forwarded-For` value is used so dev and tests can simulate IPs. Because an IP can never
  be fully trusted, every auth limit that matters also has a key **without the IP**: per e-mail on
  login and forgot-password, per user id on reauth and change-password. Keep that rule when adding a
  new limit.
- The account e-mail is **not editable** (`profileSchema` accepts only `name`). Changing it without
  re-checking the password and confirming the new address turned a stolen session into permanent
  account takeover through "forgot password". Bring it back only with reauth + a confirmation link
  sent to the new address + a notice to the old one, which needs a real e-mail provider.
- In production, `emailService` is a `DisabledEmailService` that sends nothing and never logs the
  recipient or the link. The reset link is a credential. The `DevEmailService` (link printed to the
  console) is only for non-production.
- Security headers, in three places: the fixed ones (`nosniff`, Referrer-Policy,
  `X-Frame-Options`, Permissions-Policy, HSTS in prod) come from `src/lib/security/headers.ts` (single
  source, used by `next.config.ts` and `src/proxy.ts`); the **enforced** CSP lives in
  `next.config.ts` and still allows `'unsafe-inline'` scripts (inline scripts in
  `src/app/layout.tsx`); a **nonce-based CSP in Report-Only** mode is built by `src/proxy.ts`, and
  when it shows no violations it replaces the enforced one. `/reset-password` gets
  `Referrer-Policy: no-referrer` (rule placed after the general one on purpose: last wins). A new
  external origin (CDN, analytics, fonts not served by `next/font`) has to be added to both CSPs.
- **Input limits** (`src/lib/validation/limits.ts`): every string and array in a Zod schema must
  have a `.max()` from `LIMITS` (never a bare `z.string()` or `z.array()`); new schemas follow the
  same rule. `src/proxy.ts` also rejects `/api/*` write requests whose `Content-Length` exceeds the
  per-route cap in `src/lib/bodyLimits.ts` (413) — Next's own `proxyClientMaxBodySize` only
  truncates silently, it does not reject.
- **Origin check**: `src/proxy.ts` returns 403 for `/api/*` POST/PUT/PATCH/DELETE whose `Origin`
  host differs from `Host`/`X-Forwarded-Host` (`src/lib/originCheck.ts`). A request with no `Origin`
  (curl, tests) passes; `sameSite=lax` on the cookie remains the first layer.
- **Errors never leak internals**: business-rule failures inside a transaction throw
  `DomainError` (`src/lib/errors.ts`); catch blocks return `toClientErrorMessage(error, ctx)`, which
  forwards only a `DomainError` message and turns anything else (Prisma, bugs) into a generic
  message plus a server-side log. Never return `error.message` of an arbitrary `Error`. Log unexpected
  errors with `logUnexpectedError` (same file): for Prisma errors it logs only name, code and model/fields,
  because their message echoes query values (client name, phone, e-mail). Never `console.error(error)`
  directly in code that touches client data.
- **Reauth (step-up)** is required by `DELETE /api/financeiro/transactions/[id]` and
  `PATCH /api/business` (403 `REAUTH_REQUIRED`, checked by `apiRoute({ elevated: true })`, which calls
  `requireElevatedSession`; the form opens `ReauthModal` and resends). Add `elevated: true` to a new
  route that destroys data or changes money-wide settings.
- **`apiRoute`** (`src/lib/api/route.ts`) is the wrapper for every authenticated route in `src/app/api/`
  outside `auth/`: `export const POST = apiRoute({ limit: "write" }, async (request, context, { user,
  business }) => {...})`. It does, in this order: login (401) → legal re-accept (403) → **per-user** rate
  limit (429 + `Retry-After`, key `api:<category>:<userId>`, never by IP, counted *before* the body is read)
  → `elevated` reauth (403 `REAUTH_REQUIRED`) → company load (`business: "onboarded"` by default: 404 without
  company, 403 `ONBOARDING_REQUIRED` before onboarding is complete; `"any"` for `onboarding/*`; `"none"` for
  `account/*` and `legal/accept`) → handler in a try/catch (a `DomainError` that escapes → 400 with its message; anything else → generic
  500 via `toClientErrorMessage`; `redirect()`/
  `notFound()` are rethrown via `unstable_rethrow`). Type the 2nd argument with `RouteContext<'/api/...'>` for
  dynamic routes. `session: true` exposes `sessionId`/`elevatedUntil`; `elevated: true` (implies session) makes
  the wrapper require the step-up, so prefer it over calling `requireElevatedSession` by hand. `legal: false`
  is only for `legal/accept`. Limit categories and numbers are in `src/lib/api/rateLimits.ts` (`read`,
  `write`, `import`, `insightsRegenerate`); a new category goes there with a comment on why. A route that
  doesn't use `apiRoute` fails `tests/unit/apiRouteSweep.test.ts` (no exceptions outside `auth/`).
  `onboarding/answer` uses `business: "none"` on purpose: the company is created by its own step 1.
- **2FA (TOTP), backend only so far** (the screens are Gabriel's; contract in
  `src/lib/auth/twoFactorTypes.ts`): `src/lib/auth/totp.ts` is pure `node:crypto` (SHA1, 30 s, 6 digits,
  ±1 step); `twoFactor.ts` holds the Prisma logic without Next, routes stay thin. `users.totp_secret` /
  `totp_pending_secret` are encrypted with `fieldCrypto` (contexts `user.totpSecret:<userId>` /
  `user.totpPendingSecret:<userId>`); recovery codes (`recovery_codes`, 80 bits) are stored only as SHA-256
  and are single-use. Correct password + 2FA on → no session: a `login_challenges` row (hash only) + cookie
  `login_2fa` (5 min, `Path=/api/auth/login`); `POST /api/auth/login/2fa` checks the code and then calls
  `createUserSession`. Limits: 5 attempts per challenge, 10 per user (no IP) and 30 per IP per 15 min, plus
  a **persistent lock**: `isTwoFactorLocked` counts `TWO_FACTOR_FAILED` (reasons `invalid_code` /
  `too_many_attempts`) in `audit_logs` over 24 h; at 20 the authenticator code is refused unchecked
  (`429 TWO_FACTOR_LOCKED`) in `login/2fa`, `disable` and `recovery-codes`, while recovery codes still work.
  Record those failures awaited (`recordTwoFactorFailure`), never with the after-response `recordAudit`.
  Anti-replay via a conditional `UPDATE` on `users.totp_last_used_step`. `account/2fa/*` require `elevated`;
  `disable` and `recovery-codes` also need `{ code }` or `{ recoveryCode }` (`requireTwoFactorProof`,
  `src/lib/auth/twoFactorProof.ts`). `setup`/`enable` only work with `TWO_FACTOR_SETUP_ENABLED=1` (else
  `404 FEATURE_DISABLED`; `GET /api/account/2fa` returns `setupAvailable`): turn it on only once the login
  screen understands `twoFactorRequired`. `enable` turns 2FA on, stores the codes and kills the other
  sessions in one transaction. Password reset and change-password delete pending login challenges; reset
  does not turn 2FA off; `/api/auth/reauth` is still password-only. Frontend guide: `docs/guia-2fa-frontend.md`.
- **Encrypted fields** (`src/lib/crypto/fieldCrypto.ts`): AES-256-GCM with the master key
  `FIELD_ENCRYPTION_KEY` (32 bytes base64, one per environment, never in git; losing it loses the data).
  The field name goes in as AAD (`context`), values carry the `enc:v1:` prefix, and `blindIndex` (HMAC,
  separate derived key) allows exact-match search. Every encrypted field binds its context to its owner
  (company or user id), so a value copied to another owner's row doesn't decrypt. In production the server
  exits on boot (`src/instrumentation.ts`, exit 1) without a valid key; `next build` doesn't need it. The
  client document (`Client.document`, CPF/CNPJ) is stored encrypted with `Client.documentHash` for search,
  both under `client.document:<businessId>` (`clientDocumentContext`; the same CPF in two companies hashes
  differently): write only via `documentColumns(businessId, value)`, read only via
  `readClientDocument`/`withReadableDocument(businessId, ...)` (`src/lib/clients/document.ts`), search only
  with `documentSearchClause(businessId, term)` (exact match of the normalized value). Legacy
  plain-text rows are read as-is until `npm run clients:encrypt-documents` (idempotent, batched, logs no
  documents) runs; it must run on deploy right after the migration. Ciphertext that fails to decrypt
  throws on purpose (returning empty would make the next save wipe the document).
- **Reset tokens are single-use and atomic**: `reset-password` claims the token with a conditional
  `updateMany` and changes the password, deletes the other tokens, all sessions and pending 2FA login
  challenges in one transaction; `forgot-password` deletes the user's previous tokens and does its work after the
  response (`src/lib/background.ts` → `runAfterResponse`) so timing doesn't reveal whether the
  account exists. In integration tests (no Next request scope) `runAfterResponse` runs the task
  immediately; `await flushBackgroundTasks()` before asserting.
- **Audit trail**: `AuditLog` (`audit_logs`). Record security-relevant events with
  `recordAudit` / `writeAuditLog` (`src/lib/audit/record.ts`): it never throws, never stores
  secrets (secret-looking metadata keys are dropped; a failed login stores only the SHA-256 of the
  e-mail) and runs after the response. Add an `AuditAction` value + migration for a new event type.
- **Lazy cleanup** (`src/lib/auth/cleanup.ts`): expired sessions and reset tokens (24 h after they
  expire or are used, batches of 500) are deleted by `cleanupExpiredAuthDataSafely` via `after()` after
  a successful login, and, inside the `runAfterResponse` task of forgot-password, after the e-mail is
  sent (only when the account exists; never nest `after()` inside `after()`). `cleanupOldAuditLogs`
  also deletes audit logs older than 1 year, and expired `login_challenges` go in the same pass (no 24 h
  grace; a login finished through `login/2fa` also schedules it). **This code is tied to the Privacy Policy**
  (`src/content/legal/privacy.ts` states "24 horas", "lotes de até 500", "depois de cada login e de
  cada pedido de recuperação") and `tests/unit/legalPrivacyRetention.test.ts` checks the text against
  the constants. Changing any of it means changing the legal text and its version (Gabriel).
  A Política (0.6) descreve o registro de auditoria com IP e user agent e retenção de 1 ano, os
  "5 minutos" do desafio de login (`LOGIN_CHALLENGE_TTL_MS`) e o bloqueio de "20 vezes em 24 horas"
  (constantes do bloqueio do 2FA); mudar o que `recordAudit` grava, a retenção ou essas constantes exige
  mudar o texto e a versão (o teste cobra).
- All user-facing error copy in login/forgot-password is intentionally generic to avoid account
  enumeration; registration is the one place that says "e-mail already registered" (accepted
  UX/security tradeoff, see the stage-1 prompt).

### Prisma 7 specifics (this repo predates most training data on this version)

- The connection URL lives in `prisma.config.ts`, **not** in `schema.prisma`'s `datasource` block
  (that's a Prisma 7 breaking change). `schema.prisma` only declares `provider = "postgresql"`.
- The Postgres connection uses a driver adapter (`@prisma/adapter-pg`) instantiated in
  `src/lib/db.ts`, not the old `url`-in-schema connection.
- `Decimal` is **not** a named export of `@prisma/client` at the type level (only reachable via
  `Prisma.Decimal`, an `export import` inside the `Prisma` namespace). The pattern used throughout
  this codebase is `import { Prisma } from "@prisma/client"; const { Decimal } = Prisma;`.
- A `Prisma.Decimal` instance is a class, not a plain object — it **cannot** cross the
  server-component → client-component boundary (Next throws "Only plain objects can be passed to
  Client Components"). Server components must call `.toString()`/`.toNumber()` before passing
  Decimal-bearing data (e.g. `Business.averageMonthlyRevenue`) into a `"use client"` component. See
  `src/app/(app)/empresa/page.tsx` → `EmpresaForm` for the pattern (a plain `EmpresaFormData` type,
  not the raw Prisma `Business`).
- `prisma migrate dev`/`db push` no longer auto-run `generate` — run `npx prisma generate`
  explicitly after schema changes if you're not going through `migrate dev`.

### Typed routes (Next 16)

Page/layout/route-handler prop types (`PageProps<'/path/[param]'>`, `LayoutProps<'/path'>`,
`RouteContext<'/api/path'>`) are globally available, generated types — no import needed. They're
regenerated by `next dev`, `next build`, or `npx next typegen`. If `tsc --noEmit` complains that a
route string doesn't satisfy a `PageProps`/`LayoutProps` constraint after adding a new route, run
`npx next typegen` first before treating it as a real type error.

### Money

Never `Float`/`number` for currency amounts in the schema or in calculations — always
`Prisma.Decimal` (`@db.Decimal(14, 2)` columns). Formatting goes through `formatMoney()` in
`src/lib/money.ts`, which uses `Intl.NumberFormat({ style: "currency", currency })` — this already
applies the correct decimal digits per currency (0 for JPY, 2 for BRL/USD) without a manual lookup
table. `isIntegerCurrency()` / the `step6Schema`/`businessEditSchema` Zod refinements in
`src/lib/onboarding/schema.ts` enforce that JPY amounts have no fractional part at the validation
layer, before they ever reach a Decimal.

### Financial calculation engine

`src/lib/finance/calculations.ts` (`summarizeEntries`) is a pure function over an array of
`{ type: REVENUE|COST|EXPENSE, amount: Decimal }` — no DB dependency, unit-tested directly. Margin
is `null` (not `NaN`/an exception) when revenue is zero. `src/lib/finance/queries.ts` wraps it with
the actual Prisma queries (`getFinancialSummary`, `getMonthlySeries`), scoped by `businessId` and a
`PeriodKey` resolved by `src/lib/finance/period.ts` (`resolvePeriodRange`, month-bucket logic for
the dashboard chart). There is intentionally no UI/route to create `FinancialEntry` rows yet
(that's a future stage) — the model and calculation engine exist now specifically so they can be
exercised by tests that insert rows directly via Prisma. Because of this, the dashboard's cards and
chart are *genuinely* empty by default (real query returning zero rows), not a hardcoded empty
state — don't "fix" that by hardcoding placeholder numbers.

`Business.averageMonthlyRevenue` (entered during onboarding) is company-profile metadata, not a
financial entry — it's only ever displayed on `/empresa`, explicitly labeled as profile info. It
must never feed the dashboard's Faturamento card or any calculation; keep that separation when
touching either page.

### Onboarding

A single-page step wizard (`src/app/onboarding/OnboardingWizard.tsx`, client component) backed by
`Business.onboardingStep` (int) for resumability. Each step's answer is persisted immediately via
`POST /api/onboarding/answer` (`{ step, data }`) — the route re-validates server-side per step using
the Zod schemas in `src/lib/onboarding/schema.ts`, allows re-answering any step `<= onboardingStep`
(so "voltar" can edit an earlier answer) but rejects skipping ahead, and takes
`max(currentStep, step + 1)` so re-answering never regresses progress. Changing `businessType` on a
resubmit resets `revenueModel`/`revenueModelOther` since the option list is type-dependent. The
business-type-to-revenue-options mapping is centralized in `src/lib/onboarding/options.ts` — add
new business types or revenue options there, not inline in components. `POST
/api/onboarding/complete` independently re-verifies all required fields are present before setting
`onboardingCompleted = true` (defense against a client that skipped the step guard somehow).

### Cross-user isolation

Every query that resolves a `Business` does it via `where: { userId: <id from the session> }` —
never from a client-supplied id (body, query string, or URL param). There is no `/business/[id]`-
style route; `/empresa`, `/financeiro`, etc. are implicitly scoped to "my company." When adding a
new authenticated route, follow the same rule: derive the owner from `getCurrentUser()`/
`requireOnboardedUser()`, never trust an id from the request.

Ids of *other* tables that do come in the body (`clientId`, `productId`, `categoryId`, `appointmentId`...)
are checked in two layers:

- **Code** (`src/lib/**`: `assertClientBelongsToBusiness`, `assertCategoryMatches`,
  `assertProductsBelongToBusiness`...) answers exactly like a nonexistent id ("... não encontrado."), so it
  never reveals that the id exists in another company. Global categories (`business_id` NULL) are allowed.
- **Database**: the `cb_guard_*` triggers (migration `20261210100000_cross_business_guards`, not visible in
  `schema.prisma`) reject any FK pointing at another company's row (`cross_business_reference`, SQLSTATE
  `CB001`, DETAIL `table.column`). A `CB001` in production means a bug or an attack; it falls into the
  generic error. A new table with an FK to a company table needs its trigger in the same migration; a new
  FK column on an existing table joins the trigger's `UPDATE OF` list and function body.

Attack tests live in `tests/integration/security/` (`crossBusiness.test.ts` through code and routes,
`crossBusinessGuards.test.ts` straight against the DB, fixture `tests/helpers/crossBusinessFixture.ts`);
a new write path with an FK gets a case there. The triggers don't validate existing rows; the legacy
audit queries are at the end of the migration's `rollback.sql` (each must return 0).

### Icons

`lucide-react` is the standard icon library for new UI (introduced with the app Sidebar,
`src/components/nav/Sidebar.tsx`) — import icons from it directly (`import { Settings } from
"lucide-react"`) rather than adding emoji or another hand-rolled `<svg>`. A few pre-existing
components still use hand-rolled inline SVG (`ThemeToggle`'s sun/moon, `Logo`'s brand mark) or plain
emoji (some badge/metric icons) from before this convention — leave those as-is unless you're
already rewriting that component, but don't add a third icon style anywhere new.

## Fronteira backend × frontend

Divisão definida em 2026-11-06: **Kauã = backend**, **Gabriel = frontend**. Antes de editar um
arquivo do outro lado, avise e pergunte.

### Backend (Kauã)

- `prisma/**`, `prisma.config.ts`, `docker-compose.yml`, `.env.example`.
- `src/lib/**`: queries, mutations, cálculos, recorrência, auth, tempo, dinheiro e IA. Inclui:
  - `schema.ts`: os schemas Zod e as mensagens de validação;
  - `options.ts`: os valores e os labels pt-BR dos enums;
  - `money.ts`, `time/zoned.ts` e `format.ts`.

  Precisão e fuso dependem desses arquivos, então o frontend só os consome.
- `src/app/api/**` e `src/proxy.ts` (o `matcher`).
- Loaders de página: `src/lib/<dominio>/pageData.ts`.
- `tests/unit/**` e `tests/integration/**`.

### Frontend (Gabriel)

- `src/components/**`.
- Em `src/app/**`: `page.tsx`, `layout.tsx`, `loading`/`error` e os formulários client (`*Form.tsx`).
- A landing, `public/**`, o CSS global, o tema e os ícones.
- Apresentação: classes Tailwind, cores e ícones por status. Isso **não** fica em `src/lib`.
- `tests/e2e/**`.

### Contrato

- **Leitura:**
  - O `page.tsx` chama `requireOnboardedUser()` e depois **um** loader,
    `get<Pagina>PageData({ user, business }, params)`.
  - O loader faz a sincronização com `syncBusinessState(ctx, scope?)` (`src/lib/sync/`), o único
    ponto que materializa recorrências e conclui atendimentos vencidos. A ordem é fixa (lançamentos,
    contas, atendimentos) e o padrão é tudo; um loader só restringe o que a página já sincronizava.
    Página nova chama sem opções.
  - O loader devolve um DTO tipado e serializável: dinheiro como string decimal (`decimalToString`),
    dia como `YYYY-MM-DD`, instante como ISO, nenhum `Decimal`/`Date`/classe (`Serialized<T>` e
    `serializeForClient` em `src/lib/serialize.ts`). Séries de gráfico usam `number` de propósito.
  - Redirect e "não encontrado" são campos do DTO (`kind: "redirect" | "not_found" | "empty"`);
    quem chama `redirect()`/`notFound()` é o `page.tsx`.
  - Loaders em `src/lib/<dominio>/pageData.ts`, cada um com teste em `tests/integration/pageData/`
    (`expectSerializable` e um caso de isolamento entre empresas).
  - O `page.tsx` não importa `db`, `queries` nem `mutations`.
- **Escrita:**
  - O componente client chama `fetch("/api/...")`.
  - O formato do body vem do schema Zod.
  - O formato da resposta é um tipo exportado de `src/lib`.
- **Mudança de contrato** (DTO, schema ou resposta de API): o dono altera e o outro revisa no PR.
  Quem precisar de um campo novo pede ao dono, não edita o arquivo do outro.
- **Guard:** o `src/app/(app)/layout.tsx` é do frontend, mas a chamada `requireOnboardedUser()` não
  pode ser removida nem movida sem o backend.

### Transição

Duas coisas ainda estão fora do contrato. Elas são toleradas até serem migradas, mas não crie mais
código nesse padrão:

- **`page.tsx` que chamam sincronização e queries direto:** dashboard, caixa, vendas, agenda,
  `clientes/[id]` e `financeiro/_shared/{TransactionListPage,BillListPage}.tsx`.
- **Estilos Tailwind em `src/lib`:** `sales/options.ts`, `agenda/options.ts`, `finance/options.ts`
  e `finance/insights.ts`.

A migração é feita página por página e cada passo tem seu commit:

1. Backend: criar o `syncBusinessState` central e o loader da página. **Feito para as 7 páginas**
   (dezembro de 2026); o guia de cada troca está em `docs/guia-loaders-frontend.md`.
2. Frontend: trocar o `page.tsx` para usar o loader. Ao migrar uma página, ela sai da lista acima.
3. Frontend: mover os estilos de status para `src/components/<dominio>/`.

## Testing notes

- `tests/unit/` — pure functions, no DB.
- Os testes (Vitest e Playwright) só rodam contra um banco cujo nome termina em `_test`
  (`tests/testEnv.ts` aborta caso contrário): `.env.test` aponta para `app_db_test` no mesmo Postgres
  do Docker. `npm run test:db:prepare` o cria e aplica as migrações (`migrate deploy`) e o seed. O
  `app_db` de desenvolvimento nunca é tocado pelos testes.
- `tests/integration/` — call route handlers or query functions directly against the real
  Postgres from `docker compose up -d` (no HTTP, no Next request context). This only works for
  code that doesn't touch `next/headers` (`cookies()`); anything session-dependent has to be an E2E
  test instead (see `tests/integration/sqlInjection.test.ts`/`resetToken.test.ts` for the pattern:
  import the route's `POST` export and call it with a plain `Request`).
- `tests/e2e/` — Playwright, real browser + real dev server (`playwright.config.ts`'s `webServer`
  always starts a **fresh** server, `reuseExistingServer: false` — a stray already-running `npm run
  dev` was previously found to leak accumulated rate-limiter state across runs and caused flaky
  failures). If a dev server is left running from manual testing before running `npm run test:e2e`
  by hand outside Playwright, kill it first (Playwright's own runs handle this automatically).
- O `global-setup` do Playwright (`tests/e2e/global-setup.ts`) aquece o servidor importando
  `@/lib/auth/session`; nesta máquina isso falha com `Cannot find module '@/lib/db'` (acontece também
  na base do Gabriel, sem relação com a segurança). Contorno: `E2E_SKIP_WARMUP=1 npm run test:e2e`.
- When adding a whole new test-only npm dependency category (e.g. a new assertion lib), check
  `package.json` engines/peer constraints first — this repo hit a `vitest@5` requiring
  `@types/node >= 22` while the scaffold shipped `@types/node ^20`.

## Fluxo de git com o Gabriel

O repositório oficial é `GabrielOshiro7/central-de-financas-mei` (remote `origin`); a base é a branch
`landing-page-cfo-ia`. O remote `antigo` (`tatikawaaa/...`) é só um backup do trabalho anterior —
**não dar push nele**. O Kauã é colaborador do repositório do Gabriel.

- **Nunca commitar nem dar push direto em `landing-page-cfo-ia`.** Todo trabalho vai numa branch curta
  criada a partir dela: `backend/<assunto>` (Kauã) ou `frontend/<assunto>` (Gabriel).
- **Começar o dia:** `git fetch origin` e trazer a base para a sua branch
  (`git merge origin/landing-page-cfo-ia`). Quem passa dias sem sincronizar gera os conflitos grandes
  (a divisão de novembro tinha 17 arquivos em conflito).
- **Enviar:** `git push -u origin backend/<assunto>` e abrir um PR para `landing-page-cfo-ia`. O outro
  revisa e faz o merge; depois a branch é apagada. PRs pequenos, de 1 a 2 dias.
- **Depois do merge de um PR:** `git checkout landing-page-cfo-ia && git pull` (a branch local só
  acompanha o `origin`, sem commits próprios) e voltar a sincronizar as branches de trabalho.
- **Migrações do Prisma:** antes de criar uma, `git fetch` e olhar `prisma/migrations` em
  `origin/landing-page-cfo-ia`; o nome (timestamp) tem de ser **posterior** ao da última migração que já
  está lá. Duas pessoas criando migração em paralelo: quem faz o merge depois renomeia a sua. Ao puxar
  migrações novas: `npx prisma migrate dev` (banco de dev) e `npm run test:db:prepare` (banco de teste).
- **Segurança é do Kauã** e a fronteira acima continua valendo: avisar o outro lado antes de mexer num
  arquivo dele. Duas pessoas implementaram segurança em paralelo uma vez (cabeçalhos, limpeza de
  sessões, limites de entrada) e o trabalho foi duplicado — combinar antes, por mensagem ou issue.
- **Texto legal acoplado ao código:** o que a Política de Privacidade descreve (retenção, limpeza, dados
  coletados) tem teste que o amarra ao código (`tests/unit/legal*.test.ts`). Mudou o código? O texto e a
  versão da política mudam junto (Gabriel).

### Pendências entre nós (`PENDENCIAS.md`)

`PENDENCIAS.md`, na raiz, é a lista de tarefas que um deixa para o outro. Ela tem duas seções: "Para o
Gabriel (deixadas pelo Kauã)" e "Para o Kauã (deixadas pelo Gabriel)". **Estas regras valem para o agente
dos dois e são obrigatórias.**

**Quem está trabalhando:** veja `git config user.name`. "Kaua Tatikawa" é o Kauã; "Gabriel" é o Gabriel.
Com qualquer outro nome, pergunte.

**Antes de todo push** (o agente não dá push sem este passo):

1. Liste o que o outro vai precisar fazer por causa do que está sendo enviado. Para descobrir, use
   `git log` e `git diff` contra `origin/landing-page-cfo-ia` e a tabela abaixo.
2. Escreva isso na seção **do outro** em `PENDENCIAS.md`, no formato
   `- [ ] (data · branch) o que fazer — por quê / como conferir`. Não esqueça as revisões pedidas, os
   arquivos dele que você editou e o trabalho que passou para o lado dele.
3. Apague os itens já marcados `[x]` nas duas seções.
4. Faça o commit junto com o push. Se não houver nada para o outro, diga isso na mensagem do commit.

**Depois de todo pull ou merge que traga commits do outro** (`git pull`, `git merge origin/...`, checkout
de uma branch dele) **e no início de cada sessão**, antes de qualquer outra tarefa, mesmo que a pessoa
tenha pedido outra coisa:

1. Leia a seção da pessoa que está trabalhando em `PENDENCIAS.md`.
2. Veja o que chegou (`git log --oneline ORIG_HEAD..HEAD`, ou o diff do merge). Acrescente à seção dela o
   que o outro esqueceu de listar, pela tabela abaixo.
3. Mostre as pendências abertas e **peça para fazê-las primeiro**. Os passos de ambiente (instalar,
   migrar, variáveis, scripts) o agente executa depois de um "ok". Revisões e decisões são da pessoa.
   Se ela decidir adiar, o item continua aberto e volta a aparecer na próxima sessão.
4. Ao concluir cada item, marque `[x] (feito em <data>)`.

Cada um escreve só na seção do outro. Na sua própria seção, só marca o que concluiu. Assim o merge do
arquivo não dá conflito.

**Tabela de detecção** (o que mudou → a tarefa do outro):

| Mudou | Tarefa |
|---|---|
| Arquivo novo em `prisma/migrations/` | `npx prisma migrate dev` e `npm run test:db:prepare` |
| `package.json` ou `package-lock.json` | `npm install` |
| Variável nova no `.env.example` ou no `.env.test.example` | Acrescentá-la no `.env` e no `.env.test` |
| Script que o `CLAUDE.md` ou o `docs/checklist-deploy.md` mandam rodar uma vez (ex.: `clients:encrypt-documents`) | Rodar |
| `src/content/legal/**` | Revisar o texto (com o advogado, se houver marcador novo) |
| Arquivo da área do outro (ver "Fronteira backend × frontend"), inclusive os testes dele | Revisar |
| Contrato: DTO, schema Zod, tipo de resposta, rota nova | Ajustar o lado de quem consome |
| `docs/guia-*.md` novo ou alterado | Ler e executar o que pede |
