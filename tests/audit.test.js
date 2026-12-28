import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAuditFilters } from '../api/_handlers/audit.js';

test('buildAuditFilters normaliza os filtros do log de auditoria', () => {
  const f = buildAuditFilters({
    action: 'MUSE_CREATE',
    usuario: ' muse ',
    tabela: 'transactions',
    de: '2026-12-01',
    ate: '2026-12-31',
    limit: '50',
  });
  assert.deepEqual(f, {
    action: 'MUSE_CREATE',
    search: null,
    usuario: 'muse',
    tabela: 'transactions',
    de: '2026-12-01',
    ate: '2026-12-31',
    limit: 50,
  });

  // Vazio → padrões seguros
  assert.deepEqual(buildAuditFilters({}), {
    action: null, search: null, usuario: null, tabela: null,
    de: null, ate: null, limit: 100,
  });

  // Datas inválidas são ignoradas (não viram filtro)
  assert.equal(buildAuditFilters({ de: '01/01/2026' }).de, null);
  assert.equal(buildAuditFilters({ ate: 'amanha' }).ate, null);

  // Limite clampado entre 1 e 500; inválido/0 cai pro padrão 100
  assert.equal(buildAuditFilters({ limit: '9999' }).limit, 500);
  assert.equal(buildAuditFilters({ limit: '0' }).limit, 100);
  assert.equal(buildAuditFilters({ limit: '-5' }).limit, 1);
  assert.equal(buildAuditFilters({ limit: 'abc' }).limit, 100);

  // action 'TODOS' é preservado (o handler ignora esse valor)
  assert.equal(buildAuditFilters({ action: 'TODOS' }).action, 'TODOS');
});
