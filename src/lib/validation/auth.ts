import { z } from "@/lib/zod";
import { LIMITS, maxLengthMessage } from "@/lib/validation/limits";
import { MINIMUM_AGE } from "@/content/legal/meta";

// Mensagem de recusa da caixa de aceite (cadastro e reaceite): a idade vem de MINIMUM_AGE.
const acceptRequiredMessage = (goal: string) =>
  `Declare ter ${MINIMUM_AGE} anos ou mais e aceite os Termos de Serviço e a Política de Privacidade para ${goal}.`;

export const registerSchema = z
  .object({
    name: z.string().trim().min(1, "Digite seu nome.").max(LIMITS.personName, maxLengthMessage(LIMITS.personName)),
    email: z.string().trim().min(1, "Digite seu e-mail.").max(LIMITS.email, maxLengthMessage(LIMITS.email)).email("Digite um e-mail valido."),
    password: z.string().min(10, "A senha precisa ter pelo menos 10 caracteres.").max(LIMITS.password, `A senha pode ter no máximo ${LIMITS.password} caracteres.`),
    confirmPassword: z.string().min(1, "Confirme sua senha.").max(LIMITS.password),
    // Aceite obrigatorio dos Termos de Servico e da Politica de Privacidade, junto com a declaracao
    // de maioridade (uma unica caixa; a idade vem de MINIMUM_AGE). O servidor grava a data/hora e as
    // VERSOES vigentes (nunca versoes enviadas pelo cliente).
    acceptTerms: z.literal(true, { message: acceptRequiredMessage("criar a conta") }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "As senhas não são iguais.",
    path: ["confirmPassword"],
  });

export type RegisterInput = z.infer<typeof registerSchema>;

// Reaceite dos documentos legais (pagina /reaceite): a MESMA caixa do cadastro, com a declaracao de
// ter MINIMUM_AGE anos ou mais. O servidor (POST /api/legal/accept) valida com este schema.
export const legalAcceptSchema = z.object({
  acceptTerms: z.literal(true, { message: acceptRequiredMessage("continuar") }),
});

export const loginSchema = z.object({
  email: z.string().trim().min(1, "Digite seu e-mail.").max(LIMITS.email, maxLengthMessage(LIMITS.email)).email("Digite um e-mail valido."),
  password: z.string().min(1, "Digite sua senha.").max(LIMITS.password, `A senha pode ter no máximo ${LIMITS.password} caracteres.`),
  rememberMe: z.boolean().optional().default(false),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const forgotPasswordSchema = z.object({
  email: z.string().trim().min(1, "Digite seu e-mail.").max(LIMITS.email, maxLengthMessage(LIMITS.email)).email("Digite um e-mail valido."),
});

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z
  .object({
    token: z.string().min(1).max(256),
    password: z.string().min(10, "A senha precisa ter pelo menos 10 caracteres.").max(LIMITS.password, `A senha pode ter no máximo ${LIMITS.password} caracteres.`),
    confirmPassword: z.string().min(1, "Confirme sua senha.").max(LIMITS.password),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "As senhas não são iguais.",
    path: ["confirmPassword"],
  });

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Digite sua senha atual.").max(LIMITS.password, `A senha pode ter no máximo ${LIMITS.password} caracteres.`),
    newPassword: z
      .string()
      .min(10, "A nova senha precisa ter pelo menos 10 caracteres.")
      .max(LIMITS.password, `A senha pode ter no máximo ${LIMITS.password} caracteres.`),
    confirmNewPassword: z.string().min(1, "Confirme a nova senha.").max(LIMITS.password),
  })
  .refine((data) => data.newPassword === data.confirmNewPassword, {
    message: "As senhas não são iguais.",
    path: ["confirmNewPassword"],
  });

export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

export const reauthSchema = z.object({
  password: z.string().min(1, "Digite sua senha.").max(LIMITS.password, `A senha pode ter no máximo ${LIMITS.password} caracteres.`),
});

export type ReauthInput = z.infer<typeof reauthSchema>;

// So o nome e editavel. A troca de e-mail foi removida de proposito
// (seguranca, fase 1): o e-mail e para onde vai o link de "esqueci minha
// senha", entao trocar sem confirmar a senha nem o endereco novo
// transformava uma sessao roubada em perda permanente da conta. Ela so volta
// com reautenticacao + link de confirmacao no endereco novo + aviso no
// antigo, o que exige um provedor de e-mail real. Um campo "email" enviado
// no body e descartado pelo Zod (chaves desconhecidas sao removidas).
export const profileSchema = z.object({
  name: z.string().trim().min(1, "Digite seu nome.").max(100, "O nome pode ter no máximo 100 caracteres."),
});

export type ProfileInput = z.infer<typeof profileSchema>;
