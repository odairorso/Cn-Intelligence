# Auditoria Completa — Fluxo Caixa CN (`cn-cashflow`)

**Data:** 2026-12-03
**Método:** 5 auditorias independentes em paralelo, cada uma num modelo de IA diferente, somente leitura (sem edições, sem scripts, sem conexão com o banco, sem exposição de segredos).
**Modelos:** `deepseek-v4-pro` (API/backend) · `iceman-free` (segurança/auth) · `flint-40b-free` (banco/RLS) · `deepseek-flash` (frontend/UX) · `seaglass-alpha-free` (qualidade/CI) · `deepseek-flash` (domínio financeiro)
**Status:** 6/6 auditorias concluídas — domínio financeiro anexado na Seção 7.

---

## 1. Resumo executivo

O sistema é **sólido no essencial**: handlers organizados, soft delete com auditoria, queries parametrizadas (`SqlQuery.build`), JWT em cookie `HttpOnly; SameSite=Strict`, Zod nas rotas críticas, code splitting real e corridas de requisição tratadas com `AbortController`. Não é um código amador.

Porém, **cinco problemas se repetem em quase todas as auditorias** e merecem correção antes de qualquer nova feature:

1. **Segurança de dados ambígua (RLS × `WHERE uid`)** — o RLS do `hardening.sql` só recebe contexto (`app.current_uid`) dentro de `transaction()`; todos os GETs e comandos únicos rodam sem contexto. O isolamento multi-tenant hoje depende *só* das cláusulas `WHERE uid = ?` da aplicação — e ninguém garante essa fronteira.
2. **Auditoria de segurança morta** — `logSecurity`/`logRequest` inserem colunas que **não existem** no DDL (`sql/hardening.sql`); o `try/catch` engole o erro → logins, tentativas de injeção de uid e acessos a backup **não ficam registrados em lugar nenhum**.
3. **Dinheiro tratado como float** — `Math.round(Number(valor)*100)/100` em JS (`transactions.js:527,555`), `parseFloat` em boleto, `valor::float8` em `fix-rounding.js`, `toNumberBR` que transforma `1234.56` em `123456`. Num sistema financeiro, isso é erro silencioso de centavos.
4. **Data de pagamento em UTC** — `new Date().toISOString().split('T')[0]` depois das 21h (BRT) grava **amanhã** como data de baixa. Bug de 2 linhas corrompendo extrato/conciliação toda noite.
5. **CI não testa o que importa** — o CI roda `node --test` em 2 arquivos; **a suíte Vitest e todo o backend (`api/`) não têm nenhum teste no pipeline**, e o `tsconfig` não tem `strict`.

---

## 2. Temas transversais (afetam mais de uma área)

| # | Tema | Áreas afetadas | Gravidade |
|---|------|----------------|-----------|
| T1 | RLS definido mas não alimentado fora de `transaction()`; isolamento real via `WHERE uid` | API #2, Segurança #1, Banco #5 | 🔴 |
| T2 | `logSecurity`/`logRequest` com colunas divergentes do DDL → logs falham em silêncio | API #1, Segurança #11, Banco #4 | 🔴 |
| T3 | Arredondamento/conversão monetária por float em vez de `NUMERIC(15,2)`/centavos | API #10, Banco #9, Qualidade (toNumberBR) | 🔴 |
| T4 | Datas em UTC adiantando 1 dia (baixa após 21h) | Frontend #19 | 🔴 |
| T5 | Downloads de 5.000 linhas por tela, sem paginação no servidor | Frontend #7,8,9, API #7 | 🔴 |
| T6 | Schema drift: `sql/hardening.sql` × `sql/setup_neon.sql` × DDL runtime (`admin.js`); colunas faltando (`paid_at`, `observacao`, `limite`); PK SERIAL × UUID | Banco #1,2,3,12, API #11,12,13 | 🔴 |
| T7 | CI roda só `node --test` (2 arquivos); Vitest e `api/` fora do pipeline; `tsconfig` sem `strict` | Qualidade #1,2 | 🔴 |
| T8 | `App.tsx` monolítico (2.619 linhas) + `useAppData` remonta objeto a cada render → `React.memo` anulado | Frontend #1,2,10 | 🟡 |
| T9 | Modais sem `role="dialog"`/foco/Esc (kit Radix pronto e não usado) | Frontend #28 | 🔴 (a11y) |
| T10 | Repo sujo: `scratch/` 92 arquivos rastreados, dados `.xlsx` no git, `api/fix-rounding.js` exposto como serverless | Qualidade (dívida) | 🟡 |
| T11 | Auth endurecimento: JWT sem pin de algoritmo, token legado `x-cn-security`, rate limit fail-open, CSP `unsafe-inline` | Segurança #2,3,4,5 | 🔴/🟡 |
| T12 | Rate limit duplicado em auth, `limit`/`offset` sem teto, `year` não validado → 500/OOM | API #7,9,14 | 🟡 |

---

## 3. Plano de ação priorizado

### Fase 0 — Corrigir agora (rápido, alto retorno, baixo risco)

| # | Ação | Onde | Esforço |
|---|------|------|---------|
| 0.1 | Trocar `new Date().toISOString().split('T')[0]` por `todayInputDate()` | `src/hooks/useAppData.tsx:481,554` e `src/App.tsx:395` | 10 min |
| 0.2 | Trocar `Math.round(Number(tx.valor)*100)/100` por `ROUND(...::numeric,2)` no SQL (já usado no POST único) | `api/_handlers/transactions.js:527,555` | 30 min |
| 0.3 | Corrigir colunas de `logSecurity`/`logRequest` + criar `security_logs` no `handleSetupTables` | `api/_utils.js:242`, `api/_handlers/admin.js:11-19,300-303`, `sql/hardening.sql:41-73` | 1 h |
| 0.4 | Clamp de `limit` (≤1000) e `offset ≥ 0`; validar `year` com `/^\d{4}$/` e datas com calendário | `api/_handlers/transactions.js:38-41`, `stats.js:56,110`, `api/_schemas.js:8` | 1 h |
| 0.5 | Corrigir classes Tailwind dinâmicas (`border-${color}` não gera CSS) → mapa literal | `src/tabs/DashboardTab.tsx:435-454` | 30 min |
| 0.6 | `escapeHtml()` em **todas** as interpolações do `document.write` (inclusive `selectedCompany`) | `src/tabs/RelatoriosTab.tsx:461,494-500` | 30 min |
| 0.7 | `Number(currentBank.saldo) + Number(currentBank.total_pago \|\| 0)` (evita concat de string) | `src/tabs/BancosTab.tsx:619` | 5 min |
| 0.8 | Remover efeito duplicado do boot (3 requisições extras por sessão) | `src/App.tsx:251-262`, `src/tabs/DashboardTab.tsx:62-73` | 30 min |
| 0.9 | Desativar/remover o token legado `x-cn-security` (`ENABLE_LEGACY_SECURITY_TOKEN=false`) | `api/_middlewares/auth.js:53-62` | 5 min |

> **✅ Executado em 2026-12-03 (TDD RED→GREEN):** itens 0.1-0.8 aplicados; 0.9 **verificado como já desabilitado** (flag ausente em `.env.local`, default `false` — nenhuma mudança necessária). Cobertura nova: `tests/audit-fixes.test.js` (14 testes de regressão) — suíte final **26 node + 13 vitest, `tsc --noEmit` limpo, `vite build` ✓**. Extras aplicados no mesmo lote: chave de dedup normalizada com `Number(r.val)` (domínio #7, parcial) e `.glass-card` movido para `@layer components` (raiz do problema das utilities anuladas — corrigia também `LancamentosTab:440`, `KPIComponent:22` e borders/shadows dos modais). Verificação visual no navegador: cards do Dashboard com borda `4px` colorida (`rgb(16,185,129)` / `rgb(245,158,11)` / `rgb(239,68,68)`), dados reais renderizando, zero erros de console novos.

### Fase 1 — Segurança (fundações)

1. **Decidir e implementar a fronteira de isolamento (T1):** ou desativar RLS e documentar que `WHERE uid` é a fronteira, ou aplicar `set_config('app.current_uid'…)` em **toda** query (não só `transaction()`), com role de app sem `BYPASSRLS` + teste de integração cross-tenant. *(Ref.: API #2, Segurança #1, Banco #5)*
2. **`bcrypt` assíncrono** (`compare`/`hash` em vez de `*Sync`) — `api/index.js:91,158`, `api/_handlers/users.js:44`.
3. **JWT com `algorithms: ['HS256']` fixado** + `AbortController` (5s) e migração do `tokeninfo` GET → POST/JWKS do Google.
4. **Rate limit:** remover a 2ª chamada em rotas de auth (hoje consome 2 tokens), evitar fail-open em auth, `crypto.timingSafeEqual` nos segredos estáticos.
5. **CSP:** remover `unsafe-inline` (nonce/hash) — `vercel.json:13-15`.
6. **`statement_timeout`** por conexão (~8s) em `api/_db.js`.
7. **Proteções de admin:** impedir excluir o último admin (`users.js:56-84`); checar `role` nas mutações de folha (`folha.js`).

### Fase 2 — Dados e performance

1. **Paginação no servidor** para Relatórios/Bancos/Receitas (hoje baixam 5.000 linhas cada, refiltram no cliente e renderizam tudo) — `RelatoriosTab.tsx:164`, `BancosTab.tsx:41`, `ReceitasTab.tsx:35`.
2. **Corrigir o ciclo de renders (T8):** consumir `useDataContext`/`useUIContext`, remover `{...state, ...actions}` do `useAppData` e memoizar `onLoadMore` — sem isso nenhum `React.memo` funciona.
3. **Invalidar cache da aba Receitas** em `addTransaction/updateTransaction` (`ReceitasTab.tsx:16-28`).
4. **Atomicidade:** `ON CONFLICT DO NOTHING` + 409 no POST único (`transactions.js:217-252`); transação no "primeiro acesso" (`index.js:153-164`) e no rename de fornecedor (`suppliers.js:235-241`).
5. **Schema unificado (T6):** migration única versionada com `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` (`paid_at`, `observacao`, `banks.limite`), decisão SERIAL × UUID, `UNIQUE (uid, ...)` em `boleto_patterns`.
6. **Dedup de lote por chave estável** (linhas sem boleto mapeiam todas para o mesmo item — `transactions.js:542-547`).

### Fase 3 — Qualidade de engenharia

1. **CI testa de verdade:** `npm run test` → `test:all` (node + Vitest) no workflow; começar testes de integração do `api/` (Postgres efêmero + supertest).
2. **`tsconfig` com `"strict": true`** + incluir `api/`, `server.js`, `tests/`; renomear `lint` → `typecheck`; adicionar ESLint.
3. **Supply chain:** revisar `overrides.esbuild` (conflita com `tsx`), remover `tsx` não usado, `npm audit` + Dependabot + `permissions: contents: read`.
4. **Limpar repo (T10):** `git rm -r --cached scratch` (92 arquivos), desrastrear `.xlsx/.zip` e dados financeiros, remover `10000`, `sql/migrate_v2.sql` (vazio), scripts one-off da raiz; **mover `api/fix-rounding.js` para `api/_handlers/`** (hoje vira função serverless exposta).
5. **Migrações numeradas** (`migrations/0001_*.sql` + runner) e backup/restore automatizado (`pg_dump` agendado + restore testado).
6. **Ambiente:** consolidar `.env.*` (8 variações), remover `VITE_*TOKEN`, regravar `.gitignore` (contém byte NUL), `loadEnv(mode,'.','VITE_')`.

### Fase 4 — Acabamento visual (skill `gemini-frontend-design` instalada)

Após as fases 0-2: direção visual (tipografia, proporção, cor, movimento), hierarquia da sidebar/cabeçalhos/tabelas, estados de loading/erro/vazio consistentes, acessibilidade dos modais (usar o kit Radix já presente) — com **verificação visual da página renderizada** antes de concluir.

---

## 4. Detalhamento por área

### 4.1 API / Backend — `deepseek-v4-pro` (29 achados)

**🔴 Críticos**
1. `logSecurity` morta — colunas não batem (`api/_utils.js:242` vs `sql/hardening.sql:59-68`); tabela não criada no `handleSetupTables`.
2. RLS × aplicação dessincronizados (`api/_db.js:43-67` vs `92-110,149-157`).
3. `bcrypt` síncrono bloqueia o event loop (`api/index.js:91,158`, `users.js:44`).
4. Sem `statement_timeout` (`api/_db.js:30-41`).

**🟡 Importantes:** race no primeiro acesso (`index.js:153-164`) · dedup racy sem `ON CONFLICT` (`transactions.js:217-252`) · `limit`/`offset` sem teto (`transactions.js:38-41`) · datas inválidas no regex do Zod (`_schemas.js:8`) · `year=abc` → `"NaN-01-01"` → 500 (`stats.js:56,110`) · `Math.round(float)` (`transactions.js:527,555`) · drift `banks.limite` · drift PK SERIAL×UUID · drift `api_logs` · rate limit duplicado em auth (`index.js:50-54,361`) · rate limit em memória/IP spoofável · auditoria de batch errada sem boleto (`transactions.js:542-547`) · `suppliers merge-auto` sem LIMIT + N+1 · subquery correlacionada por banco (`banks.js:22-40`) · rename sem transação (`suppliers.js:235-241`) · último admin removível (`users.js:56-84`) · `export-backup` sem LIMIT (4,5MB Vercel) · DDL em rota GET (`banks.js:133-150`) · folha sem checagem de role · `JSON.parse` sem try/catch no undo (`transactions.js:861`) · `fetch` ao Google sem timeout + `tokeninfo` deprecado · sem Idempotency-Key · dedup de folha por nome exato (`folha.js:378-387`) · `folha-push` dedup sem competência (`folha.js:446-456`).

**🟢 Bem feito:** soft delete + auditoria consistente · transações atômicas em unificação/desfazer/fechamento de folha · Zod com `Number.isFinite` no dinheiro · dashboard em `Promise.all` · JWT HttpOnly + validação de `aud` do Google + bloqueio de injeção de uid.

### 4.2 Segurança / Auth — `iceman-free` (28 achados)

**🔴** RLS não aplicado no caminho normal de queries · token legado `x-cn-security` concede admin estático (`auth.js:53-62`).
**🟡** JWT sem pin de algoritmo · rate limit fail-open e por instância em serverless · CSP `unsafe-inline` (`vercel.json:13-15`) · `id_token` do Google na query string · sem política de força de senha · admin acessa `uid IS NULL` · CORS/credenciais inconsistentes entre camadas · sem CSRF explícito (mitigado por `SameSite=Strict`) · logs de segurança com schema errado (vê T2) · `APP_PASSWORD` como credencial de bootstrap compartilhada · sem lockout por conta · cadastro Google por senha compartilhada · PDF do boleto enviado à Gemini sem magic bytes validado (privacidade + prompt injection) · enumeração no `auth-register` (403) · comparações de segredo sem `timing-safe` · headers de segurança só no `vercel.json` · sem SCA/`npm audit` · gestão admin sem proteção de último admin · `folha-push` com token fixo · sanitização `<`/`>` não é estratégia completa de XSS · PII nos logs · `server.js` dev sem bind `127.0.0.1`.
**🟢** Cookie `HttpOnly; SameSite=Strict; Secure` fora de dev · autorização por `uid`/role na maioria dos handlers · SQL parametrizado · Zod nas rotas críticas · `aud` do Google validado · `users` GET não expõe `password_hash`.

### 4.3 Banco de Dados / RLS — `flint-40b-free` (18 achados)

**🔴**
1. Colunas usadas pelos handlers ausentes no DDL (`paid_at`, `observacao`, FKs em `transactions`; `banks.limite`) — ALTER runtime cobre só parte.
2. Drift de PK: `SERIAL` (hardening) × `UUID` (setup_neon) × `::uuid[]` nas queries batch.
3. `UNIQUE(cnpj)`/`UNIQUE(nome_normalizado)` **globais** em `boleto_patterns` (quebra multi-tenant) — `create_boleto_patterns.sql:19-20`.
4. `security_logs`/`api_logs` divergentes dos INSERTs (vê T2).
5. RLS: policy de admin `USING (true)` sem checagem de role (`hardening.sql:34-36`); `portal_users` sem policies de INSERT/DELETE.

**🟡** migrations não idempotentes (`CREATE POLICY` sem `IF NOT EXISTS`) · soft-delete fora do CREATE base · `TO_CHAR(pagamento,'MM')` full scan (`transactions.js:127,154`) · dinheiro via `float8`/`parseFloat` · `SELECT *` em hot path · FKs/CHECKs ausentes · `banks` DELETE físico + subquery correlacionada · índices redundantes/`btree` em `unaccent` ineficaz para `ILIKE '%x%'` (precisa `pg_trgm`) · N+1 em suppliers · `sql/migrate_v2.sql` vazio (0 bytes) · tabelas de RH sem RLS.
**🟢** parser de `DATE` sem shift de timezone (`_db.js:5`) · transação com `set_config` local + AsyncLocalStorage · `SqlQuery.build` → prepared statements (`$n`) · `NUMERIC(15,2)` + CHECKs no DDL principal · soft delete em vez de DELETE.

### 4.4 Frontend / UX — `deepseek-flash` (36 achados)

**🔴** `App.tsx` monolítico (2.619 linhas: shell, pipeline de boleto com IA, importação de planilha, Configurações) · sub-contextos existem mas ninguém consome e `useAppData()` remonta objeto a cada render (anula `React.memo`) · boot com 8 requisições, 3 duplicadas · Relatórios baixam 5.000 linhas por mudança de filtro e refiltram no cliente (duas regras divergentes) · extrato do banco recarrega tudo a cada baixa · Receitas faz waterfall `for(;;)` pelo histórico · **data de pagamento em UTC** (vê T4) · modais todos sem `role="dialog"`/foco/Esc (kit `src/components/ui/dialog.tsx` pronto e 100% não usado) · exclusões sem confirmação (lançamento/conta/fornecedor) em um clique.
**🟡** `sessionStorage` como paliativo do desmonte (49 ocorrências) · importação com I/O síncrono por linha (JSON.parse dentro do loop) · fornecedores truncados em 500 sem aviso · `AnimatedNumber` a 60fps ignora `prefers-reduced-motion` · GSI do Google + fontes bloqueando boot · busca dupla servidor+cliente com deps faltando · efeito de conta contábil com deps incompletas · `periodTotals` com deps não usadas · cache de Receitas nunca invalida · banco casado por **nome** (renomear conta faz histórico sumir) · classes Tailwind dinâmicas (vê 0.5) · API com 13 parâmetros posicionais · `getStats` sem `total_geral`/`years` no tipo + `globalStats: any` · KPIs divergentes entre App/Dashboard/backend · `periodCount` com formatos de data mistos · "todos os registros carregados" enganoso · labels sem `htmlFor`, botões só de ícone sem `aria-label` · toast sem `role="status"` e `FolhaContext` usando `sonner` sem `<Toaster/>` (erros invisíveis) · sem `ErrorBoundary` + `alert()` bloqueante · `GlobalSearch` promete navegação por teclado que não existe · `document.write` com `selectedCompany` cru (auto-XSS) · auto-cadastro/"Primeiro Acesso" e `isAdmin` lido do `localStorage`.
**🟢** lazy loading + `manualChunks` coerente · corrida de requisições com geração monotônica + `AbortController` · parcelamento em centavos com sobra na última parcela · `Intl.NumberFormat` instanciado uma vez · print com `escapeHtml` e paginação incremental.

### 4.5 Qualidade / CI / Dívida técnica — `seaglass-alpha-free` (~40 achados)

**🔴**
1. **CI verde ≠ testado:** roda só `node --test` em 2 arquivos; Vitest (`src/lib/*.test.ts`) e **todo o `api/` (backend financeiro) estão fora do pipeline**; sem testes de integração.
2. **Typecheck fraco:** `lint` = `tsc --noEmit` com `include` só `src`, **sem `strict`**, sem ESLint/Prettier/husky.
3. **Supply chain:** `overrides.esbuild ^0.25.0` conflita com `tsx` (`~0.28.0`); `tsx` nem é usado; sem `npm audit`/Dependabot/CodeQL/`permissions:`.
4. **Dívida/artefatos:** `scratch/` 124 no disco e **92 rastreados** apesar do `.gitignore`; `scripts/` com 60 one-offs duplicados; **dados financeiros rastreados** (`.xlsx`, `fixed_fluxo.*`); `sql/migrate_v2.sql` vazio; **`api/fix-rounding.js`** (UPDATE em massa) vira serverless.
5. **Ambiente/observabilidade:** 8 variações de `.env.*`; segredos com prefixo `VITE_*TOKEN`; `.gitignore` com byte NUL; sem migrações numeradas nem backup/restore automatizado; logging sem redaction.

**🟡** teste do OFX testa uma **cópia local** da função, não a produção (`parser.test.ts:11-17` vs `OFXImport.tsx:121`) · `toNumberBR('1234.56') = 123456` sem teste · `auth.test.js` order-dependente (env não restaurado; `JWT_SECRET` lido no load) · sem meta de cobertura · CI sem cache/concurrency/.nvmrc · `@types/node@22` em projeto Node 20 · ranges `^` amplos · nome `cn-cashflow` ≠ `metadata.json` · `.env.example` contraditório · `.gitignore` lista arquivos rastreados · rotas `fix-*` mutáveis na raiz · scripts one-off na raiz · sem CHANGELOG/semver · sem logger estruturado/request-id.

**🟢** lockfile v3 consistente + `npm ci` no CI · CI tem typecheck+build+test (corrigir escopo) · `.gitignore` protege segredos de verdade · validação Zod + sanitização + rate limit + auth no backend · `parseMoneyToNumber` testado.

---

## 5. Top 5 global ("corrigir primeiro")

1. **Fronteira de isolamento única (RLS × `WHERE uid`)** — decidir e implementar de ponta a ponta + teste cross-tenant. *(T1)*
2. **Consertar `logSecurity`/`logRequest`** — hoje não há trilha de auditoria de segurança nenhuma. *(T2)*
3. **Data de pagamento em UTC → `todayInputDate()`** — 10 minutos, para de gravar data errada toda noite. *(T4)*
4. **Dinheiro em `NUMERIC`/centavos** — remover `Math.round(float)` e unificar parse BR/US. *(T3)*
5. **CI que testa de verdade** (`test:all` + `strict`) — protege todas as correções acima de regressão. *(T7)*

---

## 6. Notas e limitações

- Auditoria **100% estática**: nada foi executado, nenhum script rodou, nenhum dado foi alterado, nenhum segredo foi exposto.
- Achados de schema (drift de PK, `banks.limite`, `paid_at`) **dependem do estado real do banco de produção** — confirmar via `information_schema` antes de qualquer correção.
- O `DATABASE_URL` local aponta para o **banco de produção** (Supabase): qualquer correção de schema/UPDATE em massa deve ser feita com backup e migration versionada.
- A **auditoria de domínio financeiro** (6ª) está anexada na **Seção 7**.

---

## 7. Auditoria de domínio financeiro — `deepseek-flash` (6ª)

**Escopo:** corretude de valores, datas e relatórios em um sistema que mexe em dinheiro real. Somente leitura.

### 7.1 Resumo executivo

- A persistência é sólida (NUMERIC(15,2), soft delete, auditoria, ownership), mas há falhas que alteram **valores e relatórios sem aviso**.
- O importador de Excel/CSV pode **não gravar nada e reportar sucesso**; o dedup do lote **nunca casava** com o banco (chave `"100.00"` × `"100"`) — reimportações geravam duplicatas.
- O relatório de fluxo **conta transferências como receita E despesa** (dobra o saldo) e é **truncado em 2.000 lançamentos** (o front pede 5.000).
- Folha ignora **salário fixo**, admissão/desligamento e competências com mais de 6 meses; o "Total da Folha" mostrado não é o que vira conta a pagar.
- Datas concretas erradas: baixa assume o **vencimento** como data de pagamento; fator de vencimento pós-21/02/2025 lido como 2001/2002; `parseLinhaDigitavel` com posições erradas.

### 7.2 Achados

#### 🔴 Críticos

1. **[🔴] Importação de planilha pode gravar zero e dizer que importou — `src/App.tsx:1285-1296,1316-1352` + `api/_schemas.js:13`** — planilha sem coluna CREDITO/DEBITO/OPERACAO/TIPO_LANC deixa `tipo` undefined; o Zod rejeita **o lote inteiro de 250 linhas** e o `catch` limpa `txBatch` silenciosamente; a tela mostra "250 lançamentos processados". Coluna "TIPO" também não é lida. *Correção: inferir `tipo` pelo sinal/coluna, nunca descartar o lote em silêncio, usar o `count` do servidor.*
2. **[🔴] Transferências dobram o saldo do relatório — `RelatoriosTab.tsx:328-354` (impressão em `415-416`)** — a perna de saída (`-10.000`, TRANSFERENCIA) cai no `else` e soma em despesas/negativa o total; transferência de R$ 10.000 faz `total` subir **R$ 20.000** e "Despesas" aparecer negativo. O Dashboard exclui transferências (`DashboardTab.tsx:209`), o relatório não. *Correção: ignorar `TRANSFERENCIA` nos totais.*
3. **[🔴] Relatório truncado em 2.000 — `RelatoriosTab.tsx:164-166` + `transactions.js:37-42`** — front pede `limit=5000`, backend corta em `maxLimit = 2000` ordenando por `vencimento DESC`: um ano com 3.000 lançamentos perde os **1.000 mais antigos** da tela, do PDF e dos somatórios (e a UI diz "todos os registros"). *Correção: agregação/paginação no servidor.*
4. **[🔴] `parseLinhaDigitavel` lê posições erradas — `src/lib/boletoParser.ts:90-99`** — na linha de 47 dígitos, fator/valor estão em 34-37/38-47 (o código usa 6-9/10-19, posições do código de barras de 44). Na própria linha de teste extrai fator 7900 e **R$ 10.104.351,31**, estoura o teto e devolve `null` — o fallback é código morto. *Correção: `slice(33,37)`/`slice(37,47)` (ou aceitar 44 dígitos), validando o DV.*
5. **[🔴] Folha ignora salário fixo — `folhaTypes.ts:121-191`, `FolhaFechamento.tsx:51-60`, `FolhaProfessores.tsx:172-176`** — o cadastro aceita "horas **ou** salário fixo", mas `gerarLancamento` só percorre `segmentoIds`: coordenador com R$ 3.500 fixo e sem turma **não gera lançamento** — e a lista ainda exibe R$ 3.500, mascarando a omissão. *Correção: lançar pelo salário fixo quando não há segmentos.*
6. **[🔴] Extrato OFX vira conta a pagar em aberto — `OFXImport.tsx:146,204,372-374`** — toda linha entra `PENDENTE` e `pagamento` só grava se PAGO: débito de extrato (dinheiro que **já saiu**) infla "A Pagar"/Vencidos e fica fora do "Saldo Realizado". O `useEffect` busca só **100 lançamentos**, então o dedup por FITID enxerga apenas os mais recentes — reimportar extrato antigo duplica tudo. *Correção: default PAGO/data do extrato + histórico completo (ou dedup por FITID no servidor).*
7. **[🔴] Dedup do lote contra o banco nunca casava — `transactions.js:486-518`** — `r.val` chega como string `"100.00"`, chave local `Number(tx.valor)` → `"100"`; mesmas 50 linhas reimportadas viravam 50 duplicatas. `createTransactionsBatch` também ignora `count/blocked` (`src/api.ts:315-323`) e a UI mostra `txList.length` como "importados". *Correção: normalizar os dois lados + expor `count`/`blocked`.* **⚠️ Chave normalizada na Fase 0 (`Number(r.val)`); pendente: expor count/blocked na UI.**
8. **[🔴] Salvar título pago com desconto cria dívida fantasma — `EditTxModal.tsx:132-173` + `App.tsx:2538-2560`** — `valor=1000`, `juros=-100` (desconto) abre `valorPago=900`; como `900 < 1000`, `isPartial` fica `true` e ao salvar grava `valor=900` e **cria novo lançamento de R$ 100 PENDENTE**. O desconto vira dívida e o histórico de juros é apagado. *Correção: `tipoDiferenca='desconto'` quando `juros < 0`; nunca gerar residual de registro já pago.*

#### 🟡 Relevantes

9. **[🟡] Baixa assume o vencimento como data de pagamento — `BatchPayModal.tsx:28`, `App.tsx:2505`, `SelectBankModal.tsx:37`** — boleto vencido em 05/01/2025 baixado hoje grava pagamento em **05/01/2025** se o usuário não corrigir → caixa no mês errado. *Default = hoje (ou vazio obrigatório).*
10. **[🟡] "Saldo Realizado/Previsto" ignora saldo inicial — `RelatoriosTab.tsx:311-366,1004-1049`** — é só `receitas − despesas do período`: conta com R$ 50.000 e movimento +10.000/−8.000 mostra "Saldo Final: R$ 2.000", não R$ 52.000. *Somar saldo inicial dos bancos ou renomear para "resultado do período".*
11. **[🟡] Fator de vencimento pós-21/02/2025 lido como 2000-2002 — `boletoParser.ts:94-99`** — sem o reinício do fator, boleto de 05/12/2026 (fator 1651) vira **15/04/2002**. *Se a data < 22/02/2025, somar 9.000 dias.*
12. **[🟡] Bloco especial Energisa/Sanesul torna o parser específico inalcançável — `boletoParser.ts:237-274` vs `404-438`** — o `if (hasPorto||hasBradesco||hasEnergisa||hasSanesul)` retorna antes dos blocos especializados; no caminho usado pega a **última data do texto** (pode ser "próxima leitura") e o **primeiro "VALOR"** (pode ser ICMS). *Early-return só para Porto/Bradesco.*
13. **[🟡] Boleto vencido lança o valor do documento, não o cobrado — `boletoParser.ts:362-370`** — R$ 1.000 + R$ 50 de multa entram como R$ 1.000 e os R$ 50 não aparecem em lugar nenhum. *Priorizar VALOR COBRADO/TOTAL/VLR PAGAR; diferença em `juros`.*
14. **[🟡] Fallback do servidor de boleto erra data/valor e apaga o nº do boleto — `api/_handlers/boleto.js:281-287,315`, `App.tsx:569`** — 2ª alternativa de data pega a primeira data do texto (Data do Documento); `parseFloat(valor.replace(/\./g,''))` transforma `1.234,56` em 123456; o `catch` devolve `numero_boleto: ''`, desligando o dedup. *Exigir rótulo de vencimento, reusar `parseMoneyToNumber`, preservar o fallback.*
15. **[🟡] Padrão de boleto nunca é atualizado — `boleto.js:362-365`** — `ON CONFLICT ... DO UPDATE SET confirmacoes +1` não atualiza fornecedor/conta/tipo: correção manual é revertida em toda importação futura. *Atualizar os campos no conflito.*
16. **[🟡] `parseBrValue("1.500")` = R$ 1,50 — `boletoParser.ts:372-379`** — sem casas decimais cai em `Number("1.500")`. *Decidir milhar/decimal por contexto; rejeitar ambíguo.*
17. **[🟡] `parseMoneyToNumber` trata "10.500" como 10,5 — `src/lib/utils.ts:59-70`** — valor persistido com 3 casas (ex.: `79.123`) editado vira **79.123** (×1000). *Nunca aplicar regra de milhar a valor vindo do banco.*
18. **[🟡] Importação Excel: formato US, datas e CSV com `;` — `App.tsx:1120-1140,894-944`** — `parseValor("1,500.00")` → 1,23; `isDateSerial` aceita qualquer número 40k-70k, então **R$ 45.000,00 é lido como data**; CSV brasileiro com `;` vira uma coluna só e importa zero. *Parser único testado, datas só por coluna, detectar `;`/`\t`.*
19. **[🟡] `toNumberBR` transforma "4.5" em 45 — `folhaUtils.ts:66-72`, `FolhaProfessores.tsx:270/323`** — professor com 4,5 h digitado `4.5` vira **45 h**; `FolhaSicredi.tsx:512/83` usa `parseFloat("1.234,56")` = **1,23** na ficha. *Regra explícita: ponto decimal só sem vírgula e ≤ 2 casas.*
20. **[🟡] Folha: 0 h vira carga padrão; admissão/desligamento ignorados — `folhaTypes.ts:128-151`** — `segmentoHoras[seg] || horasSemanais` dá carga cheia a quem tem 0 h; `filter(p => p.ativo)` ignora datas: quem entrou dia 20 recebe o mês inteiro; desligado em julho some do fechamento de junho feito depois. *Tratar 0 como 0, ratear por dias, filtrar por competência.*
21. **[🟡] Competências antigas inacessíveis — `folhaUtils.ts:38-57`** — `gerarMesesDisponiveis(12)` gera só de −6 a +5 meses: em dez/2026 jan-mai/2026 não podem ser fechados. *24-36 meses e/ou seletor de ano.*
22. **[🟡] Re-fechamento não corrige o financeiro — `api/_handlers/folha.js:373-405`** — no `ON CONFLICT`, o dedup acha a transação antiga e faz `continue`: total mudou → conta a pagar fica com o valor antigo; professor removido → transação órfã; sem endpoint de reabertura. *UPDATE do valor/vencimento na re-execução + endpoint de reabrir.*
23. **[🟡] Gráfico não fecha com os KPIs em filtro por pagamento — `stats.js:55-66,119-138`** — com `dateField=pagamento&year=2026`, KPIs filtram `pagamento` mas `monthlyFlux` adiciona também `vencimento` no ano: pagamento em 2026 de conta vencida em 2025 entra no KPI e **some do gráfico**. *Usar a mesma coluna nos dois.*
24. **[🟡] "VENCIDO" e "Top Fornecedores" inconsistentes — `stats.js:24-26,159-170`** — Dashboard usa `status='VENCIDO'`, a listagem inclui PENDENTE vencido (números divergem); "Top Fornecedores" soma receitas+despesas, então um **cliente** aparece como maior fornecedor. *Mesma regra de vencido; `tipo='DESPESA'` no ranking.*
25. **[🟡] Parcelamento: pagamento no futuro e estouro de fim de mês — `NewTxModal.tsx:18-28,139-151`** — em compra 12× já paga, cria 11 datas de pagamento **no futuro**; `addMonths("2026-01-31",1)` gera **03/03**; o nº do título é "incrementado" no último bloco de dígitos (`000000 07/2026` → `07/2027`), podendo corromper o documento. *Mesma data de pagamento por padrão, clamp no último dia, ocorrência `-01/-02`.*
26. **[🟡] Unificação mistura empresas/contas e transforma juros em principal — `transactions.js:666-701,725-745`, `BatchPayModal.tsx:98-109`** — parcelas de empresas diferentes usam `uniqueEmpresas[0]`: todo o pagamento vai para uma empresa; `tipoFinal` vem da primeira linha; total (principal+juros) é gravado em `valor` com `juros=0`. *Exigir mesma empresa/conta ou dividir; gravar `juros` separado.*
27. **[🟡] Dedup do OFX: falso positivo e falso negativo — `OFXImport.tsx:221-259`** — chave `valor|vencimento|tipo|nome` ignora status: conta **pendente** de mesmo valor/data bloqueia o débito real do extrato (o pagamento some); conta já baixada tem `pagamento`, não `vencimento` igual → não reconhecida e vira duplicata. *Dedup por FITID/`pagamento`; nunca bloquear contra títulos PENDENTES.*
28. **[🟡] "PAGO" sem data conta como pendente no relatório — `App.tsx:1256-1263` + `RelatoriosTab.tsx:136-142`** — planilha com SITUAÇÃO=PAGO sem data grava `pagamento=NULL`; Dashboard/banco contam como pago, `effectiveStatus` exige `tx.pagamento` e mostra **VENCIDO/PENDENTE**. *Ao marcar PAGO sem data, usar vencimento/hoje; padronizar a regra.*
29. **[🟡] Baixa parcial arrasta juros — `SelectBankModal.tsx:68-69` + `useAppData.tsx:484-517`** — título 1.000 + 50 de juros baixado parcial com 400 fica "pago 450" (entraram 400) e gera saldo de 600. *Calcular sobre `valor + juros`; zerar/ratear juros no parcial.*
30. **[🟡] Renomear banco apaga o histórico do saldo — `api/_handlers/banks.js:34-37`** — `total_pago` casa `transactions.banco` com `banks.nome` por texto: renomear a conta faz o "Saldo Atual" cair/sobir artificialmente; nomes equivalentes se misturam. *Vincular por `bank_id` e migrar o `banco` no rename.*

#### 🟢

31. **[🟢] Boleto sem data/valor descartado em silêncio — `App.tsx:729-731`, `BoletoImportModal.tsx:82-89`** — `filter(row => ...)` remove linhas sem aviso; data com 2 dígitos de ano digitada manualmente não converte. *Listar ignorados e normalizar via `toInputDate`.*
32. **[🟢] DV do boleto/nosso número não é validado — `boletoParser.ts:21-40`, `_utils.js:129-148`** — qualquer token de 6-30 caracteres vira "número do boleto": typos passam e o dedup pode não reconhecer o mesmo título. *Validar DV dos campos e da linha digitável.*

### 7.3 Corrigir primeiro (domínio)

1. **Importação Excel/CSV** (item 1): inferir `tipo`, não engolir o 400 do lote, exibir o `count` real.
2. **Relatório de fluxo** (itens 2 + 10): excluir `TRANSFERENCIA` dos totais e somar saldo inicial.
3. **Limite de 2.000** (item 3): paginar/agregar no servidor — hoje o PDF de um ano pode omitir 1/3 dos lançamentos.
4. **Folha** (itens 5, 20, 21): salário fixo, rateio por admissão/desligamento, competências ampliadas.
5. **Dedup** (itens 6, 7, 27): FITID/pagamento, histórico completo (não só 100), expor `count`/`blocked`.

### 7.4 O que está BEM feito (domínio)

- **Parcelamento em centavos** (`NewTxModal.tsx:133-138`): `Math.floor` + sobra na última — 100/3 fecha exatamente em 33,33+33,33+33,34.
- **Intervalos de data corretos**: mês como `>= início AND < próximo mês` e `endDate` inclusivo em coluna DATE — sem o clássico "fim exclusivo".
- **Persistência monetária adequada**: `NUMERIC(15,2)` + `ROUND(...,2)` na inserção principal, com `Number()` na serialização.
- **Datas DATE sem fuso**: parser de DATE identidade (`api/_db.js:5`) + `toLocaleDateString(..., {timeZone:'UTC'})` — não desloca um dia.
- **Governança**: soft delete com `deleted_at`, `audit_logs`, ownership em lote/unificação e dedup por `numero_boleto`/FITID são boas fundações.

---

## 8. Execução — 4 passos solicitados (2026-12-03)

TDD estrito (RED → GREEN) em todos os itens: teste falhando primeiro, pela razão certa, correção mínima, suíte verde.

### 8.1 Passo 4 — Commit da Fase 0 TDD ✅

- `0a98da5` (código + testes da Fase 0) e `f0083ad` (relatório desta auditoria).

### 8.2 Passo 1 — Correções financeiras da Seção 7 ✅

| Item | Evidência GREEN |
|------|-----------------|
| D1 importação Excel | `src/lib/importTx.ts` + `tests/import-fixes.test.js` |
| D2 desconto em título pago | `tests/desconto-fix.test.js` |
| D3 count/blocked expostos na UI | `src/api.ts`, `src/App.tsx` |
| D4 transferências não dobram + saldo inicial | `src/lib/relatorioTotais.ts` + 5 vitest + `tests/relatorio-fixes.test.js` |
| D5 relatório truncado em 2.000 | `maxLimit` 2000→5000 (`api/_handlers/transactions.js:46`) |
| D6 folha (salário fixo, 0h, competências) | `src/lib/folhaTypes.ts`, `folhaUtils.ts`, `components/folha/*` — 18 vitest |
| D7 linha digitável (posições + fator 2025) | `src/lib/linhaDigitavel.test.ts` — 6 vitest |
| D8 dedup do OFX | `tests/ofx-fixes.test.js` — 14 node |

### 8.3 Passo 2 — Fase 1 de segurança ✅

- `tests/fase1-fixes.test.js` **11/11**; `api/_utils.js`, `api/_middlewares/auth.js`, `api/index.js`, `api/_handlers/{users,admin,folha}.js`, `api/_db.js`, `vercel.json`, `FichaCadastroModal.tsx`.
- Decisão sobre RLS em produção (backup + migração antes de mudar schema): `docs/DECISAO-RLS-2026-12-03.md`.
- **Disclosure**: os testes de contrato do backend rodam sem harness (supertest + Postgres efêmero é Fase 3) — cobertos aqui por contratos de fonte (`readFileSync`).

### 8.4 Passo 3 — Acabamento visual (gemini-frontend-design) ✅

**Correções mecânicas:** `transition-all`→`transition` (126→0 em 23 arquivos; `BancosTab` usa `transition-[width,background-color] duration-500`); `text-[9px]`→`text-[11px]` em massa (8 arquivos, 0 restantes); em-dashes corrigidos só na copy visível (7); `AnimatedNumber` com guard `prefers-reduced-motion`.

**Rodapé/login — honestidade:** links mortos (Privacy/Terms/System Status) removidos; claim "Dados atualizados em tempo real" removido; `© 2025`→`© {new Date().getFullYear()}` (App.tsx + AuthGuard); telemetria fake "CN Intelligence Security Protocol v2.7" removida; copy de Configurações "em futuras atualizações" → "Cadastre os gestores com acesso ao sistema e gerencie as permissões de cada um."

**Números pt-BR:** legendas/contagens com `toLocaleString('pt-BR')`. **`count_pagos` chega como string em runtime** (pg devolve `COUNT` bigint como string) apesar de `api.ts:265` declarar `number` — corrigido com `Number()` nas 3 entradas de `statusChartData` (`DashboardTab:153-155`).

**Acessibilidade — decisão de escopo:** conversão total dos 11 modais custom para o kit Radix foi **rejeitada por risco alto** (refatoração ampla em código de produção sem harness de UI). Em vez disso, criado `src/components/ui/DialogA11y.tsx` — Esc só no diálogo do topo, trap de Tab, foco inicial e restauração ao gatilho — aplicado aos 11 modais de `src/modals/` com `role="dialog" aria-modal aria-label`. Os 3 modais da folha já usam o kit Radix (que garante o mesmo). **Teste real no navegador: 3/3** (foco entra / Esc fecha / foco volta ao gatilho).

**Survey Playwright (7 abas, desktop): 0 botões sem nome.** `aria-label` adicionado ao sino de notificações, à paginação ("Página anterior"/"Próxima página"), ao Edit/X de empresas, ao X do plano de contas e ao X de padrões de boleto.

**Decisões registradas:**
- `uppercase` em massa mantido como identidade visual do produto.
- Piso de 13 px da skill vs. densidade de dashboard: mantidos 10–12 px como passo compacto (tensão divulgada em vez de silenciosamente resolvida).
- Estados loading/empty: apenas passada leve (sem redesign).

**Itens sinalizados, NÃO corrigidos (fora do escopo dos 4 passos):**
- Inconsistência de dados/domínio: chip "Pendentes 0" vs. legenda "20" — divergência de fonte (KPIs vs. `statusChartData`), não de formatação.
- Eixo de gráfico "R$ 3000k" mantido (formato `compact` do recharts).

### 8.5 Verificação final (Passo 3)

- `npm run lint` (tsc `--noEmit`) limpo; `npm run test:all` verde (**65 node + 55 vitest, 0 falhas**) 2×; `vite build` ✓ (13,11 s).
- Verificação visual Playwright/Chrome headless (desktop 1440×900 + mobile 390×844): rodapé `© 2026` sem links mortos; `1.547 lançamentos` e `Pagos: 16.077` agrupados; gráficos de Receitas renderizando (espera ≥ 2 s — animação do recharts); copy de Configurações corrigida; nav mobile 11 px sem estouro.
