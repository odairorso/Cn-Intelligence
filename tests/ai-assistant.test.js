import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import {
  decodeLinhaDigitavelBoleto,
  extractPdfTextFromBase64,
  hasExplicitUserWriteConfirmation,
  savePendingAction,
  loadPendingAction,
  clearPendingAction,
  summarizeAuditRow,
} from '../api/_handlers/aiAssistant.js';
import { splitTelegramChunks } from '../api/_handlers/telegram.js';

test('decodeLinhaDigitavelBoleto decodifica boleto Itaú (R$ 364,72) e Bradesco (R$ 79,00)', () => {
  const itau = decodeLinhaDigitavelBoleto('34191.48709 07213.010593 84923.950004 8 16670000036472');
  assert.ok(itau);
  assert.equal(itau.banco_emissor, 'Itaú');
  assert.equal(itau.valor, 364.72);
  assert.equal(itau.vencimento, '21/12/2026');

  const bradesco = decodeLinhaDigitavelBoleto('23793.39605 97800.658466 05999.999708 6 16660000007900');
  assert.ok(bradesco);
  assert.equal(bradesco.banco_emissor, 'Bradesco');
  assert.equal(bradesco.valor, 79);
  assert.equal(bradesco.vencimento, '20/12/2026');

  assert.equal(decodeLinhaDigitavelBoleto('Qual saldo do banco Sicredi?'), null);
});

test('hasExplicitUserWriteConfirmation bloqueia perguntas/cobranças e libera confirmações explícitas', () => {
  // Deve bloquear
  assert.equal(hasExplicitUserWriteConfirmation('??', 'baixa'), false);
  assert.equal(hasExplicitUserWriteConfirmation('Cadê a resposta', 'baixa'), false);
  assert.equal(hasExplicitUserWriteConfirmation('nao', 'baixa'), false);
  assert.equal(hasExplicitUserWriteConfirmation('Qual valor pago esse mês de água', 'baixa'), false);
  assert.equal(hasExplicitUserWriteConfirmation('Consegui ver se já está lançado?', 'criar'), false);
  assert.equal(hasExplicitUserWriteConfirmation('quanto paguei na folha?', 'estornar'), false);

  // Deve liberar
  assert.equal(hasExplicitUserWriteConfirmation('SIM CONTA SICREDI DATA DO DIA 16', 'baixa'), true);
  assert.equal(hasExplicitUserWriteConfirmation('pode baixar no BB FACEMS hoje', 'baixa'), true);
  assert.equal(hasExplicitUserWriteConfirmation('sim, pode lançar como pendente', 'criar'), true);
  assert.equal(hasExplicitUserWriteConfirmation('Mais esse', 'criar'), true);
  assert.equal(hasExplicitUserWriteConfirmation('estorna esse pagamento', 'estornar'), true);
  assert.equal(hasExplicitUserWriteConfirmation('altera o valor para 500', 'editar'), true);
  assert.equal(hasExplicitUserWriteConfirmation('esse ai e da facems empresa', 'editar'), true);
  assert.equal(hasExplicitUserWriteConfirmation('quais estão duplicados?', 'excluir'), false);
  assert.equal(hasExplicitUserWriteConfirmation('tenta agora', 'excluir'), false);
  assert.equal(hasExplicitUserWriteConfirmation('sim', 'excluir'), false);
  assert.equal(hasExplicitUserWriteConfirmation('sim', 'excluir', { action: 'excluir', transaction_ids: ['abc'] }), true);
  assert.equal(hasExplicitUserWriteConfirmation('sim, pode excluir os duplicados', 'excluir'), true);
  assert.equal(hasExplicitUserWriteConfirmation('apaga esses 5 do simples nacional', 'excluir'), true);
});

test('splitTelegramChunks divide respostas longas sem perder conteúdo', () => {
  assert.deepEqual(splitTelegramChunks('curta', 100), ['curta']);

  const block = 'Linha de lançamento financeiro com detalhes completos.\n';
  const longText = block.repeat(100);
  const chunks = splitTelegramChunks(longText, 500);
  assert.ok(chunks.length > 5);
  assert.ok(chunks.every((c) => c.length <= 500));
  const joined = chunks.join('\n').replace(/\s+/g, ' ').trim();
  const original = longText.replace(/\s+/g, ' ').trim();
  assert.equal(joined, original);
});

test('hasExplicitUserWriteConfirmation aceita correção ("não, é a conta X") e resposta curta com ação pendente', () => {
  // Correção que começa com "não" NÃO é mais bloqueada
  assert.equal(hasExplicitUserWriteConfirmation('não, é a conta 3.2', 'editar'), true);
  assert.equal(hasExplicitUserWriteConfirmation('troca pra CN', 'editar'), true);
  assert.equal(hasExplicitUserWriteConfirmation('não, troca pra FACEMS', 'editar'), true);

  // Com ação pendente, a resposta curta do usuário (nome da conta, código, "sim") confirma
  assert.equal(hasExplicitUserWriteConfirmation('Aluguel', 'editar', { action: 'editar', transaction_id: 'x' }), true);
  assert.equal(hasExplicitUserWriteConfirmation('3.2', 'editar', { action: 'editar' }), true);
  assert.equal(hasExplicitUserWriteConfirmation('sim', 'baixa', { action: 'baixa', transaction_id: 'x' }), true);
  assert.equal(hasExplicitUserWriteConfirmation('FACEMS', 'editar', { action: 'editar' }), true);

  // Negação/cancelamento puros continuam bloqueados, mesmo com pendência
  assert.equal(hasExplicitUserWriteConfirmation('não', 'editar', { action: 'editar' }), false);
  assert.equal(hasExplicitUserWriteConfirmation('cancela', 'editar', { action: 'editar' }), false);
});

test('savePendingAction/loadPendingAction/clearPendingAction guardam o id do lançamento entre mensagens', async () => {
  const chat = 'test-chat-pending-123';
  await clearPendingAction(chat);
  assert.equal(await loadPendingAction(chat), null);

  await savePendingAction(chat, { action: 'editar', transaction_id: '550e8400-e29b-41d4-a716-446655440000', empresa: 'FACEMS' });
  const loaded = await loadPendingAction(chat);
  assert.ok(loaded);
  assert.equal(loaded.action, 'editar');
  assert.equal(loaded.transaction_id, '550e8400-e29b-41d4-a716-446655440000');
  assert.equal(loaded.empresa, 'FACEMS');

  await clearPendingAction(chat);
  assert.equal(await loadPendingAction(chat), null);
});

test('extractPdfTextFromBase64 extrai texto de PDF de boleto localmente sem depender do Gemini', async () => {
  const doc = new jsPDF();
  doc.text('Beneficiario: EDITORA E DISTRIBUIDORA EDUCACIONAL SA', 10, 20);
  doc.text('Pagador: RODRIGO DE OLIVEIRA MALVINO', 10, 30);
  doc.text('Valor: 79,00 Vencimento: 20/12/2026 Nosso Numero: 78008278809', 10, 40);
  const base64 = Buffer.from(doc.output('arraybuffer')).toString('base64');

  const extracted = await extractPdfTextFromBase64(base64);
  assert.match(extracted, /EDITORA E DISTRIBUIDORA EDUCACIONAL SA/i);
  assert.match(extracted, /RODRIGO DE OLIVEIRA MALVINO/i);
  assert.match(extracted, /78008278809/);
  assert.equal(await extractPdfTextFromBase64(''), '');
});

test('summarizeAuditRow classifica origem MUSE, TELEGRAM_IA e SISTEMA e extrai detalhes', () => {
  const museRow = summarizeAuditRow({
    id: 101,
    action: 'MUSE_CREATE',
    tabela: 'transactions',
    record_id: 'tx-1',
    created_at: '2026-12-29T12:00:00.000Z',
    dados_novos: JSON.stringify({
      fornecedor: 'ENERGISA',
      valor: '450.5',
      empresa: 'CN',
      banco: 'Sicredi CN',
      status: 'PAGO',
    }),
  });
  assert.equal(museRow.origem, 'MUSE');
  assert.equal(museRow.action, 'MUSE_CREATE');
  assert.equal(museRow.detalhes.fornecedor, 'ENERGISA');
  assert.equal(museRow.detalhes.valor, 450.5);
  assert.equal(museRow.detalhes.empresa, 'CN');

  const tgRow = summarizeAuditRow({
    id: 102,
    action: 'AI_BAIXA',
    tabela: 'transactions',
    record_id: 'tx-2',
    dados_novos: { fornecedor: 'QUIMISUL', valor: 349.5, status: 'PAGO' },
  });
  assert.equal(tgRow.origem, 'TELEGRAM_IA');
  assert.equal(tgRow.detalhes.fornecedor, 'QUIMISUL');

  const sysRow = summarizeAuditRow({
    id: 103,
    action: 'UPDATE',
    tabela: 'suppliers',
    record_id: 'sup-1',
    dados_novos: '{invalido',
  });
  assert.equal(sysRow.origem, 'SISTEMA');
  assert.deepEqual(sysRow.detalhes, {});
});
