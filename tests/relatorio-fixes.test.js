// Testes de regressão das correções dos itens 2, 10 e 3 da auditoria
// 2026-12-03 (relatórios e limite de registros).
// - Item 2: totais do relatório delegam para a lib pura (transferências
//   fora dos somatórios) — comportamento coberto em
//   src/lib/relatorioTotais.test.ts; aqui fica o contrato de integração.
// - Item 10: rótulos de "Saldo" viram "Resultado do Período" (a soma dos
//   saldos iniciais dos bancos num recorte de mês estaria errada sem o
//   acumulado de períodos anteriores).
// - Item 3: maxLimit 2000 → 5000 e aviso honesto de truncamento na UI.
// Contratos de código-fonte (readFileSync) onde não há harness de React.
import './setup.js';
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('item 3: backend aceita até 5000 registros por requisição', () => {
  const src = read('api/_handlers/transactions.js');
  const m = src.match(/const\s+maxLimit\s*=\s*(\d+)/);
  assert.ok(m, 'maxLimit deve estar declarado em transactions.js');
  assert.ok(Number(m[1]) >= 5000, `maxLimit deve ser >= 5000 (atual: ${m[1]})`);
});

test('item 3: relatório pede 5000 usando a constante única', () => {
  const src = read('src/tabs/RelatoriosTab.tsx');
  assert.match(
    src,
    /const\s+RELATORIO_LIMITE_REGISTROS\s*=\s*5000/,
    'constante RELATORIO_LIMITE_REGISTROS = 5000 deve existir',
  );
  assert.match(
    src,
    /getTransactions\(\s*RELATORIO_LIMITE_REGISTROS/,
    'getTransactions deve usar RELATORIO_LIMITE_REGISTROS (número solto)',
  );
});

test('item 3: UI avisa quando o limite de registros é atingido', () => {
  const src = read('src/tabs/RelatoriosTab.tsx');
  assert.match(
    src,
    /reportTransactions\.length\s*>=\s*RELATORIO_LIMITE_REGISTROS/,
    'banner condicionado ao total carregado atingir o limite',
  );
  assert.match(
    src,
    /registros atingido/,
    'texto do aviso de truncamento deve estar presente',
  );
  assert.match(
    src,
    /podem estar incompletos/,
    'o aviso deve dizer que totais/contagens/PDF podem estar incompletos',
  );
});

test('item 2: relatório delega os totais para a lib pura (sem loop inline)', () => {
  const src = read('src/tabs/RelatoriosTab.tsx');
  assert.match(
    src,
    /import\s*\{[^}]*calcularTotaisRelatorio[^}]*\}\s*from\s*'\.\.\/lib\/relatorioTotais'/,
    'RelatoriosTab deve importar calcularTotaisRelatorio',
  );
  assert.match(
    src,
    /calcularTotaisRelatorio\(\s*filteredData/,
    'periodTotals deve chamar calcularTotaisRelatorio(filteredData, ...)',
  );
  assert.ok(
    !/totalDespesas\s*\+=\s*valorTotal/.test(src),
    'loop inline de totais deve ter sido removido (fonte única na lib)',
  );
});

test('item 10: rótulos de saldo viram resultado do período', () => {
  // O relatório é gerado pelo backend (jspdf-autotable) com rótulos claros,
  // sem os termos ambíguos "Saldo ... Final" do HTML antigo.
  const backend = read('api/_report.js');
  for (const velho of [
    'Saldo Realizado (Caixa)',
    'Saldo Previsto (Final)',
    'Saldo Final Líquido (Previsto)',
    'SALDO PREVISTO FINAL',
  ]) {
    assert.ok(!backend.includes(velho), `rótulo antigo ainda presente no PDF: "${velho}"`);
  }
  for (const novo of [
    'TOTAL MOVIMENTADO',
    'RECEITAS',
    'DESPESAS',
    'EM ABERTO',
  ]) {
    assert.ok(backend.includes(novo), `rótulo claro ausente no PDF: "${novo}"`);
  }
});

test('item 2: impressão usa os totais do período (fonte única)', () => {
  const src = read('src/tabs/RelatoriosTab.tsx');
  // O relatório agora é gerado no backend (rota relatorio-pdf), que consome
  // os totais do período via SQL (fonte única), sem montar HTML no frontend.
  assert.ok(src.includes("relatorio-pdf"), 'frontend referencia a rota backend relatorio-pdf');
  assert.match(src, /fetch\(/, 'frontend usa fetch para gerar o PDF');
  const backend = read('api/_report.js');
  assert.match(backend, /soma_receitas/, 'backend calcula totais de receitas no SQL');
  assert.match(backend, /soma_despesas/, 'backend calcula totais de despesas no SQL');
});
