import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import {
  decodeLinhaDigitavelBoleto,
  extractPdfTextFromBase64,
  hasExplicitUserWriteConfirmation,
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
