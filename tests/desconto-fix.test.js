// Teste de regressão — item 8 da Seção 7 da auditoria: salvar um título PAGO
// com desconto (juros < 0) reabria o modal em "parcial", regravava o valor
// líquido e criava um lançamento fantasma pelo desconto.
// Contrato de código-fonte (React/JSX sem harness de comportamento).
import './setup.js';
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('EditTxModal deriva o padrão de diferença do juros do título (desconto quando juros < 0)', () => {
  const modal = read('src/modals/EditTxModal.tsx');
  assert.doesNotMatch(
    modal,
    /setTipoDiferenca\('parcial'\);\s*\n\s*\}, \[transaction\]\);/,
    'o default não pode ser fixo em parcial: título com desconto (juros < 0) reabria como parcial'
  );
  assert.match(
    modal,
    /setTipoDiferenca\([^)]*juros[^)]*<\s*0[^)]*\?\s*'desconto'\s*:\s*'parcial'/,
    'o default deve ser desconto quando transaction.juros < 0, senão parcial'
  );
});

test('ramo desconto preserva o valor original, o juros negativo e não envia residual', () => {
  const modal = read('src/modals/EditTxModal.tsx');
  const ramoDesconto = modal.match(
    /else if \(isPartial && tipoDiferenca === 'desconto'\) \{[\s\S]{0,220}?\}/
  );
  assert.ok(ramoDesconto, 'o ramo "desconto" deve existir no handleSubmit');
  assert.match(ramoDesconto[0], /finalValor = valOriginalNum/, 'desconto mantém o valor original da conta');
  assert.match(ramoDesconto[0], /finalJuros = -saldoRestante/, 'desconto grava o desconto como juros negativo');
  assert.doesNotMatch(
    ramoDesconto[0],
    /partialInfoToSend/,
    'desconto NÃO pode enviar partialInfo (é isso que cria o lançamento fantasma)'
  );
});

test('só o ramo parcial envia residual para o App criar o saldo', () => {
  const modal = read('src/modals/EditTxModal.tsx');
  const ramoParcial = modal.match(/if \(isPartial && tipoDiferenca === 'parcial'\) \{[\s\S]{0,300}?\}/);
  assert.ok(ramoParcial, 'o ramo "parcial" deve continuar existindo (é o fluxo legítimo de pagamento parcial)');
  assert.match(ramoParcial[0], /partialInfoToSend = \{/, 'apenas o ramo parcial monta o residual');

  const app = read('src/App.tsx');
  assert.match(
    app,
    /if \(partialInfo && partialInfo\.saldoRestante > 0\) \{/,
    'o App só cria o lançamento de saldo quando recebe partialInfo explícito'
  );
});
