// Testes de regressão das correções da auditoria 2026-12-03 (Fase 0).
// Cada teste falha contra o código anterior à correção e volta a passar
// depois dela. Contratos de código-fonte são usados onde não existe harness
// de teste de comportamento (React/JSX sem testing-library).
import './setup.js';
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

// Extrai as colunas de um INSERT INTO tabela (col1, col2, ...)
function insertColumns(src, table) {
  const m = src.match(new RegExp(`INSERT\\s+INTO\\s+${table}\\s*\\(([^)]+)\\)`, 'i'));
  return m ? m[1].split(',').map((c) => c.trim()) : null;
}

// Extrai as colunas declaradas num CREATE TABLE IF NOT EXISTS tabela (...)
function ddlColumns(sqlSrc, table) {
  const m = sqlSrc.match(
    new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\s*\\(([\\s\\S]*?)\\n\\s*\\);`, 'i')
  );
  if (!m) return null;
  return m[1]
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('--') && !/^(PRIMARY|FOREIGN|UNIQUE|CONSTRAINT|CHECK)\b/i.test(l))
    .map((l) => l.split(/\s+/)[0]);
}

async function importNamed(file, names) {
  try {
    return await import(file);
  } catch (e) {
    assert.fail(`${file} deve exportar ${names.join('/')}: ${e.message}`);
  }
}

// ─────────────────────────────────────────────────────────────
// 1. Auditoria de segurança precisa gravar de verdade (T2)
// ─────────────────────────────────────────────────────────────
test('logSecurity insere nas colunas que o DDL de security_logs define', () => {
  const utils = read('api/_utils.js');
  const ddl = read('sql/hardening.sql');

  const cols = insertColumns(utils, 'security_logs');
  assert.ok(cols, 'api/_utils.js deve conter INSERT INTO security_logs');

  const ddlCols = ddlColumns(ddl, 'security_logs');
  assert.ok(ddlCols && ddlCols.length > 3, 'sql/hardening.sql deve criar security_logs');

  const missing = cols.filter((c) => !ddlCols.includes(c));
  assert.deepStrictEqual(
    missing,
    [],
    `colunas usadas no INSERT e inexistentes no DDL: ${missing.join(', ')} (o log falharia em silêncio)`
  );
});

test('logRequest insere nas colunas que o DDL de api_logs define', () => {
  const admin = read('api/_handlers/admin.js');
  const ddl = read('sql/hardening.sql');

  const cols = insertColumns(admin, 'api_logs');
  assert.ok(cols, 'api/_handlers/admin.js deve conter INSERT INTO api_logs');

  const ddlCols = ddlColumns(ddl, 'api_logs');
  assert.ok(ddlCols && ddlCols.length > 3, 'sql/hardening.sql deve criar api_logs');

  const missing = cols.filter((c) => !ddlCols.includes(c));
  assert.deepStrictEqual(
    missing,
    [],
    `colunas usadas no INSERT e inexistentes no DDL: ${missing.join(', ')} (métricas seriam perdidas)`
  );
});

test('security_logs é criada em runtime (não depende só do script manual)', () => {
  const utils = read('api/_utils.js');
  const admin = read('api/_handlers/admin.js');
  assert.ok(
    /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+security_logs/i.test(`${utils}\n${admin}`),
    'api/_utils.js ou admin.js devem criar security_logs em runtime'
  );
});

// ─────────────────────────────────────────────────────────────
// 2. Dinheiro: arredondamento em decimal real, não float (T3)
// ─────────────────────────────────────────────────────────────
test('transactions.js não arredonda dinheiro com Math.round(float)', () => {
  const tx = read('api/_handlers/transactions.js');
  assert.ok(
    !tx.includes('Math.round(Number('),
    'usar NUMERIC(15,2)/ROUND(::numeric,2) — Math.round(x*100)/100 perde centavos (1.005 → 1.00)'
  );
});

test('moneyForInsert preserva centavos e rejeita valores não finitos', async () => {
  const { moneyForInsert } = await importNamed('../api/_utils.js', ['moneyForInsert']);

  // O bug antigo: Math.round(1.005 * 100) / 100 === 1.00 (centavo perdido).
  // O valor é repassado ao Postgres, que arredonda em NUMERIC(15,2) decimal.
  assert.strictEqual(moneyForInsert(1.005), 1.005);
  assert.strictEqual(moneyForInsert('100.00'), 100);
  assert.strictEqual(moneyForInsert(0), 0);
  assert.strictEqual(moneyForInsert(-42.7), -42.7);

  // 'NaN'::numeric já apareceu no banco — não pode ser gerado de novo.
  assert.strictEqual(moneyForInsert('NaN'), null);
  assert.strictEqual(moneyForInsert(Infinity), null);
  assert.strictEqual(moneyForInsert(-Infinity), null);
  assert.strictEqual(moneyForInsert(undefined), null);
  assert.strictEqual(moneyForInsert(null), null);
  assert.strictEqual(moneyForInsert('abc'), null);
});

// ─────────────────────────────────────────────────────────────
// 3. Parâmetros de filtro não podem derrubar o request (T12)
// ─────────────────────────────────────────────────────────────
test('isValidYear/isValidMonth rejeitam lixo antes de virar data no SQL', async () => {
  const { isValidYear, isValidMonth } = await importNamed('../api/_utils.js', ['isValidYear', 'isValidMonth']);

  assert.strictEqual(isValidYear('2026'), true);
  assert.strictEqual(isValidYear(2026), true);
  assert.strictEqual(isValidYear('abc'), false);   // parseInt('abc') → 'NaN-01-01' → 500
  assert.strictEqual(isValidYear('20260'), false);
  assert.strictEqual(isValidYear('26'), false);
  assert.strictEqual(isValidYear(''), false);

  assert.strictEqual(isValidMonth('1'), true);
  assert.strictEqual(isValidMonth('12'), true);
  assert.strictEqual(isValidMonth('00'), false);
  assert.strictEqual(isValidMonth('13'), false);
  assert.strictEqual(isValidMonth('abc'), false);  // '2026-abc-01' → 500
});

test('handlers de stats e transactions validam year/month', () => {
  const stats = read('api/_handlers/stats.js');
  const tx = read('api/_handlers/transactions.js');
  assert.ok(stats.includes('isValidYear'), 'stats.js deve validar year (hoje: parseInt sem checagem)');
  assert.ok(tx.includes('isValidYear'), 'transactions.js deve validar year');
  assert.ok(tx.includes('isValidMonth'), 'transactions.js deve validar month');
});

test('TransactionSchema rejeita data de calendário inexistente', async () => {
  const { TransactionSchema } = await importNamed('../api/_schemas.js', ['TransactionSchema']);

  const base = { uid: 'u', fornecedor: 'f', valor: 10, tipo: 'DESPESA' };

  // O regex antigo só checava o formato: 2026-99-99 passava e o Postgres
  // respondia 500 em vez de 400.
  assert.strictEqual(TransactionSchema.safeParse({ ...base, vencimento: '2026-99-99' }).success, false);
  assert.strictEqual(TransactionSchema.safeParse({ ...base, vencimento: '2026-02-31' }).success, false);
  assert.strictEqual(TransactionSchema.safeParse({ ...base, vencimento: '2026-02-29' }).success, false); // 2026 não é bissexto

  // ...sem rejeitar datas válidas:
  assert.strictEqual(TransactionSchema.safeParse({ ...base, vencimento: '2026-12-31' }).success, true);
  assert.strictEqual(TransactionSchema.safeParse({ ...base, vencimento: '2024-02-29' }).success, true); // bissexto
  assert.strictEqual(
    TransactionSchema.safeParse({ ...base, vencimento: '2026-12-31', pagamento: '2026-99-99' }).success,
    false
  );
});

// ─────────────────────────────────────────────────────────────
// 4. "Hoje" é data local, nunca UTC (T4)
// ─────────────────────────────────────────────────────────────
test('nenhum componente grava "hoje" via toISOString (adiantava 1 dia após 21h)', () => {
  const files = [
    'src/hooks/useAppData.tsx',
    'src/components/folha/FolhaFechamento.tsx',
    'src/components/folha/FolhaProfessores.tsx',
  ];
  for (const f of files) {
    assert.ok(
      !read(f).includes("toISOString().split('T')[0]"),
      `${f} deve usar todayInputDate() (data local), não toISOString() (UTC)`
    );
  }
});

// ─────────────────────────────────────────────────────────────
// 5. Boot sem requisições duplicadas (T5)
// ─────────────────────────────────────────────────────────────
test('boot não refaz buscas que o provider/Dashboard já fazem', () => {
  const app = read('src/App.tsx');
  const calls = app.match(/fetchTransactions\(false, 'TODOS'\)/g) || [];
  assert.ok(
    calls.length <= 1,
    `App.tsx deve chamar fetchTransactions(false,'TODOS') no máximo 1x (encontrado: ${calls.length}) — o provider já busca no boot e o efeito resetava a paginação`
  );

  const provider = read('src/hooks/useAppData.tsx');
  assert.ok(
    !provider.includes('fetchStats()'),
    'o provider não deve buscar stats no boot: o Dashboard busca ao montar (e refaz a cada retorno de aba, mantendo frescor)'
  );
});

// ─────────────────────────────────────────────────────────────
// 6. Tailwind: classes literais, nunca montadas em runtime (T5)
// ─────────────────────────────────────────────────────────────
test('DashboardTab não monta classes Tailwind dinamicamente', () => {
  const d = read('src/tabs/DashboardTab.tsx');
  assert.ok(
    !d.includes('${item.color}'),
    'usar mapa literal de classes (border-success, bg-success/15, ...) — o scanner do Tailwind não gera `${item.color}`'
  );
});

// ─────────────────────────────────────────────────────────────
// 7. Impressão: todo campo interpolado passa por escapeHtml (T5)
// ─────────────────────────────────────────────────────────────
test('relatório de impressão escapa todos os campos interpolados', () => {
  const r = read('src/tabs/RelatoriosTab.tsx');
  for (const v of ['selectedCompany', 'tipoLabel', 'periodDisplay', 'statusLabel']) {
    assert.ok(
      r.includes(`escapeHtml(${v})`),
      `escapeHtml(${v}) — selectedCompany é editável pelo usuário (vetor de XSS no document.write)`
    );
  }
});

// ─────────────────────────────────────────────────────────────
// 8. Saldo da conta soma apenas números (T5)
// ─────────────────────────────────────────────────────────────
test('saldo da conta do extrato soma apenas números', () => {
  const b = read('src/tabs/BancosTab.tsx');
  assert.ok(
    b.includes('Number(currentBank.total_pago'),
    'Number() em total_pago — sem isso, string + number concatenava ou virava NaN'
  );
});

test('glass-card vive em @layer components para as utilities vencerem', () => {
  const css = read('src/index.css');
  // CSS fora de layer vence qualquer @layer utilities do Tailwind: o
  // .glass-card anulava border-l-4/border-success/shadow escritos nos cards.
  const wrapped = /@layer components\s*\{[\s\S]*?\.glass-card\s*\{/.test(css);
  assert.ok(
    wrapped,
    '.glass-card deve estar dentro de @layer components — senão border-l-4/border-success/shadow dos cards continuam anulados'
  );
});

test('dedup do lote compara valores com a mesma normalização nos dois lados', () => {
  const tx = read('api/_handlers/transactions.js');
  // Chave local: `${Number(tx.valor)}` → "100". Chave vinda do Postgres:
  // `${r.val}` → "100.00" (NUMERIC vira string). Nunca casavam → reimportar
  // as mesmas 50 linhas criava 50 duplicatas.
  assert.ok(
    /Number\(r\.val\)/.test(tx),
    'normalizar r.val com Number() ao montar existingCompositeKeys — o dedup contra o banco nunca casava'
  );
});
