# Guia: telas da verificação em duas etapas (2FA)

O backend do 2FA por aplicativo autenticador (TOTP) está pronto. Faltam as telas. Enquanto elas não existirem, ninguém consegue ligar o 2FA, e o login funciona igual para todo mundo.

Os tipos e os schemas Zod ficam em `src/lib/auth/twoFactorTypes.ts`. Os erros chegam como `{ error: string, code?: TwoFactorErrorCode }`.

## 1. Login em duas etapas

`POST /api/auth/login` continua recebendo `{ email, password, rememberMe }`.

- **Sem 2FA**, nada muda: a resposta é `200 { user, theme }`.
- **Com 2FA**, a resposta é `200 { twoFactorRequired: true }` e ainda não há sessão. Mostre o passo do código e não redirecione. O navegador já recebeu um cookie httpOnly (`login_2fa`) que vale 5 minutos; não faça nada com ele.

Passo do código: `POST /api/auth/login/2fa` com **um** destes corpos:
- `{ code: "123456" }`
- `{ recoveryCode: "ABCD-EFGH-IJKL-MNOP" }`

| Resposta | O que a tela faz |
|---|---|
| `200 { user, theme }` | Mesmo formato do login: aplica o tema e redireciona. |
| `401` `INVALID_CODE` | Código errado; a pessoa pode tentar de novo. |
| `401` `TOO_MANY_ATTEMPTS` ou `CHALLENGE_EXPIRED` | Volta ao formulário de e-mail e senha. |
| `429` `RATE_LIMITED` | Pede para esperar. |
| `400` | Corpo inválido. |

A tela do código precisa de um link "Usar código de recuperação" que troca o campo para `recoveryCode`. Maiúsculas, espaços e hífens são aceitos.

## 2. Segurança da conta (usuário logado)

`GET /api/account/2fa` devolve `{ enabled, enabledAt, setupPending, recoveryCodesRemaining }`.

Todas as ações abaixo respondem `403 { error: "REAUTH_REQUIRED" }` quando a sessão não está reautenticada. Nesse caso, abra o `ReauthModal` e reenvie, como o `TransactionTable` faz ao excluir um lançamento.

**Ligar o 2FA**
1. `POST /api/account/2fa/setup`, sem corpo, devolve `{ secret, otpauthUri }`.
   - Desenhe o QR code a partir de `otpauthUri`. Mostre também o `secret` em grupos de 4 caracteres, para quem quiser digitar à mão.
   - Se o 2FA já estiver ligado, a resposta é `409 ALREADY_ENABLED`.
2. `POST /api/account/2fa/enable` com `{ code }` devolve `{ recoveryCodes: string[] }`, com 10 códigos.
   - Mostre os códigos **uma única vez**, com opção de copiar e de baixar. Exija um "guardei os códigos" antes de fechar a tela.
   - Erros possíveis: `400 INVALID_CODE`, `409 SETUP_NOT_STARTED` e `429 RATE_LIMITED`.
   - As outras sessões da conta são encerradas; a sessão atual continua.

**Gerar novos códigos de recuperação**
- `POST /api/account/2fa/recovery-codes` devolve `{ recoveryCodes }`, também para mostrar uma única vez. Os códigos antigos deixam de valer.
- Se o 2FA estiver desligado, a resposta é `409 NOT_ENABLED`.

**Desligar**
- `POST /api/account/2fa/disable` devolve `{ ok: true }`. Peça confirmação na tela antes de chamar.
- Se já estiver desligado, a resposta é `409 NOT_ENABLED`.

**Códigos restantes**
- Mostre "restam N códigos de recuperação" com base em `recoveryCodesRemaining`, e avise quando o número ficar baixo.

As respostas que trazem segredo ou códigos vêm com `Cache-Control: no-store`. Não guarde esses valores em `localStorage` nem em estado global.
