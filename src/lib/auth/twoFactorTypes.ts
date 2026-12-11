import { z } from "@/lib/zod";
import { LIMITS } from "@/lib/validation/limits";

// Contrato do 2FA com o frontend: schemas dos corpos e tipos das respostas. So tipos e Zod aqui
// (nada de banco nem de Next), entao um componente client pode importar sem arrastar o servidor.
// A logica fica em src/lib/auth/twoFactor.ts.

// Codigo de 6 digitos do app (aceita espacos: "123 456"). O teto vem de LIMITS; o formato exato
// (6 digitos) e conferido em verifyTotpCode, sempre com a mesma mensagem generica.
const codeField = z.string().trim().min(1, "Digite o código.").max(LIMITS.shortText);

// Prova de posse do autenticador: o codigo do app OU um codigo de recuperacao (um dos dois, nunca os
// dois). Vale para o login (2a etapa) e para desligar o 2FA / gerar codigos novos (usuario logado).
export const twoFactorProofSchema = z
  .object({
    code: codeField.optional(),
    recoveryCode: codeField.optional(),
  })
  .refine((data) => (data.code === undefined) !== (data.recoveryCode === undefined), {
    message: "Envie o código do app ou um código de recuperação.",
  });

export type TwoFactorProofInput = z.infer<typeof twoFactorProofSchema>;

// Login, 2a etapa: POST /api/auth/login/2fa
export const loginTwoFactorSchema = twoFactorProofSchema;
export type LoginTwoFactorInput = TwoFactorProofInput;

// POST /api/account/2fa/disable e POST /api/account/2fa/recovery-codes: alem da sessao reautenticada,
// exigem o codigo do app ou um codigo de recuperacao (que e consumido).
export const disableTwoFactorSchema = twoFactorProofSchema;
export const regenerateRecoveryCodesSchema = twoFactorProofSchema;

// POST /api/account/2fa/enable
export const enableTwoFactorSchema = z.object({ code: codeField });
export type EnableTwoFactorInput = z.infer<typeof enableTwoFactorSchema>;

// Codigos de erro (campo `code` do JSON de erro) que o frontend trata de forma especifica.
export type TwoFactorErrorCode =
  | "INVALID_CODE" // codigo errado ou ausente (login, confirmacao da configuracao, disable, recovery-codes); pode tentar de novo
  | "TWO_FACTOR_LOCKED" // (429) muitas falhas de codigo nas ultimas 24 h: o codigo do APP nao e conferido; o de recuperacao ainda vale
  | "FEATURE_DISABLED" // (404) setup/enable com a configuracao do 2FA desligada no servidor
  | "TOO_MANY_ATTEMPTS" // 5 erros no mesmo desafio: ele morreu, voltar ao formulario de senha
  | "CHALLENGE_EXPIRED" // sem desafio (cookie ausente), vencido ou ja usado: voltar ao formulario de senha
  | "RATE_LIMITED" // limite de tentativas por conta/IP (429)
  | "ALREADY_ENABLED" // setup com o 2FA ja ligado (409)
  | "NOT_ENABLED" // disable/recovery-codes com o 2FA desligado (409)
  | "SETUP_NOT_STARTED" // enable sem setup antes (409)
  | "REAUTH_REQUIRED"; // (403) a sessao precisa de POST /api/auth/reauth antes

// POST /api/auth/login quando a senha confere e o usuario tem 2FA: nao cria sessao.
export type LoginTwoFactorRequiredResponse = { twoFactorRequired: true };

// GET /api/account/2fa
export type TwoFactorStatusResponse = {
  enabled: boolean;
  /** ISO 8601; null quando desligado. */
  enabledAt: string | null;
  /** Ha uma configuracao iniciada (setup) e ainda nao confirmada. */
  setupPending: boolean;
  /** Codigos de recuperacao ainda nao usados (0 quando desligado). */
  recoveryCodesRemaining: number;
  /** false enquanto o servidor nao libera a configuracao (setup/enable respondem 404 FEATURE_DISABLED). */
  setupAvailable: boolean;
};

// POST /api/account/2fa/setup. `secret` (base32) e para digitar a mao; `otpauthUri` vira QR code.
export type TwoFactorSetupResponse = { secret: string; otpauthUri: string };

// POST /api/account/2fa/enable e POST /api/account/2fa/recovery-codes: os codigos aparecem so aqui,
// uma unica vez (o servidor guarda apenas o hash).
export type TwoFactorRecoveryCodesResponse = { recoveryCodes: string[] };

// POST /api/account/2fa/disable
export type TwoFactorDisableResponse = { ok: true };
