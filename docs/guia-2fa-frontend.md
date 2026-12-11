# Guia: telas da verificação em duas etapas (2FA)

O backend do 2FA por aplicativo autenticador (TOTP) está pronto. Faltam as telas.

**A configuração (ligar o 2FA) fica desligada no servidor até as telas existirem.** `POST /api/account/2fa/setup` e `POST /api/account/2fa/enable` respondem `404 { error, code: "FEATURE_DISABLED" }` enquanto a variável `TWO_FACTOR_SETUP_ENABLED` não for `1` (veja o `.env.example`). Motivo: sem uma tela de login que entenda `twoFactorRequired`, quem ligasse o 2FA por chamada direta à API ficaria trancado fora. Quando a tela de login em duas etapas estiver pronta, o backend liga a variável. O login em duas etapas, `disable` e `recovery-codes` funcionam sempre, para quem já ligou nunca ficar sem saída. Enquanto a variável estiver desligada, o login funciona igual para todo mundo.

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
| `429` `TWO_FACTOR_LOCKED` | Muitos códigos errados nas últimas 24 horas: o servidor **nem confere** o código do aplicativo (mesmo que esteja certo). Mostre "Use um código de recuperação" e leve a pessoa ao campo `recoveryCode`. O código de recuperação continua aceito. O desafio e o cookie seguem valendo; não volte ao formulário de senha. |
| `400` | Corpo inválido. |

A tela do código precisa de um link "Usar código de recuperação" que troca o campo para `recoveryCode`. Maiúsculas, espaços e hífens são aceitos.

## 2. Segurança da conta (usuário logado)

`GET /api/account/2fa` devolve `{ enabled, enabledAt, setupPending, recoveryCodesRemaining, setupAvailable }`.

`setupAvailable` diz se o servidor libera a configuração. Com `false`, **esconda** o botão "Ligar verificação em duas etapas" (ou mostre "em breve"): `setup` e `enable` responderiam `404 FEATURE_DISABLED`. Com o 2FA já ligado, as ações de gerar códigos e desligar aparecem normalmente, mesmo com `setupAvailable: false`.

Todas as ações abaixo respondem `403 { error: "REAUTH_REQUIRED" }` quando a sessão não está reautenticada. Nesse caso, abra o `ReauthModal` e reenvie, como o `TransactionTable` faz ao excluir um lançamento.

**Ligar o 2FA**
1. `POST /api/account/2fa/setup`, sem corpo, devolve `{ secret, otpauthUri }`.
   - Desenhe o QR code a partir de `otpauthUri`. Mostre também o `secret` em grupos de 4 caracteres, para quem quiser digitar à mão.
   - Se o 2FA já estiver ligado, a resposta é `409 ALREADY_ENABLED`.
   - Com `setupAvailable: false`, a resposta é `404 FEATURE_DISABLED` (nem chame).
2. `POST /api/account/2fa/enable` com `{ code }` devolve `{ recoveryCodes: string[] }`, com 10 códigos.
   - Mostre os códigos **uma única vez**, com opção de copiar e de baixar. Exija um "guardei os códigos" antes de fechar a tela.
   - Erros possíveis: `400 INVALID_CODE`, `409 SETUP_NOT_STARTED`, `429 RATE_LIMITED` e `404 FEATURE_DISABLED`.
   - Ligar o 2FA, gravar os códigos e encerrar as outras sessões da conta acontecem juntos (tudo ou nada); a sessão atual continua.

**Gerar novos códigos de recuperação**
- `POST /api/account/2fa/recovery-codes` devolve `{ recoveryCodes }`, também para mostrar uma única vez. Os códigos antigos deixam de valer.
- **O corpo é obrigatório**: `{ code: "123456" }` (código do aplicativo) **ou** `{ recoveryCode: "ABCD-EFGH-IJKL-MNOP" }` (nunca os dois). Peça o código numa janela antes de enviar, junto com o reauth. O código de recuperação usado é consumido.
- Erros: `400 INVALID_CODE` (código ausente, errado ou já usado; a pessoa pode tentar de novo), `429 TWO_FACTOR_LOCKED` (veja a tabela do login: ofereça o código de recuperação), `429 RATE_LIMITED`, `409 NOT_ENABLED` (2FA desligado).
- Um código do aplicativo vale uma única vez (anti-replay): se a pessoa acabou de usá-lo em outra ação, ela precisa esperar o próximo código (até 30 s).

**Desligar**
- `POST /api/account/2fa/disable` devolve `{ ok: true }`. Peça confirmação na tela antes de chamar.
- **O corpo é obrigatório**, igual ao de `recovery-codes`: `{ code }` ou `{ recoveryCode }`. Quem perdeu o celular desliga com um código de recuperação. Sem isso, uma sessão roubada com a senha conhecida desligaria o 2FA.
- Erros: `400 INVALID_CODE`, `429 TWO_FACTOR_LOCKED`, `429 RATE_LIMITED`, `409 NOT_ENABLED` (já estava desligado; o corpo é conferido antes, então sem corpo a resposta é `400`).

**Bloqueio por tentativas (`TWO_FACTOR_LOCKED`)**
- São contadas as falhas de código (do aplicativo ou de recuperação) das últimas 24 horas, somando login, `disable` e `recovery-codes`. Com 20 falhas, o código do **aplicativo** deixa de ser conferido nas três rotas, e só os códigos de recuperação passam. O bloqueio sai sozinho quando as falhas completam 24 horas; não existe botão de desbloqueio.
- A mensagem do servidor (`error`) já é adequada para mostrar. Não diga quantas tentativas restam: o contador não é exposto.

**Códigos restantes**
- Mostre "restam N códigos de recuperação" com base em `recoveryCodesRemaining`, e avise quando o número ficar baixo.

As respostas que trazem segredo ou códigos vêm com `Cache-Control: no-store`. Não guarde esses valores em `localStorage` nem em estado global.
