// Categorias de rate limit das rotas de API autenticadas (usadas por apiRoute em
// src/lib/api/route.ts). A chave e SEMPRE por usuario: `api:<categoria>:<userId>`. Nunca por IP
// (regra do CLAUDE.md: um IP nunca e totalmente confiavel, e varios usuarios legitimos podem
// dividir o mesmo IP/NAT). O contador e em memoria, por processo (src/lib/auth/rateLimit.ts).
//
// Os numeros abaixo ficam bem acima do uso humano normal: o objetivo e conter script, loop de
// cliente com bug e abuso de uma sessao roubada, nao atrapalhar quem usa o app.
export type RateLimitConfig = {
  // Maximo de requisicoes por janela.
  limit: number;
  windowMs: number;
};

const MINUTE = 60_000;

export const API_RATE_LIMITS = {
  // Leituras (GET, busca, formularios): telas com varios fetch seguidos, autocompletar de
  // clientes, etc. 120 por minuto = 2 por segundo sustentado.
  read: { limit: 120, windowMs: MINUTE },
  // Escritas comuns (criar, editar, excluir, mudar status): ninguem digita mais de 1 por segundo
  // de forma sustentada. 60 por minuto.
  write: { limit: 60, windowMs: MINUTE },
  // Importacao de planilha (preview e confirmacao): le e processa um arquivo inteiro, entao e a
  // rota mais cara em CPU/memoria. 20 a cada 10 minutos: preview e confirmacao dividem o mesmo
  // contador (cada importacao gasta 2), entao cabem 10 importacoes, com folga para quem corrige a
  // planilha e reenvia. O limite e contado ANTES de ler o corpo (ver apiRoute), para um abuso nao
  // fazer o servidor parsear arquivo atras de arquivo.
  import: { limit: 20, windowMs: 10 * MINUTE },
  // Botao "atualizar" dos insights. Hoje a IA e o NullProvider (nao chama nada externo), entao o
  // limite protege contra abuso e carga de banco (recalcula tudo a cada chamada); quando um
  // provedor real de IA entrar, ele passa a proteger tambem o custo por chamada. 10 por hora.
  insightsRegenerate: { limit: 10, windowMs: 60 * MINUTE },
} as const satisfies Record<string, RateLimitConfig>;

export type RateLimitCategory = keyof typeof API_RATE_LIMITS;
