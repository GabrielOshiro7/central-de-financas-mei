# Checklist de deploy (Railway)

O que a segurança da fase 3 passou a exigir em produção. Confira tudo antes de cada deploy que traga migrações novas.

## Variáveis de ambiente

| Variável | Obrigatória | Observação |
|---|---|---|
| `DATABASE_URL` | sim | Banco de produção. |
| `FIELD_ENCRYPTION_KEY` | sim | Chave própria de produção, com 32 bytes em base64. Gere com `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. **Nunca no git.** Guarde uma cópia fora do Railway e fora do banco: perder a chave é perder os documentos dos clientes e os segredos do 2FA. Sem ela, o servidor encerra no boot (exit 1). |
| `TRUSTED_IP_HEADER` | sim | `x-real-ip` no Railway. No primeiro deploy, confira que ele traz o IP real e que um valor forjado é sobrescrito. Sem a variável, todos os IPs viram `"unknown"` e os limites por IP passam a ser um balde só para todo mundo. |
| `APP_URL` | sim | URL pública, usada no link de recuperação de senha. |
| `TWO_FACTOR_SETUP_ENABLED` | não | Deixe **desligada** até a tela de login em duas etapas existir. |
| `DISABLE_RATE_LIMIT` | **nunca** | Só para o servidor do E2E. |

## Ordem do deploy

1. Faça um backup do banco.
2. Rode `npx prisma migrate deploy`.
3. Rode `npm run clients:encrypt-documents`, com a `FIELD_ENCRYPTION_KEY` de produção. O script cifra os documentos que ainda estão em texto claro e preenche o hash de busca. Ele trabalha em lotes, pode ser rodado de novo sem problema e não loga documentos. O contador "que não decifram" precisa terminar em 0; se não terminar, o script sai com código 1, e isso indica a chave errada.
4. Suba a versão nova.

Entre os passos 2 e 3, a busca por documento não acha os clientes antigos. Os outros campos funcionam normalmente.

## Antes da migração `20261210100000_cross_business_guards`

Os triggers não validam as linhas que já existem. Rode antes as consultas de auditoria que estão no fim do `rollback.sql` dessa migração: cada uma deve devolver 0. Se alguma devolver mais que 0, existe uma ligação antiga entre empresas, e qualquer edição dessa linha vai falhar com `CB001`. Corrija essa linha antes do deploy.

## Depois do deploy

- Abra `/login` e confira que responde 200.
- Faça uma chamada sem login a uma rota da API (por exemplo, `POST /api/clientes`) e confira que responde 401.
- Nos logs não pode aparecer `[boot]`, que indica a chave ausente ou inválida.
