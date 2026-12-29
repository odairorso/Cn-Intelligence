import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtBRL, fmtNum } from '../api/_fmt.js';
import { normKey } from '../api/_resolvers.js';

test('fmtBRL formata valores monetários com 2 casas decimais', () => {
  const r = fmtBRL(1234.5);
  assert.ok(r.includes('1.234'), 'deve agrupar milhares');
  assert.ok(r.endsWith(',50'), 'deve ter 2 casas decimais (vírgula)');
  assert.ok(fmtBRL(0).endsWith(',00'));
});

test('fmtNum formata números com 2 casas decimais', () => {
  assert.ok(fmtNum(1234.5).endsWith(',50'));
  assert.ok(fmtNum(0).endsWith(',00'));
  assert.ok(fmtNum(null).endsWith(',00'));
});

test('normKey normaliza fornecedor para comparação', () => {
  assert.equal(normKey('FACEMS'), 'FACEMS');
  assert.equal(normKey('facems'), 'FACEMS');
  assert.equal(normKey('Laboratório'), 'LABORATORIO');
  assert.equal(normKey('  CN  '), 'CN');
  assert.equal(normKey(''), '');
  assert.equal(normKey(null), '');
});
