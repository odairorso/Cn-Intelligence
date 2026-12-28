import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normKey } from '../api/_resolvers.js';

test('normKey normaliza para comparação (sem acento, maiúsculas, só A-Z0-9)', () => {
  assert.equal(normKey('FACEMS'), 'FACEMS');
  assert.equal(normKey('facems'), 'FACEMS');
  assert.equal(normKey('Facems'), 'FACEMS');
  assert.equal(normKey('Laboratório'), 'LABORATORIO');
  assert.equal(normKey('Laboratorio'), 'LABORATORIO');
  assert.equal(normKey('Itaquiraí'), 'ITAQUIRAI');
  assert.equal(normKey('Itaquirai'), 'ITAQUIRAI');
  assert.equal(normKey('3.2'), '32');
  assert.equal(normKey('  CN  '), 'CN');
  assert.equal(normKey(''), '');
  assert.equal(normKey(null), '');
  assert.equal(normKey(undefined), '');
});
