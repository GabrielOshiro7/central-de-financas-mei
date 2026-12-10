import { NextResponse } from "next/server";
import { THEME_COOKIE, themeCookieOptions, themeFromPreference } from "@/lib/theme";
import type { ThemePreference } from "@prisma/client";

// Resposta de um login concluido (sessao criada). Compartilhada por POST /api/auth/login (usuario
// sem 2FA) e POST /api/auth/login/2fa, para as duas terminarem exatamente igual.
// O tema salvo no banco passa a valer neste navegador: atualiza o cookie "theme" e devolve o tema
// para o cliente aplicar na hora (sem escolha salva: nada muda).
export function loginSuccessResponse(user: {
  id: string;
  name: string;
  email: string;
  themePreference: ThemePreference | null;
}): NextResponse {
  const theme = themeFromPreference(user.themePreference);
  const response = NextResponse.json({
    user: { id: user.id, name: user.name, email: user.email },
    theme,
  });
  if (theme) response.cookies.set(THEME_COOKIE, theme, themeCookieOptions);
  return response;
}
