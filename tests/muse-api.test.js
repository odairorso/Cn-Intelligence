import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidMuseToken, buildFilters } from '../api/_handlers/muse.js';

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
