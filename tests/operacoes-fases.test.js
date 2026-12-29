import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  matchClassificationRule,
  isMultiPurposeSupplier,
  classifyBudgetStatus,
  normalizeBankKey,
} from '../api/_handlers/operacoes.js';
import {
  evaluateConsumptionVariance,
  extractUtilityInvoiceInfo,
} from '../api/_handlers/gestaoAvancada.js';
import { parseOfxExtrato } from '../api/_lib/extratoOfx.js';
import { conciliarExtratoOfx } from '../api/_lib/extratoConciliacao.js';

const MOCK_BANKS = [
  { id: 'b-cei', nome: 'BB Cei', agencia: '954-7', conta: '42617-2' },
  { id: 'b-facems', nome: 'BB FACEMS', agencia: '954-7', conta: '40151-x' },
  { id: 'b-unopar', nome: 'BB UNOPAR', agencia: '954-7', conta: '45893-6' },
  { id: 'b-sicredi', nome: 'Sicredi CN', agencia: '0903', conta: '34429-2' },
];

test('matchClassificationRule prioriza regra específica de banco e direção sobre regra genérica', () => {
  const regras = [
    { id: 'r1', banco_norm: null, fornecedor_norm: 'ENERGISA MS', direcao: 'AMBOS', empresa: 'CN', conta_contabil_id: 2, ativa: true },
    { id: 'r2', banco_norm: 'BBCEI', fornecedor_norm: 'ENERGISA MS', direcao: 'DEBITO', empresa: 'CEI', conta_contabil_id: 2, ativa: true },
  ];
  const hitCei = matchClassificationRule(regras, 'BB Cei', 'Energisa MS', 'DEBITO');
  assert.equal(hitCei?.id, 'r2');
  assert.equal(hitCei?.empresa, 'CEI');

  const hitSicredi = matchClassificationRule(regras, 'Sicredi CN', 'Energisa MS', 'DEBITO');
  assert.equal(hitSicredi?.id, 'r1');
  assert.equal(hitSicredi?.empresa, 'CN');
});

test('isMultiPurposeSupplier bloqueia classificação automática cega em PIX Marketplace / Mercado Pago', () => {
  assert.equal(isMultiPurposeSupplier('PIX Marketplace'), true);
  assert.equal(isMultiPurposeSupplier('Mercado Pago Instituicao'), true);
  assert.equal(isMultiPurposeSupplier('ENERGISA MS'), false);
});

test('classifyBudgetStatus classifica OK, ATENCAO e ESTOURADO', () => {
  assert.equal(classifyBudgetStatus(50, 85), 'OK');
  assert.equal(classifyBudgetStatus(85, 85), 'ATENCAO');
  assert.equal(classifyBudgetStatus(100, 85), 'ESTOURADO');
  assert.equal(classifyBudgetStatus(125.4, 85), 'ESTOURADO');
  assert.equal(normalizeBankKey('BB Cei'), 'BBCEI');
});

test('Golden Test: Motor Único de Regras classifica automaticamente e respeita somente_sugerir em PIX Marketplace', () => {
  const ofx = `OFXHEADER:100
<OFX><BANKACCTFROM><BANKID>1<ACCTID>42617-2</BANKACCTFROM><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261218<TRNAMT>-148.56<FITID>G1<NAME>Pix - Enviado<MEMO>18/12 08:12 ENERGISA MS</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261218<TRNAMT>-89.90<FITID>G2<NAME>Pix - Enviado<MEMO>18/12 09:00 PIX Marketplace</STMTTRN>
</BANKTRANLIST></OFX>`;

  const parsed = parseOfxExtrato(ofx, MOCK_BANKS);
  const res = conciliarExtratoOfx({
    parsedOfx: parsed,
    pagosNoBanco: [],
    pendentesAbertos: [],
    fornecedores: [
      { id: 's1', nome: 'ENERGISA MS' },
      { id: 's2', nome: 'PIX Marketplace' },
    ],
    regrasClassificacao: [
      { id: 'r1', banco_norm: 'BBCEI', fornecedor_norm: 'ENERGISA MS', direcao: 'DEBITO', empresa: 'CEI', conta_contabil_id: 2, somente_sugerir: false, ativa: true },
      { id: 'r2', banco_norm: null, fornecedor_norm: 'PIX MARKETPLACE', direcao: 'DEBITO', empresa: 'ELAINE', conta_contabil_id: 99, somente_sugerir: true, ativa: true },
    ],
  });

  const energisa = res.itens.find((i) => i.fitid === 'G1');
  const mkt = res.itens.find((i) => i.fitid === 'G2');
  assert.equal(energisa.situacao, 'PROPOR_NOVO');
  assert.equal(energisa.propostaNovo.empresa, 'CEI');
  assert.equal(energisa.propostaNovo.origemClassificacao, 'REGRA_CLASSIFICACAO');

  // PIX Marketplace com somente_sugerir=true NUNCA grava sozinho: vira DUVIDA com sugestão!
  assert.equal(mkt.situacao, 'DUVIDA');
  assert.equal(mkt.motivoDuvida, 'REGRA_SOMENTE_SUGERIR');
  assert.equal(mkt.sugestaoRegra.empresa, 'ELAINE');
  assert.equal(energisa.ordemExtrato, 1);
  assert.equal(mkt.ordemExtrato, 2);
});

test('evaluateConsumptionVariance detecta aumento acima do limite na conta de energia', () => {
  const alerta = evaluateConsumptionVariance(852.86, [600, 620, 610], 25);
  assert.equal(alerta.media_anterior, 610);
  assert.equal(alerta.alerta_aumento, true);
  assert.ok(alerta.variacao_pct > 35);

  const normal = evaluateConsumptionVariance(630, [600, 620, 610], 25);
  assert.equal(normal.alerta_aumento, false);
});

test('extractUtilityInvoiceInfo extrai Número da UC e Nota Fiscal da conta da Energisa', () => {
  const info = extractUtilityInvoiceInfo('Número da UC 1.438.500.051-85\nNOTA FISCAL Nº: 020.960.030 - Série: 002');
  assert.equal(info.codigo_uc, '1.438.500.051-85');
  assert.equal(info.codigo_uc_digits, '143850005185');
  assert.equal(info.nota_fiscal, '020.960.030');
});
