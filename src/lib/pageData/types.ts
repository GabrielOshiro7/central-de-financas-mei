import type { Business } from "@prisma/client";
import type { SessionUser } from "@/lib/auth/session";

// Contrato dos loaders de pagina (get<Pagina>PageData): o page.tsx chama
// requireOnboardedUser() e passa o resultado direto, `{ user, business }`.
// `now` e opcional e so existe para os testes fixarem o relogio; a pagina nunca o passa.
export type PageContext = {
  user: Pick<SessionUser, "id">;
  business: Business;
  now?: Date;
};

// searchParams ja resolvido (`await props.searchParams`), no formato do Next.
export type SearchParams = { [key: string]: string | string[] | undefined };

export function paramString(searchParams: SearchParams, key: string): string | undefined {
  const value = searchParams[key];
  return typeof value === "string" ? value : undefined;
}
