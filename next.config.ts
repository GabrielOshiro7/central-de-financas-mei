import type { NextConfig } from "next";
import { staticSecurityHeaders } from "./src/lib/security/headers";

const isDev = process.env.NODE_ENV === "development";
const isProd = process.env.NODE_ENV === "production";

// Content-Security-Policy no modelo "sem nonce" do guia do Next
// (node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md).
// 'unsafe-inline' em script-src e necessario hoje pelos scripts inline de
// src/app/layout.tsx - trocar por nonce e uma etapa futura (a CSP com nonce ja
// roda em modo observacao no src/proxy.ts). 'unsafe-eval' so em dev (React usa eval para as pilhas de
// erro). Fontes de next/font/google sao servidas pelo proprio app, entao
// 'self' basta. upgrade-insecure-requests so em producao: em dev ele
// quebraria o acesso pela LAN via http (allowedDevOrigins abaixo).
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
].join("; ");

const nextConfig: NextConfig = {
  // Nao anunciar o framework (X-Powered-By: Next.js).
  poweredByHeader: false,
  // So o servidor do Playwright define NEXT_DIST_DIR (".next-test"): dois
  // `next dev` nao compartilham a mesma pasta de build (lock em .next/dev).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Permite acessar o dev server via IP da LAN (ex.: celular testando touch)
  // - sem isso o Next 16 bloqueia em silêncio requisições cross-origin a
  // recursos internos de dev (HMR, navegação RSC), então o login parecia
  // "não autenticar" sem nenhum erro visível.
  allowedDevOrigins: ["192.168.0.233"],
  // Default é bottom-left, que colide com os controles fixos do rodapé da
  // Sidebar (tema/Sair/recolher) nessa esquina; top-right colide com o botão
  // "Sair" fixo do onboarding (OnboardingWizard.tsx). bottom-right é a única
  // esquina sem nenhum elemento fixo hoje (só afeta o dev overlay, não
  // existe em produção, mas quebrava cliques nos testes E2E, que rodam
  // contra `next dev`).
  devIndicators: {
    position: "bottom-right",
  },
  // A aba "Visao geral" do Financeiro foi removida (o Dashboard ja mostra o
  // mesmo conteudo) - a raiz do modulo cai na primeira aba. Temporario (307)
  // de proposito: o destino pode mudar, e um 308 ficaria em cache no
  // navegador/CDN. A query string (ex.: ?period=LAST_MONTH) e repassada.
  // Cabecalhos de seguranca em TODAS as respostas (paginas, API e estaticos).
  //  - CSP aplicada (acima, com 'unsafe-inline'): fica aqui.
  //  - Cabecalhos fixos: fonte unica em src/lib/security/headers.ts.
  //  - A CSP com nonce por requisicao (so observacao, Report-Only) e montada em src/proxy.ts;
  //    quando ela ficar sem violacoes, ela substitui a CSP aplicada acima.
  // A regra de /reset-password vem DEPOIS de proposito: quando duas regras definem a mesma
  // chave, a ultima vence (doc de headers do Next). O token de recuperacao esta no caminho da
  // URL, entao essa pagina nao envia Referer para lugar nenhum.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          ...staticSecurityHeaders({ isProduction: isProd }),
        ],
      },
      { source: "/reset-password/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
  async redirects() {
    return [
      { source: "/financeiro", destination: "/financeiro/receitas", permanent: false },
      // A aba "Custos" foi removida (tudo e Despesa agora): links/favoritos antigos caem em Despesas.
      // Temporario (307) pelo mesmo motivo acima.
      { source: "/financeiro/custos", destination: "/financeiro/despesas", permanent: false },
    ];
  },
};

export default nextConfig;
