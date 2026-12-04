# Decisão T1 — Fronteira de isolamento de dados (RLS × `WHERE uid`)

**Data:** 2026-12-03 · **Ref.:** auditoria Seção 3/Fase 1 item 1 (API #2, Segurança #1, Banco #5)

## Estado verificado (introspecção somente-leitura em produção)

Script: `scratch/rls-introspect.mjs` (catálogos `pg_class`/`pg_policies`/`pg_roles`, sem acesso a dados).

- A aplicação conecta como usuário **`postgres`** com **`rolbypassrls = true`**.
- **Todas** as tabelas de negócio têm `relrowsecurity = true` com políticas ativas
  (`*_isolation` usando `auth.uid()`, com escape hatches fixos para `'odair'` e `'guest'`).
- Como a conexão tem `BYPASSRLS`, **as políticas nunca são aplicadas** às queries da
  aplicação — inclusive as fora de `transaction()` (que não chamam `set_config`).

**Conclusão:** o isolamento efetivo hoje é a **fronteira de aplicação**:

1. `WHERE uid = ${uid}` em todas as queries dos handlers;
2. `uid` vem exclusivamente do JWT (`req.authUid` — `api/_middlewares/auth.js`);
3. injeção de `uid` via query param é bloqueada (`api/index.js`, rota `uid !== authUid` → 403);
4. tenant canônico único (`APP_UID = odair`) — não há multi-tenant real em produção.

## Decisão

**Opção A — manter RLS como está (bypassado) e documentar `WHERE uid` como fronteira.**

Motivos: a opção B (`set_config` em toda query + role de app sem `BYPASSRLS` +
teste de integração cross-tenant) exige migração em produção (backup + rollback),
mudança de usuário de conexão e cobertura de teste que hoje não existe
(integração de API é Fase 3, item 1). O ganho de segurança real só aparece com
multi-tenant — hoje o sistema é de usuário único.

## Caminho para a Opção B (quando houver necessidade real de multi-tenant)

1. Backup (`pg_dump`) + migração versionada (Fase 3, item 5).
2. Criar role de app sem `BYPASSRLS` e revogar uso do `postgres` direto.
3. `set_config('app.current_uid'/'app.current_role')` em **toda** query
   (hoje só dentro de `transaction()` — `api/_db.js:46-70`).
4. Remover os escape hatches `'odair'`/`'guest'` das políticas.
5. Teste de integração cross-tenant (negar acesso a linha de outro uid).

## Riscos aceitos (Opção A)

- Bug de esquecer `WHERE uid` num handler novo = vazamento entre tenants —
  mitigado por revisão de código; o teste de contrato pode passar a varrer
  handlers por `uid` (follow-up).
- Enquanto existir apenas um tenant, o impacto é teórico.
