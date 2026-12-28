import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidMuseToken, buildFilters, parseCriarLancamentoInput } from '../api/_handlers/muse.js';

test('isValidMuseToken valida token, rejeita errado/vazio e desabilita sem env', () => {
  process.env.MUSE_API_TOKEN = 'muse-token-teste-123';

  assert.equal(isValidMuseToken('muse-token-teste-123'), true);
  assert.equal(isValidMuseToken('  muse-token-teste-123  '), true); // trim
  assert.equal(isValidMuseToken('token-errado'), false);
  assert.equal(isValidMuseToken(''), false);
  assert.equal(isValidMuseToken(undefined), false);
  assert.equal(isValidMuseToken(null), false);

  // Sem token configurado = API desabilitada
  delete process.env.MUSE_API_TOKEN;
  assert.equal(isValidMuseToken('muse-token-teste-123'), false);
});

test('buildFilters normaliza filtros de lançamentos', () => {
  const f = buildFilters({
    empresa: ' CN ',
    status: 'pendente',
    vencimento_inicio: '2027-01-01',
    vencimento_fim: '2027-01-31',
    termo: ' hapvida ',
    limit: '50',
  });
  assert.deepEqual(f, {
    empresa: 'CN',
    status: 'PENDENTE',
    vencInicio: '2027-01-01',
    vencFim: '2027-01-31',
    termo: 'hapvida',
    limit: 50,
  });

  // Vazio → padrões seguros
  assert.deepEqual(buildFilters({}), {
    empresa: null,
    status: null,
    vencInicio: null,
    vencFim: null,
    termo: null,
    limit: 100,
  });

  // Limite é limitado a 200 e cai pro padrão se inválido
  assert.equal(buildFilters({ limit: '999' }).limit, 200);
  assert.equal(buildFilters({ limit: 'abc' }).limit, 100);
  assert.equal(buildFilters({ limit: '0' }).limit, 100);

  // Datas em formato inválido são ignoradas (não viram filtro)
  assert.equal(buildFilters({ vencimento_inicio: '01/01/2027' }).vencInicio, null);
  assert.equal(buildFilters({ vencimento_fim: 'amanha' }).vencFim, null);
});

test('parseCriarLancamentoInput valida o corpo da criação de lançamento', () => {
  const ok = parseCriarLancamentoInput({
    fornecedor: 'Hapvida',
    descricao: 'Plano de saúde',
    empresa: 'CN',
    valor: 100.5,
    vencimento: '2027-01-15',
    conta_contabil: '3.2',
    numero_boleto: '12345',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.data.fornecedor, 'Hapvida');
  assert.equal(ok.data.valor, 100.5);
  assert.equal(ok.data.vencimento, '2027-01-15');
  assert.equal(ok.data.contaContabil, '3.2');
  assert.equal(ok.data.numeroBoleto, '12345');

  // Arredonda o valor para 2 casas
  assert.equal(parseCriarLancamentoInput({ fornecedor: 'X', descricao: 'D', empresa: 'CN', valor: 10.999, vencimento: '2027-01-15' }).data.valor, 11);

  // Inválidos
  assert.equal(parseCriarLancamentoInput({}).ok, false);
  assert.equal(parseCriarLancamentoInput({ fornecedor: 'X', descricao: 'D', empresa: 'CN', valor: 0, vencimento: '2027-01-15' }).ok, false);
  assert.equal(parseCriarLancamentoInput({ fornecedor: 'X', descricao: 'D', empresa: 'CN', valor: -10, vencimento: '2027-01-15' }).ok, false);
  assert.equal(parseCriarLancamentoInput({ fornecedor: 'X', descricao: 'D', empresa: 'CN', valor: 10, vencimento: '15/01/2027' }).ok, false);
  assert.equal(parseCriarLancamentoInput({ fornecedor: 'X', descricao: 'D', valor: 10, vencimento: '2027-01-15' }).ok, false); // sem empresa
});
