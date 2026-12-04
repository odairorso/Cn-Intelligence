// Testes das correções da auditoria 2026-12-03 — Seção 7, itens 6, 6b e 27
// (importação de extrato OFX — src/OFXImport.tsx).
//
// Estratégia: o componente é TSX e `node --test` não importa JSX. Os testes
// transpilam o módulo de PRODUÇÃO com o `typescript` do próprio projeto e o
// importam de verdade (node_modules/.ofx-fixes-test) — o que se testa é a
// função exportada pelo código-fonte, nunca uma cópia local (o anti-padrão
// apontado pela auditoria 4.5 contra parser.test.ts). Contratos de fonte
// (readFileSync) são usados apenas para o que depende de montagem do
// componente (JSX/effect), exatamente como tests/audit-fixes.test.js.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

const TRANSPILE_OPTS = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
  jsx: ts.JsxEmit.ReactJSX,
  isolatedModules: true,
};

/** Transpila src/OFXImport.tsx (+ api.ts) e importa o módulo de produção. */
async function loadOfxModule() {
  const outDir = path.join(root, 'node_modules', '.ofx-fixes-test');
  mkdirSync(outDir, { recursive: true });
  const emit = (rel, outName) => {
    const { outputText } = ts.transpileModule(read(rel), { compilerOptions: TRANSPILE_OPTS });
    // Imports relativos passam a apontar para os .mjs transpilados no mesmo
    // diretório (o resto do grafo — react, motion, lucide — resolve normal).
    const code = outputText.replace(
      /from '(\.\/[^']+)'/g,
      (_m, spec) => `from './${spec.replace(/^\.\//, '')}.mjs'`
    );
    writeFileSync(path.join(outDir, outName), code);
  };
  emit('src/api.ts', 'api.mjs');
  emit('src/OFXImport.tsx', 'OFXImport.mjs');
  return import(pathToFileURL(path.join(outDir, 'OFXImport.mjs')).href);
}

const REQUIRED_EXPORTS = [
  'parseOFX',
  'buildOfxImportPayload',
  'buildOfxDedupIndex',
  'isOfxDuplicateRow',
];

/** Módulo de produção com as funções puras exportadas (falha no RED com mensagem clara). */
async function ofx() {
  const m = await loadOfxModule();
  for (const name of REQUIRED_EXPORTS) {
    assert.equal(
      typeof m[name],
      'function',
      `src/OFXImport.tsx deve exportar ${name}(...) — a lógica testável precisa viver no código de produção`
    );
  }
  return m;
}

// ─── Fixtures ──────────────────────────────────────────────────────────────

const SAMPLE_OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
SECURITY:NONE
ENCODING:UTF-8
<OFX>
<BANKMSGSRSV1>
<STMTTRNRS>
<STMTRS>
<CURDEF>BRL>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260815
<TRNAMT>-150.00
<FITID>BANCO001-20260815-001
<MEMO>PADARIA CENTRAL LTDA
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20260816
<TRNAMT>2500.00
<FITID>BANCO001-20260816-002
<MEMO>CLIENTE XYZ SA
</STMTTRN>
</BANKTRANLIST>
</STMTRS>
</STMTTRNRS>
</BANKMSGSRSV1>
</OFX>`;

/** Linha de extrato de débito (dinheiro que JÁ saiu da conta). */
const makeRow = (overrides = {}) => ({
  fitid: 'BANCO001-20260815-001',
  dtposted: '15/08/2026',
  trnamt: -150,
  trntype: 'DEBIT',
  memo: 'PADARIA CENTRAL LTDA',
  fornecedor: 'PADARIA CENTRAL LTDA',
  descricao: 'PADARIA CENTRAL LTDA',
  empresa: 'CN',
  status: 'PAGO',
  banco: '',
  tipo: 'DESPESA',
  vencimento: '15/08/2026',
  duplicate: false,
  selected: true,
  ...overrides,
});

/** Lançamento existente no sistema (shape de Transaction usado no dedup). */
const makeTx = (overrides = {}) => ({
  id: 'tx-1',
  uid: 'u1',
  fornecedor: 'PADARIA CENTRAL LTDA',
  descricao: 'Boleto agosto',
  empresa: 'CN',
  vencimento: '15/08/2026',
  valor: 150,
  status: 'PENDENTE',
  tipo: 'DESPESA',
  ...overrides,
});

// ─────────────────────────────────────────────────────────────
// Item 6 — extrato não pode virar conta a pagar em aberto
// ─────────────────────────────────────────────────────────────
test('parseOFX: movimento de extrato nasce PAGO (dinheiro já movimentado)', async () => {
  const { parseOFX } = await ofx();
  const rows = parseOFX(SAMPLE_OFX);
  assert.equal(rows.length, 2, 'as duas linhas do extrato devem ser lidas');
  assert.equal(
    rows[0].status,
    'PAGO',
    'débito de extrato é dinheiro que já saiu: nascer PENDENTE inflava "A Pagar"/"VENCidos ' +
      'e ficava fora do Saldo Realizado (item 6)'
  );
  assert.equal(rows[0].tipo, 'DESPESA');
  assert.equal(rows[0].dtposted, '15/08/2026');
  assert.equal(rows[1].tipo, 'RECEITA');
});

test('buildOfxImportPayload: pagamento recebe a data do extrato quando o status é PAGO', async () => {
  const { parseOFX, buildOfxImportPayload } = await ofx();
  const row = parseOFX(SAMPLE_OFX)[0];
  const payload = buildOfxImportPayload(row, 'uid-1');

  assert.equal(payload.status, 'PAGO');
  assert.equal(
    payload.pagamento,
    row.dtposted,
    'o extrato movimentou em 15/08/2026: a data do extrato é a data de pagamento (item 6)'
  );
  assert.equal(payload.vencimento, row.dtposted, 'vencimento acompanha a data do extrato');
  assert.equal(payload.uid, 'uid-1');
});

test('buildOfxImportPayload: status PENDENTE/VENCIDO escolhido na revisão não grava pagamento (título em aberto)', async () => {
  const { buildOfxImportPayload } = await ofx();

  // Caso preservado de propósito: quando o movimento corresponde a um título
  // ainda em aberto, o usuário marca PENDENTE/VENCIDO na revisão e o sistema
  // não pode registrar data de pagamento.
  const pendente = buildOfxImportPayload(makeRow({ status: 'PENDENTE' }), 'uid-1');
  assert.equal(pendente.status, 'PENDENTE');
  assert.strictEqual(pendente.pagamento, null, 'PENDENTE não pode receber data de pagamento');

  const vencido = buildOfxImportPayload(makeRow({ status: 'VENCIDO' }), 'uid-1');
  assert.equal(vencido.status, 'VENCIDO');
  assert.strictEqual(vencido.pagamento, null, 'VENCIDO não pode receber data de pagamento');
});

test('buildOfxImportPayload: FITID vai na descrição, valor é módulo e banco vazio vira null', async () => {
  const { buildOfxImportPayload } = await ofx();
  const payload = buildOfxImportPayload(makeRow(), 'uid-1');

  assert.equal(payload.descricao, 'PADARIA CENTRAL LTDA [OFX:BANCO001-20260815-001]');
  assert.equal(payload.valor, 150, 'débito entra como valor absoluto');
  assert.strictEqual(payload.banco, null);
  assert.equal(payload.tipo, 'DESPESA');
});

// ─────────────────────────────────────────────────────────────
// Item 6b — dedup por FITID precisa enxergar o histórico completo
// ─────────────────────────────────────────────────────────────
test('dedup do OFX busca o histórico completo com limit=5000 (não só 100)', () => {
  const src = read('src/OFXImport.tsx');
  const call =
    /fetchTransactions\(\s*false,\s*'TODOS',\s*undefined,\s*undefined,\s*undefined,\s*\{\s*limit:\s*5000\s*\}\s*\)/;
  assert.match(
    src,
    call,
    'o useEffect de montagem deve chamar fetchTransactions(false, "TODOS", ..., { limit: 5000 }): ' +
      'com limit padrão (100) o dedup via FITID só via os lançamentos mais recentes e reimportar ' +
      'um extrato antigo duplicava tudo (item 6b)'
  );
});

test('contrato: o componente usa as funções puras testadas (não uma implementação paralela)', () => {
  const src = read('src/OFXImport.tsx');
  assert.match(src, /buildOfxImportPayload\(\s*row\b/, 'handleConfirm deve montar o payload via buildOfxImportPayload');
  assert.match(src, /buildOfxDedupIndex\(\s*transactions\s*\)/, 'o índice de dedup deve ser construído via buildOfxDedupIndex');
  assert.match(src, /isOfxDuplicateRow\(\s*row\s*,\s*dedupIndex\s*\)/, 'isDuplicate deve delegar a isOfxDuplicateRow');
});

// ─────────────────────────────────────────────────────────────
// Item 27 — dedup sem falso positivo e sem falso negativo
// ─────────────────────────────────────────────────────────────
test('dedup: FITID de importação anterior reconhece a linha (regressão)', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    makeTx({ descricao: 'PADARIA CENTRAL LTDA [OFX:BANCO001-20260815-001]' }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow({ fitid: 'BANCO001-20260815-001' }), index),
    true,
    'FITID é a prova identitária do movimento e deve bloquear a reimportação'
  );
  assert.equal(
    isOfxDuplicateRow(makeRow({ fitid: 'FITID-NOVO' }), index),
    false,
    'FITID diferente não é o mesmo movimento'
  );
});

test('dedup: título PENDENTE de mesmo valor/data NÃO bloqueia o débito do extrato (falso positivo)', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    makeTx({ status: 'PENDENTE', vencimento: '15/08/2026' }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow(), index),
    false,
    'título em aberto não é prova de movimento: bloquear faria o pagamento do extrato sumir ' +
      '(item 27 — o débito real ficava sem registrar)'
  );
});

test('dedup: título VENCIDO de mesmo valor/data também não bloqueia', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    makeTx({ status: 'VENCIDO', vencimento: '15/08/2026' }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow(), index),
    false,
    'VENCIDO continua sendo dívida aberta: não pode engolir o débito do extrato'
  );
});

test('dedup: título já baixado é reconhecido pela DATA DE PAGAMENTO (falso negativo)', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    // Baixado: pagou em 15/08 (data do extrato), vencimento era 10/08.
    makeTx({ status: 'PAGO', vencimento: '10/08/2026', pagamento: '15/08/2026' }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow(), index),
    true,
    'título baixado em 15/08 é o mesmo movimento do extrato de 15/08: comparar pelo vencimento ' +
      '(10/08) não casava e o lançamento virava duplicata (item 27)'
  );
});

test('dedup: PAGO sem data de pagamento não bloqueia (não verificável)', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    makeTx({ status: 'PAGO', vencimento: '15/08/2026', pagamento: undefined }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow(), index),
    false,
    'sem data de pagamento não há como provar quando o dinheiro saiu: bloquear arriscaria ' +
      'engolir o movimento real do extrato (item 27)'
  );
});

test('dedup: nome diferente desambiguia pagamento de mesmo valor/data', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    makeTx({
      status: 'PAGO',
      vencimento: '15/08/2026',
      pagamento: '15/08/2026',
      fornecedor: 'FARMACIA VIDA LTDA',
    }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow(), index),
    false,
    'pagamentos de mesmo valor na mesma data mas de fornecedores diferentes não são duplicata'
  );
});

test('dedup: fornecedor parcial (contido) continua reconhecendo o título baixado', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    makeTx({ status: 'PAGO', vencimento: '15/08/2026', pagamento: '15/08/2026' }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow({ fitid: 'OUTRO', fornecedor: 'PADARIA CENTRAL' }), index),
    true,
    'nome do extrato contido no nome do título baixado é o mesmo fornecedor'
  );
});

test('dedup: título baixado em outra data não bloqueia', async () => {
  const { buildOfxDedupIndex, isOfxDuplicateRow } = await ofx();
  const index = buildOfxDedupIndex([
    makeTx({ status: 'PAGO', vencimento: '10/08/2026', pagamento: '20/08/2026' }),
  ]);

  assert.equal(
    isOfxDuplicateRow(makeRow(), index),
    false,
    'movimento de 15/08 não corresponde a título baixado em 20/08'
  );
});
