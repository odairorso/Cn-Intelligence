import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isOfxContent,
  parseOfxExtrato,
  matchBankAccount,
  extractCpfCnpjFromBankText,
} from '../api/_lib/extratoOfx.js';
import {
  conciliarExtratoOfx,
  detectGroupTransferTarget,
} from '../api/_lib/extratoConciliacao.js';
import { isExtratoPdfText, parseBbPdfText } from '../api/_lib/extratoPdf.js';

const MOCK_BANKS = [
  { id: 'b-cei', nome: 'BB Cei', agencia: '0954-7', conta: '42617-2' },
  { id: 'b-facems', nome: 'BB FACEMS', agencia: '0954-7', conta: '40151-x' },
  { id: 'b-unopar', nome: 'BB UNOPAR', agencia: '0954-7', conta: '45893-7' },
  { id: 'b-sicredi', nome: 'Sicredi CN', agencia: '0903', conta: '34429-2' },
];

const SAMPLE_BB_OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
CHARSET:1252
<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<BANKACCTFROM><BANKID>1<ACCTID>42617-2<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>20261201000000[-3:BRT]
<DTEND>20261228000000[-3:BRT]
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261207000000[-3:BRT]<TRNAMT>-29650.00<FITID>202612071<CHECKNUM>610954000040151<NAME>Transferência enviada<MEMO>07/12 11:07 FACULDADE C E M G S E EP</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261204000000[-3:BRT]<TRNAMT>43000.00<FITID>202612041<NAME>Transferido da poupança<MEMO>04/12 09:51 MARIA SC CAMACHO</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261207000000[-3:BRT]<TRNAMT>-11111.58<FITID>202612072<NAME>BB Rende Fácil<MEMO>Rende Facil</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261209000000[-3:BRT]<TRNAMT>-69.70<FITID>202612091<NAME>Pix - Enviado<MEMO>09/12 18:04 PIX Marketplace</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261209000000[-3:BRT]<TRNAMT>69.70<FITID>202612092<NAME>Pix - Rejeitado<MEMO>09/12 18:04 Erro. Pix não efetuado</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261216000000[-3:BRT]<TRNAMT>-15259.68<FITID>202612161<NAME>Folha de Pagamento<MEMO>Folha</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>316.00<DTASOF>20261228000000[-3:BRT]</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

test('isOfxContent reconhece OFX sem extensão pelo cabeçalho OFXHEADER', () => {
  assert.equal(isOfxContent(Buffer.from(SAMPLE_BB_OFX, 'latin1')), true);
  assert.equal(isOfxContent(Buffer.from('%PDF-1.4\n...', 'latin1')), false);
});

test('matchBankAccount reconhece Sicredi 9030000000344292 como 34429-2 e BB 40151-X como 40151-x', () => {
  assert.equal(matchBankAccount('748', '9030000000344292', MOCK_BANKS)?.nome, 'Sicredi CN');
  assert.equal(matchBankAccount('1', '40151-X', MOCK_BANKS)?.nome, 'BB FACEMS');
  assert.equal(matchBankAccount('1', '42617-2', MOCK_BANKS)?.nome, 'BB Cei');
  assert.equal(matchBankAccount('1', '45893-7', MOCK_BANKS)?.nome, 'BB UNOPAR');
});

test('parseOfxExtrato filtra BB Rende Fácil, pareia Pix Rejeitado e preserva ordem_extrato', () => {
  const parsed = parseOfxExtrato(SAMPLE_BB_OFX, MOCK_BANKS);
  assert.equal(parsed.contaSistema?.nome, 'BB Cei');
  assert.equal(parsed.resumo.totalLinhasOfx, 6);
  assert.equal(parsed.resumo.totalRendeFacilIgnorados, 1);
  assert.equal(parsed.resumo.totalMovimentosReais, 5);
  assert.equal(parsed.resumo.totalParesPixRejeitado, 1);
  assert.deepEqual(parsed.movimentos.map((m) => m.ordemExtrato), [1, 2, 3, 4, 5]);
});

test('detectGroupTransferTarget reconhece transferência entre contas do grupo e ignora Maria SC Camacho e CNPJ próprio no Sicredi', () => {
  const tr = detectGroupTransferTarget(
    { direcao: 'DEBITO', valorAbs: 29650, textoBanco: 'Transferência enviada — 07/12 11:07 FACULDADE C E M G S E EP', checknum: '610954000040151', cpfCnpj: null },
    'BB Cei'
  );
  assert.equal(tr?.contaOrigem, 'BB Cei');
  assert.equal(tr?.contaDestino, 'BB FACEMS');

  const maria = detectGroupTransferTarget(
    { direcao: 'CREDITO', valorAbs: 43000, textoBanco: 'Transferido da poupança — 04/12 09:51 MARIA SC CAMACHO', checknum: '', cpfCnpj: null },
    'BB Cei'
  );
  assert.equal(maria, null);

  const proprioCol = detectGroupTransferTarget(
    { direcao: 'CREDITO', valorAbs: 99.01, textoBanco: 'RECEBIMENTO PIX-PIX_CRED 24227497000143 COLEGIO NAVIRAI L', checknum: '', cpfCnpj: '24227497000143' },
    'Sicredi CN'
  );
  assert.equal(proprioCol, null);
});

test('conciliarExtratoOfx casa lote agrupado, conta boletos repetidos, não duplica FITID e marca fornecedor desconhecido como DUVIDA', () => {
  const ofxBoletos = `OFXHEADER:100\n<OFX><BANKACCTFROM><BANKID>748<ACCTID>9030000000344292</BANKACCTFROM><BANKTRANLIST>
  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261221<TRNAMT>-79.00<FITID>FIT-1<MEMO>LIQUIDACAO BOLETO 38733648000140 EDITORA E DISTR</STMTTRN>
  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261221<TRNAMT>-79.00<FITID>FIT-2<MEMO>LIQUIDACAO BOLETO 38733648000140 EDITORA E DISTR</STMTTRN>
  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261221<TRNAMT>-79.00<FITID>FIT-3<MEMO>LIQUIDACAO BOLETO 38733648000140 EDITORA E DISTR</STMTTRN>
  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261221<TRNAMT>-150.00<FITID>FIT-4<MEMO>PAGAMENTO PIX 99999999999 FORNECEDOR INEXISTENTE LTDA</STMTTRN>
  </BANKTRANLIST></OFX>`;

  const parsed = parseOfxExtrato(ofxBoletos, MOCK_BANKS);
  const res = conciliarExtratoOfx({
    parsedOfx: parsed,
    pagosNoBanco: [
      { id: 't1', fornecedor: 'EDITORA E DISTRIBUIDORA EDUCACIONAL SA', tipo: 'DESPESA', valor: 79, juros: 0, pagamento: '2026-12-21', ofx_fitid: null },
      { id: 't2', fornecedor: 'EDITORA E DISTRIBUIDORA EDUCACIONAL SA', tipo: 'DESPESA', valor: 79, juros: 0, pagamento: '2026-12-21', ofx_fitid: 'FIT-2' },
    ],
    pendentesAbertos: [
      { id: 'p1', fornecedor: 'EDITORA E DISTRIBUIDORA EDUCACIONAL SA', descricao: 'ALUNO X', empresa: 'UNOPAR', tipo: 'DESPESA', valor: 79, vencimento: '2026-12-20', conta_contabil_id: 21 },
    ],
    fornecedores: [
      { id: 's1', nome: 'EDITORA E DISTRIBUIDORA EDUCACIONAL SA', cnpj: '38.733.648/0001-40' },
    ],
    historicoFornecedores: [],
    apelidosFornecedores: [],
  });

  // Dos 3 boletos de R$ 79,00: 2 já pagos (1 por contagem sem FITID, 1 por FITID) e 1 propõe baixa do pendente
  assert.equal(res.contadores.JA_PAGO, 2);
  assert.equal(res.contadores.PROPOR_BAIXA, 1);
  // Fornecedor desconhecido gera DUVIDA (nunca cadastra)
  assert.equal(res.contadores.DUVIDA, 1);
  assert.equal(res.itens[3].motivoDuvida, 'FORNECEDOR_DESCONHECIDO');
});

test('conciliarExtratoOfx casa lote agrupado de folha de pagamento (soma dos itens)', () => {
  const parsed = parseOfxExtrato(SAMPLE_BB_OFX, MOCK_BANKS);
  const res = conciliarExtratoOfx({
    parsedOfx: parsed,
    pagosNoBanco: [
      { id: 'f1', fornecedor: 'FUNC 1', tipo: 'DESPESA', valor: 10000.00, juros: 0, pagamento: '2026-12-16', lote_pagamento_id: 'lote-1', lote_pagamento_descricao: '13o. Integral CEI' },
      { id: 'f2', fornecedor: 'FUNC 2', tipo: 'DESPESA', valor: 5259.68, juros: 0, pagamento: '2026-12-16', lote_pagamento_id: 'lote-1', lote_pagamento_descricao: '13o. Integral CEI' },
    ],
  });
  const folhaItem = res.itens.find((i) => i.fitid === '202612161');
  assert.equal(folhaItem.situacao, 'JA_PAGO');
  assert.equal(folhaItem.loteId, 'lote-1');
  assert.equal(res.contadores.TRANSFERENCIA, 1);
  assert.equal(extractCpfCnpjFromBankText('01/12 14:39 01504907124 Janisley Crist'), '01504907124');
});

test('isExtratoPdfText diferencia extrato bancário (BB/Sicredi) de boleto', () => {
  assert.equal(
    isExtratoPdfText('Extrato de Conta Corrente Cliente: CENTRO E ITAQUIRAI LTDA Agência: 954-7 Conta: 42617-2 Saldo Anterior 0,00 (+)'),
    true
  );
  assert.equal(
    isExtratoPdfText('Associado: COLEGIO NAVIRAI LTDA Cooperativa: 0903 Conta: 34429-2 Extrato SALDO ANTERIOR 389.516,81'),
    true
  );
  assert.equal(
    isExtratoPdfText('Ficha de compensação Local de Pagamento PAGAVEL PREFERENCIALMENTE NAS AGENCIAS BRADESCO Beneficiário EDITORA Nosso Número 78008278809'),
    false
  );
});

test('conciliarExtratoOfx encontra título pendente por valor exato mesmo quando texto do banco é genérico (Folha de Pagamento)', () => {
  const ofxFolha = `OFXHEADER:100\n<OFX><BANKACCTFROM><BANKID>1<ACCTID>42617-2</BANKACCTFROM><BANKTRANLIST>
  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261222<TRNAMT>-7963.39<FITID>FIT-FOLHA-1<NAME>Folha de Pagamento<MEMO>Folha de Pagamento</STMTTRN>
  </BANKTRANLIST></OFX>`;
  const parsed = parseOfxExtrato(ofxFolha, MOCK_BANKS);
  const res = conciliarExtratoOfx({
    parsedOfx: parsed,
    pagosNoBanco: [],
    pendentesAbertos: [
      { id: 'p-luciane', fornecedor: 'Luciane Telemberg Sell', descricao: 'Acerto Demissional', empresa: 'CEI', tipo: 'DESPESA', valor: 7963.39, vencimento: '2026-12-22', conta_contabil_id: 25 },
    ],
  });
  assert.equal(res.contadores.PROPOR_BAIXA, 1);
  assert.equal(res.itens[0].propostaBaixa.id, 'p-luciane');
});

test('conciliarExtratoOfx casa 4 férias pendentes separadas com 1 linha única de Folha de Pagamento (baixa em lote)', () => {
  const ofxFerias = `OFXHEADER:100\n<OFX><BANKACCTFROM><BANKID>1<ACCTID>42617-2</BANKACCTFROM><BANKTRANLIST>
  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261218<TRNAMT>-1322.34<FITID>FIT-FERIAS-1<NAME>Folha de Pagamento<MEMO>Folha de Pagamento</STMTTRN>
  </BANKTRANLIST></OFX>`;
  const parsed = parseOfxExtrato(ofxFerias, MOCK_BANKS);
  const res = conciliarExtratoOfx({
    parsedOfx: parsed,
    pagosNoBanco: [],
    pendentesAbertos: [
      { id: 'f-1', fornecedor: 'VALDENIRA CARMINATTI DA SILVA', descricao: 'Férias 1', empresa: 'POLO DE ITAQUIRAI', tipo: 'DESPESA', valor: 394.47, vencimento: '2026-12-18', conta_contabil_id: 40 },
      { id: 'f-2', fornecedor: 'Vitoria Stephanie de Campos Da', descricao: 'Férias 1', empresa: 'POLO DE ITAQUIRAI', tipo: 'DESPESA', valor: 270.17, vencimento: '2026-12-18', conta_contabil_id: 40 },
      { id: 'f-3', fornecedor: 'VALDENIRA CARMINATTI DA SILVA', descricao: 'Férias 2', empresa: 'POLO DE ITAQUIRAI', tipo: 'DESPESA', valor: 387.53, vencimento: '2026-12-31', conta_contabil_id: 40 },
      { id: 'f-4', fornecedor: 'Vitoria Stephanie de Campos Da', descricao: 'Férias 2', empresa: 'POLO DE ITAQUIRAI', tipo: 'DESPESA', valor: 270.17, vencimento: '2026-12-31', conta_contabil_id: 40 },
    ],
  });
  assert.equal(res.contadores.PROPOR_BAIXA, 1);
  assert.deepEqual(res.itens[0].propostaBaixaLote.ids.sort(), ['f-1', 'f-2', 'f-3', 'f-4']);
});

test('conciliarExtratoOfx reconhece 4 lançamentos já pagos individualmente no mesmo dia sem propor duplicidade', () => {
  const ofxFerias = `OFXHEADER:100\n<OFX><BANKACCTFROM><BANKID>1<ACCTID>42617-2</BANKACCTFROM><BANKTRANLIST>
  <STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261218<TRNAMT>-1322.34<FITID>FIT-FERIAS-2<NAME>Folha de Pagamento<MEMO>Folha de Pagamento</STMTTRN>
  </BANKTRANLIST></OFX>`;
  const parsed = parseOfxExtrato(ofxFerias, MOCK_BANKS);
  const res = conciliarExtratoOfx({
    parsedOfx: parsed,
    pagosNoBanco: [
      { id: 'p-1', fornecedor: 'VALDENIRA', tipo: 'DESPESA', valor: 394.47, juros: 0, pagamento: '2026-12-18' },
      { id: 'p-2', fornecedor: 'Vitoria', tipo: 'DESPESA', valor: 270.17, juros: 0, pagamento: '2026-12-18' },
      { id: 'p-3', fornecedor: 'VALDENIRA', tipo: 'DESPESA', valor: 387.53, juros: 0, pagamento: '2026-12-18' },
      { id: 'p-4', fornecedor: 'Vitoria', tipo: 'DESPESA', valor: 270.17, juros: 0, pagamento: '2026-12-18' },
    ],
    pendentesAbertos: [],
  });
  assert.equal(res.contadores.JA_PAGO, 1);
  assert.equal(res.contadores.PROPOR_NOVO, 0);
  assert.deepEqual(res.itens[0].transactionIds.sort(), ['p-1', 'p-2', 'p-3', 'p-4']);
});

test('parseBbPdfText extrai movimentos, filtra BB Rende Fácil e fecha saldo sem erro de referência', () => {
  const txt = [
    'Extrato de Conta Corrente',
    'Cliente: CENTRO E ITAQUIRAI LTDA',
    'Agência: 954-7 Conta: 42617-2',
    '30/11/2026 Saldo Anterior 0,00 (+)',
    '28/12/2026 954 280320029684271 Pix - Recebido EDITORA E D 316,00 (+)',
    '28/12/2026 13128 95410920001889 BB GIRO FGO PRONAMPE 2.389,98 (-)',
    '28/12/2026 9903 BB Rende Fácil 73,98 (+)',
    '28/12/2026 S A L D O 2.000,00 (-)',
  ].join('\n');
  const parsed = parseBbPdfText(txt, MOCK_BANKS);
  assert.equal(parsed.contaSistema.nome, 'BB Cei');
  assert.equal(parsed.movimentos.length, 2);
  assert.equal(parsed.ignoradosRendeFacil.length, 1);
  assert.equal(parsed.saldoFinalOfx, -2000);
  assert.equal(parsed.saldoFechou, true);
  assert.equal(parsed.diferencaSaldo, 0);
});

test('detectGroupTransferTarget reconhece razões sociais completas das empresas do Grupo CN', () => {
  const t1 = detectGroupTransferTarget(
    { direcao: 'CREDITO', textoBanco: 'Pix Recebido INSTITUTO CAMACHO DE EDUCACAO LTDA', cpfCnpj: null },
    'BB Cei'
  );
  assert.equal(t1?.contaOrigem, 'BB UNOPAR');
  assert.equal(t1?.contaDestino, 'BB Cei');

  const t2 = detectGroupTransferTarget(
    { direcao: 'DEBITO', textoBanco: 'Transferencia enviada FACULDADE CONESUL DO ESTADO DO MATO GROSSO DO SUL', cpfCnpj: null },
    'BB Cei'
  );
  assert.equal(t2?.contaOrigem, 'BB Cei');
  assert.equal(t2?.contaDestino, 'BB FACEMS');
});
