// Testes de regressão da Fase 1 — segurança (auditoria 2026-12-03, Seção 3).
// Contratos de código-fonte (readFileSync): a API não tem harness de
// integração (supertest + Postgres efêmero é Fase 3, item 1).
import './setup.js';
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('item 2: bcrypt assíncrono em todos os handlers', () => {
  const files = ['api/index.js', 'api/_handlers/users.js', 'api/_handlers/admin.js'];
  for (const f of files) {
    const src = read(f);
    assert.ok(
      !/bcrypt\.(compareSync|hashSync)/.test(src),
      `${f}: bcrypt *Sync ainda presente (bloqueia o event loop)`,
    );
  }
  assert.match(read('api/index.js'), /await bcrypt\.compare\(/);
  assert.match(read('api/index.js'), /await bcrypt\.hash\(/);
  assert.match(read('api/_handlers/users.js'), /await bcrypt\.hash\(/);
  assert.match(read('api/_handlers/admin.js'), /await bcrypt\.hash\(/);
});

test('item 3: jwt.verify com algorithms fixado em HS256', () => {
  const src = read('api/_middlewares/auth.js');
  assert.match(
    src,
    /jwt\.verify\(\s*token,\s*JWT_SECRET,\s*\{\s*algorithms:\s*\['HS256'\]\s*\}\s*\)/,
    'jwt.verify deve fixar algorithms: HS256 (bloqueia confusão de algoritmo)',
  );
});

test('item 3: tokeninfo via POST com AbortController de 5s', () => {
  const src = read('api/index.js');
  assert.ok(
    !src.includes('tokeninfo?id_token='),
    'token do Google não pode ir na query string (vaza em logs/proxies)',
  );
  assert.match(src, /oauth2\.googleapis\.com\/tokeninfo/);
  assert.match(src, /method:\s*'POST'/);
  assert.match(src, /new AbortController\(\)/);
  assert.match(
    src,
    /abort\(\),\s*5000\s*\)/,
    'timeout de 5s no fetch ao Google (AbortController)',
  );
});

test('item 4: rate limit não é cobrado 2x em rotas de auth', () => {
  const src = read('api/index.js');
  assert.match(
    src,
    /if \(!isAuthRoute && !\(await checkRateLimit\(req, res\)\)\) return;/,
    'a chamada geral do dbStorage.run deve pular rotas de auth (já cobradas no topo)',
  );
});

test('item 4: rate limit fail-closed nas rotas de auth', () => {
  const idx = read('api/index.js');
  assert.match(
    idx,
    /checkRateLimit\(req, res,\s*\{\s*failClosed:\s*true\s*\}\)/,
    'rotas de auth não podem falhar aberto quando o DB de rate limit cai',
  );
  const utils = read('api/_utils.js');
  assert.match(utils, /failClosed/);
  assert.match(utils, /status\(503\)/, 'fail-closed responde 503 em vez de permitir');
});

test('item 4: timingSafeEqual nos segredos estáticos', () => {
  const utils = read('api/_utils.js');
  assert.match(utils, /timingSafeEqual/);
  assert.match(utils, /export const safeEqual/);

  const idx = read('api/index.js');
  assert.ok(!/password\s*===\s*APP_PASSWORD/.test(idx), 'comparação direta de APP_PASSWORD removida');
  assert.ok(!/companyPassword\s*!==\s*APP_PASSWORD/.test(idx), 'comparação direta de APP_PASSWORD removida');
  assert.match(idx, /safeEqual\(/);

  const auth = read('api/_middlewares/auth.js');
  assert.ok(
    !/securityToken\s*===\s*EXPECTED_TOKEN/.test(auth),
    'token legado não pode ser comparado com ===',
  );
  assert.match(auth, /safeEqual\(\s*securityToken,\s*EXPECTED_TOKEN\s*\)/);
});

test('item 6: statement_timeout por conexão no pool pg', () => {
  const src = read('api/_db.js');
  assert.match(src, /statement_timeout/, 'pool deve declarar statement_timeout (~8s)');
  assert.match(src, /statement_timeout:\s*8000/);
});

test('item 7: último administrador não pode ser excluído', () => {
  const src = read('api/_handlers/users.js');
  assert.match(src, /SELECT email, role FROM portal_users WHERE id/, 'DELETE precisa ler o role');
  assert.match(src, /WHERE role = 'admin'/, 'contagem de administradores antes de excluir');
  assert.match(src, /último administrador/);
});

test('item 7: mutações de folha exigem role admin', () => {
  const src = read('api/_handlers/folha.js');
  assert.match(src, /apenas administradores podem alterar a folha/);
  const guards = src.match(/req\.authRole !== 'admin'/g) || [];
  assert.ok(
    guards.length >= 5,
    `esperado guarda de role em >= 5 handlers de folha (atual: ${guards.length})`,
  );
});

test('item 5: CSP sem unsafe-inline em script-src', () => {
  const src = read('vercel.json');
  const m = src.match(/"Content-Security-Policy",\s*"value":\s*"([^"]+)"/);
  assert.ok(m, 'header CSP presente no vercel.json');
  const csp = m[1];
  const scriptSrc = (csp.match(/script-src ([^;]+)/) || [])[1] || '';
  assert.ok(scriptSrc.includes("'self'"), "script-src mantém 'self'");
  assert.ok(!scriptSrc.includes('unsafe-inline'), 'script-src não pode ter unsafe-inline');
  // style-src mantém unsafe-inline: os estilos inline (style={}) do React
  // dependeriam de refactor global (nonce por request) — fora do escopo.
  assert.match(csp, /style-src[^;]*'unsafe-inline'/);
});

test('item 5: impressão da ficha dispara print pelo contexto pai (sem <script> inline)', () => {
  const src = read('src/components/folha/FichaCadastroModal.tsx');
  assert.ok(!src.includes('<script>'), 'docHTML não pode conter <script> (bloqueado pelo CSP)');
  assert.match(src, /win\.document\.close\(\);/);
  assert.match(src, /win\.print\(\)/, 'print chamado pelo pai após document.close');
});
