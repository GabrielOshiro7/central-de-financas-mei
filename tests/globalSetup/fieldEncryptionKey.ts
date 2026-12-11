import { assertFieldEncryptionConfigured } from "../../src/lib/crypto/fieldCrypto";
import { loadTestEnv } from "../testEnv";

// Roda UMA vez antes de todos os arquivos de teste. A chave de cifra (FIELD_ENCRYPTION_KEY) e obrigatoria:
// sem ela os testes de cliente (documento) e de 2FA falhariam, dezenas de vezes, com o mesmo erro vago.
// Aqui a execucao para de uma vez, dizendo o que fazer. A chave nao e opcional - so o aviso e antecipado.
export default function setup() {
  loadTestEnv();
  try {
    assertFieldEncryptionConfigured();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "erro desconhecido";
    throw new Error(
      [
        "",
        "[testes] ABORTADO: FIELD_ENCRYPTION_KEY ausente ou invalida no ambiente de teste.",
        `  ${detail}`,
        "  Gere uma chave e coloque no .env.test (e no .env):",
        "    node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
        "  Depois: FIELD_ENCRYPTION_KEY=\"<chave gerada>\" (ver .env.test.example).",
        "",
      ].join("\n")
    );
  }
}
