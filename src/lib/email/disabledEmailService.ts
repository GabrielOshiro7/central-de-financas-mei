import type { EmailService } from "@/lib/email/EmailService";

// Usado em producao enquanto nao existe um provedor de e-mail real. NAO
// envia nada e, de proposito, NAO registra o destinatario nem o link: o
// link de recuperacao e uma credencial (quem tem o link redefine a senha),
// entao imprimi-lo no log daria a qualquer pessoa com acesso aos logs da
// hospedagem o poder de tomar qualquer conta. O efeito pratico e que
// "esqueci minha senha" fica desligado em producao ate o provedor existir;
// a rota continua respondendo a mensagem generica de sempre.
export class DisabledEmailService implements EmailService {
  async sendPasswordResetEmail(): Promise<void> {
    console.error(
      "[email] Provedor de e-mail não configurado: o e-mail de recuperação de senha não foi enviado."
    );
  }
}
