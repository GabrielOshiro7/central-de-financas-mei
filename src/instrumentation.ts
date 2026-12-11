// Roda uma vez quando o servidor do Next sobe, antes de aceitar requisicoes (convencao instrumentation).
//
// Em producao, sem FIELD_ENCRYPTION_KEY (ou com tamanho errado) o app subiria, passaria no health check e so
// quebraria no primeiro uso (500 ao salvar cliente com documento, ao entrar com 2FA). Aqui a subida aborta
// com mensagem clara. Fora de producao nao faz nada (testes e dev falham no proprio uso, com o aviso do
// tests/testEnv.ts). Nunca imprime a chave: a mensagem do assert so diz se falta ou se o tamanho esta errado.
export async function register(): Promise<void> {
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
