import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import { cookies, headers } from "next/headers";
import { THEME_COOKIE, parseTheme } from "@/lib/theme";
import { COOKIE_NOTICE_COOKIE } from "@/content/legal/meta";
import { BRAND_NAME } from "@/lib/brand";
import { CookieNotice } from "@/components/legal/CookieNotice";
import { ThemeProvider } from "@/components/ThemeProvider";
import { HydrationMarker } from "@/components/HydrationMarker";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { LOGO_ASPECT } from "@/components/brand/brandPaths";
import { Splash } from "@/components/splash/Splash";
import { SPLASH_LOGO_MAX_WIDTH, SPLASH_TEST_COOKIE, buildSplashInitScript, isSplashEnabled } from "@/lib/splash";
import "./globals.css";

// Lido antes da hidratação (precisa ser `beforeInteractive`, que só é
// permitido no root layout): reflete `sidebar-collapsed` (localStorage) no
// atributo `data-sidebar-collapsed` da <html>, que é o que o CSS usa pra
// resolver --sidebar-w (ver globals.css e src/components/nav/Sidebar.tsx) -
// sem isso a sidebar nasceria sempre expandida por um instante e "pularia"
// pra recolhida no primeiro client-render. Inofensivo fora do app
// autenticado (landing/login/onboarding não têm sidebar, então o atributo
// não afeta nada ali). Uma tag <script> "crua" via dangerouslySetInnerHTML
// direto no JSX do layout dispara o aviso do React "Encountered a script
// tag while rendering..." — next/script com beforeInteractive é o
// mecanismo suportado para isso.
const SIDEBAR_INIT_SCRIPT =
  "try{if(localStorage.getItem('sidebar-collapsed')==='true'){document.documentElement.setAttribute('data-sidebar-collapsed','true')}}catch(e){}";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  // Cada pagina define o proprio titulo (WCAG 2.4.2); o template acrescenta o nome do servico.
  title: { default: BRAND_NAME, template: `%s · ${BRAND_NAME}` },
  applicationName: BRAND_NAME,
  description: "Seu sistema de gestão empresarial",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  // Tema: o SERVIDOR le o cookie "theme" e ja renderiza a <html> com o tema certo
  // (sem script que troque depois - nada de "piscar"). Padrao CLARO; o app nao segue
  // prefers-color-scheme. Ver src/lib/theme.ts.
  const cookieStore = await cookies();
  // Nonce da CSP desta requisicao (gerado em src/proxy.ts). O Next.js ja o aplica aos seus
  // scripts; o <Script> inline abaixo recebe-o explicitamente.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const theme = parseTheme(cookieStore.get(THEME_COOKIE)?.value);
  // Aviso de cookies na primeira visita; "Entendi" grava o cookie e o servidor deixa de renderiza-lo.
  const showCookieNotice = cookieStore.get(COOKIE_NOTICE_COOKIE)?.value !== "1";
  // Animacao de abertura (uma vez por sessao do navegador). So os testes a desligam (SPLASH_DISABLE=1 no servidor
  // de teste, ignorado em producao); ver src/lib/splash.ts.
  const splashEnabled = isSplashEnabled(cookieStore.get(SPLASH_TEST_COOKIE)?.value);

  return (
    <html
      lang="pt-BR"
      data-theme={theme}
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      {/* suppressHydrationWarning: extensões de navegador (ex.: ColorZilla)
          injetam atributos no <body> (ex.: cz-shortcut-listen) antes da
          hidratação - React acusaria mismatch nesse atributo específico
          mesmo sem nenhum bug real de hydration no app. Só suprime o aviso
          NESTE elemento, não propaga pra árvore abaixo.

          Limitação de ambiente conhecida (investigada na Etapa 8, não
          corrigida): algumas extensões de navegador também chegam a
          reestruturar o DOM (não só atributos) antes da hidratação
          terminar, o que produz "NotFoundError: Failed to execute
          'removeChild' on 'Node': The node to be removed is not a child of
          this node" durante a reconciliação do React - suppressHydrationWarning
          não previne isso (só silencia o aviso de mismatch de atributo/texto,
          nunca uma exceção real de estrutura). Confirmado por reprodução:
          NÃO ocorre em janela anônima/perfil limpo (sem extensões) e NÃO foi
          reproduzido em 15 recargas de /dashboard + 5 outras páginas via
          Chromium headless sem extensões - só em navegador normal, com
          extensões instaladas. Mesma classe de problema do caso ColorZilla
          acima, só que estrutural em vez de só atributo. Não é bug do app,
          não bloqueia o uso normal do sistema, e não há fix de código que
          resolva de forma confiável (a extensão pode sempre alterar o DOM
          por fora do controle do React). */}
      {splashEnabled && (
        <head>
          {/* Decide, ANTES da primeira pintura, se o splash aparece (so na primeira pagina da sessao do navegador).
              Tem que ser um <script> inline de verdade, sincrono, no <head>: o `next/script` com beforeInteractive
              entra numa fila (`__next_s`) que so roda quando o JS do Next carrega, depois da primeira pintura (a
              pagina piscaria antes do splash). Leva o nonce da CSP. Sem JavaScript ele nao roda e nada fica escondido. */}
          <script nonce={nonce} dangerouslySetInnerHTML={{ __html: buildSplashInitScript() }} />
        </head>
      )}
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <Script
          id="sidebar-init-script"
          strategy="beforeInteractive"
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: SIDEBAR_INIT_SCRIPT }}
        />
        <ThemeProvider initialTheme={theme}>
          {/* A logo e renderizada AQUI, no servidor, e entra no componente de cliente como `children`: o desenho (BrandLogo +
              brandPaths, ~5 KB gzip) nao vai para o JavaScript do navegador so por causa do splash. */}
          {splashEnabled && (
            <Splash>
              <BrandLogo height={Math.round(SPLASH_LOGO_MAX_WIDTH / LOGO_ASPECT)} />
            </Splash>
          )}
          {children}
          {showCookieNotice && <CookieNotice />}
        </ThemeProvider>
        <HydrationMarker />
      </body>
    </html>
  );
}
