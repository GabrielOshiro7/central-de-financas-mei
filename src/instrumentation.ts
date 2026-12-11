// Roda uma vez quando o servidor do Next sobe, antes de aceitar requisicoes (convencao instrumentation).
//
// Em producao, sem FIELD_ENCRYPTION_KEY (ou com tamanho errado) o app subiria, passaria no health check e so
// quebraria no primeiro uso (500 ao salvar cliente com documento, ao entrar com 2FA). Aqui o processo SAI
// (exit 1) com mensagem clara: so lancar o erro nao basta, porque o `next start` segue de pe respondendo 500
// a tudo (conferido com `next build` + `next start`), e a plataforma precisa ver o processo cair para
// marcar o deploy como falho. Fora de producao nao faz nada (testes e dev falham no proprio uso, com o aviso
// do tests/globalSetup). Nunca imprime a chave: a mensagem do assert so diz se falta ou se o tamanho esta
// errado. O `next build` nao chama `register`, entao o build nao precisa da chave.

// Lanca se a configuracao obrigatoria do boot estiver errada (testavel sem encerrar o processo).
export async function checkBootConfiguration(): Promise<void> {
  if (process.env.NODE_ENV !== "production") return;
  // So o runtime Node (o edge nao tem node:crypto e nao toca nesses campos).
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // Import dinamico: o modulo usa node:crypto e nao pode entrar no bundle do edge.
  const { assertFieldEncryptionConfigured } = await import("@/lib/crypto/fieldCrypto");
  try {
    assertFieldEncryptionConfigured();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "erro desconhecido";
    throw new Error(`[boot] Configuracao de cifra invalida, abortando a subida do servidor. ${detail}`);
  }
}

export async function register(): Promise<void> {
  try {
    await checkBootConfiguration();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "[boot] configuracao invalida.");
    process.exit(1);
  }
}
