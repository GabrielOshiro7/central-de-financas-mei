# Pendências entre Kauã e Gabriel

Tarefas que um deixa para o outro a cada push. As regras estão no `CLAUDE.md`, em "Fluxo de git com o Gabriel" → "Pendências entre nós". Em resumo:

- **Antes de dar push:** escreva na seção do outro tudo o que ele precisa fazer por causa do que você está enviando.
- **Depois de dar pull:** o agente lê a sua seção e pede para fazer as pendências antes de qualquer outra tarefa.
- **Ao concluir uma tarefa:** marque `[x]` com a data. Quem fizer o próximo push apaga os itens marcados.
- **Seções:** escreva só na seção do outro. Na sua, apenas marque o que concluiu.

Formato: `- [ ] (data · branch) o que fazer — por quê / como conferir`

---

## Para o Gabriel (deixadas pelo Kauã)

### 1. Ambiente: fazer primeiro, logo depois de puxar a segurança

Vale para as branches `backend/seguranca-fase-2` e `backend/seguranca-fase-3`, ou para a `landing-page-cfo-ia` depois do merge delas.

- [ ] (2026-12-11 · fase-3) Rodar `npm install`. O `package-lock.json` mudou (`npm audit fix`), e o `package.json` ganhou o script `clients:encrypt-documents`.
- [ ] (2026-12-11 · fase-3) Gerar uma `FIELD_ENCRYPTION_KEY` para o `.env` e **outra, diferente**, para o `.env.test`. Comando: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Sem ela, o Vitest para logo no início, e o app falha ao salvar um cliente com documento. Nunca coloque essa chave no git.
- [ ] (2026-12-11 · fase-3) Rodar `npx prisma migrate dev`, que aplica `20261203100000_audit_log`, `20261210100000_cross_business_guards`, `20261210110000_client_document_encryption`, `20261210120000_two_factor` e `20261211100000_audit_log_user_action_index`. Antes, se quiser, rode no seu banco de dev as consultas do fim de `prisma/migrations/20261210100000_cross_business_guards/rollback.sql`: cada uma deve dar 0.
- [ ] (2026-12-11 · fase-3) Rodar `npm run test:db:prepare`, que aplica as mesmas migrações no `app_db_test`.
- [ ] (2026-12-11 · fase-3) Rodar `npm run clients:encrypt-documents`. Ele cifra o CPF/CNPJ dos clientes que já estão no seu banco de dev. Pode rodar mais de uma vez sem problema, e o contador "que não decifram" precisa terminar em 0.
- [ ] (2026-12-11 · fase-3) Conferir que `npm run test` passa: eram 2472 testes na máquina do Kauã.

### 2. Revisar

- [ ] (2026-12-10 · fase-2) Revisar e fazer o merge do PR de `backend/seguranca-fase-2`. Depois, o de `backend/seguranca-fase-3`, que parte da fase 2.
- [ ] (2026-12-11 · fase-3) Revisar a **Política de Privacidade 0.6** com o advogado. Tem texto novo do Kauã nos itens 2.4 (IP), 2.5 (registro de segurança e 2FA), 3 (finalidade de segurança, com um marcador `[VERIFICAR COM ADVOGADO]` novo), 5 (cifra do documento, isolamento no banco, limite de requisições) e 6 (retenção da auditoria e dos desafios do 2FA), e na entrada 0.6 de `src/content/legal/changes.ts`. Há testes que amarram esse texto ao código (`tests/unit/legalPrivacyRetention.test.ts`): se mudar algum número, avise o Kauã.
- [ ] (2026-12-11 · fase-2/3) O Kauã mexeu em testes E2E seus para acompanhar a segurança. Revise:
  - `securityHeaders.spec.ts`: a CSP aplicada convive com a CSP de observação com nonce;
  - `onboarding.spec.ts` e `settings.spec.ts`: reautenticação ao alterar a empresa, e o e-mail não pode mais ser editado;
  - `dataMinimization.spec.ts`;
  - `legal.spec.ts`: `.first()`, porque agora existem duas notas para o advogado que citam a LGPD.
- [ ] (2026-12-11) As 6 falhas de E2E abaixo já aconteciam na sua base, antes da segurança. São do frontend:
  - `a11yManual.spec.ts:114`: h1 em `/caixa` e `/dashboard`;
  - `agendaPopup.spec.ts:375` e `:436`: contraste de cor no axe, nos temas claro e escuro;
  - `moneyInput.spec.ts:51`: colar com Control+V no macOS.

### 3. Trabalho novo do frontend

- [ ] (2026-12-11 · fase-3) **Passo 2 da transição:** trocar os 7 `page.tsx` pelos loaders (dashboard, caixa, vendas, agenda, `clientes/[id]`, `TransactionListPage`, `BillListPage`). O passo a passo de cada página está em `docs/guia-loaders-frontend.md`. Cada página migrada sai da lista "Transição" do `CLAUDE.md`.
- [ ] (2026-12-11 · fase-3) **Passo 3 da transição:** mover os estilos de status que ainda estão em `src/lib` (`sales/options.ts`, `agenda/options.ts`, `finance/options.ts`, `finance/insights.ts`) para `src/components/<dominio>/`.
- [ ] (2026-12-11 · fase-3) **Telas do 2FA:** o passo do código no login e a tela de segurança da conta. O contrato completo está em `docs/guia-2fa-frontend.md`. A configuração fica desligada no servidor (`TWO_FACTOR_SETUP_ENABLED`) até a tela de login entender `twoFactorRequired`. Quando estiver pronta, avise o Kauã para ligar.
- [ ] (2026-12-11 · fase-3) **Busca de clientes:** a busca por documento agora só acha o número completo, com ou sem pontuação. Se algum placeholder ou texto de ajuda prometer busca por parte do CPF/CNPJ, ajuste.
- [ ] (2026-12-11 · fase-3) **Respostas novas da API**, para conferir na interface:
  - `429 RATE_LIMITED` aparece quando passa do limite por usuário;
  - `403 ONBOARDING_REQUIRED` aparece em rota do app antes de concluir o onboarding.
  
  As telas que já mostram `result.error` tratam as duas sem mudança.

---

## Para o Kauã (deixadas pelo Gabriel)

_Nenhuma no momento._
