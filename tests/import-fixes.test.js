// Testes de regressão da importação de planilhas — item 1 da Seção 7 da
// auditoria: uma linha sem `tipo` derrubava o lote inteiro (400) e a tela
// ainda mostrava "N lançamentos processados" com zero gravado.
// Contratos de código-fonte (React/JSX sem harness de comportamento).
import './setup.js';
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

test('App classifica o tipo via inferirTipoLinha e nunca manda tipo indefinido', () => {
  const app = read('src/App.tsx');
  assert.match(
    app,
    /import \{[^}]*inferirTipoLinha[^}]*\} from '\.\/lib\/importTx'/,
    'App.tsx deve importar inferirTipoLinha de src/lib/importTx'
  );
  assert.match(app, /const tipo = inferred\.tipo;/, 'tipo deve vir da inferência, não de variável anulável');
  assert.doesNotMatch(
    app,
    /let tipo: Transaction\['tipo'\] \| undefined/,
    'a variável tipo anulável (que gerava enum undefined no Zod) deve ter sido removida'
  );
});

test('coluna TIPO participa da leitura da operação na importação', () => {
  const app = read('src/App.tsx');
  assert.match(app, /\[\.\.\.COLUNAS_OPERACAO\]/, 'o App deve ler as colunas de operação pela lista COLUNAS_OPERACAO');
  const lib = read('src/lib/importTx.ts');
  assert.match(lib, /'TIPO'/, 'COLUNAS_OPERACAO deve incluir a coluna TIPO');
});

test('falha de envio de lote é contada e reportada (nada é descartado em silêncio)', () => {
  const app = read('src/App.tsx');
  const contagens = app.match(/totalFalha \+= loteSize/g) || [];
  assert.ok(
    contagens.length >= 2,
    'os dois pontos de envio de lote (intermediário e final) devem somar totalFalha no catch'
  );
});

test('mensagem final usa as contagens REAIS do servidor', () => {
  const app = read('src/App.tsx');
  assert.match(app, /montarMensagemImportacao\(\{/, 'a notificação final deve passar por montarMensagemImportacao');
  assert.doesNotMatch(
    app,
    /lançamentos processados na importação/,
    'a mensagem antiga, que contava linhas mapeadas, deve ter sido removida'
  );
  assert.match(app, /totalServidor \+= r\?\.count/, 'deve acumular o count devolvido pelo servidor');
  assert.match(app, /totalBloqueado \+= r\?\.blocked/, 'deve acumular o blocked devolvido pelo servidor');
});

test('createTransactionsBatch devolve count/blocked do servidor', () => {
  const api = read('src/api.ts');
  assert.match(
    api,
    /async createTransactionsBatch\([\s\S]*?\): Promise<\{ count\?: number; blocked\?: number/,
    'o retorno deve expor count/blocked em vez de Promise<void>'
  );
  assert.match(
    api,
    /if \(!res\.ok\) throw await buildHttpError\(res, 'Failed to create transactions batch'\);[\s\S]{0,300}?return res\.json\(\)\.catch\(\(\) => \(\{\}\)\);/,
    'deve ler o corpo da resposta (201/207) sem quebrar com corpo vazio'
  );
});
