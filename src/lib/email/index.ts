import type { EmailService } from "@/lib/email/EmailService";
import { DevEmailService } from "@/lib/email/devEmailService";
import { DisabledEmailService } from "@/lib/email/disabledEmailService";

// Ponto unico de troca: quando houver um provedor real configurado via env
// vars, ele entra aqui (mantendo a interface EmailService).
//
// Em producao NUNCA usa o DevEmailService, que imprime o link de
// recuperacao no console (ver disabledEmailService.ts).
export function createEmailService(nodeEnv: string | undefined = process.env.NODE_ENV): EmailService {
  if (nodeEnv === "production") {
    return new DisabledEmailService();
  }
  return new DevEmailService();
}

export const emailService: EmailService = createEmailService();
