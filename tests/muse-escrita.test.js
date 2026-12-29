import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBaixaInput,
  parseEditarInput,
  parseTransferenciaInput,
  parseCriarReceitaInput,
  parseExcluirLancamentoInput,
  parseCriarFornecedorInput,
  parseBaixaLoteInput,
  computePayloadHash,
  parseEstornarBaixaInput,
  parseAuditarSaldoInput,
  parseFecharBancoInput,
  parseReabrirBancoInput,
} from '../api/_handlers/muse.js';

test('parseBaixaInput valida entrada de baixa', () => {
  // Válido com id
  const r1 = parseBaixaInput({ id: 'abc-123', banco: 'BB', data_pagamento: '2027-01-15', confirmacao: true, codigo_confirmacao: 'xyz' });
  assert.equal(r1.ok, true);
  assert.equal(r1.data.id, 'abc-123');
  assert.equal(r1.data.banco, 'BB');
  assert.equal(r1.data.dataPagamento, '2027-01-15');
  assert.equal(r1.data.confirmacao, true);
  assert.equal(r1.data.codigoConfirmacao, 'xyz');

  // Válido com fornecedor+valor+vencimento
  const r2 = parseBaixaInput({ fornecedor: 'Hapvida', valor: 100.5, vencimento: '2027-01-15', banco: 'CAIXA', data_pagamento: '2027-01-16' });
  assert.equal(r2.ok, true);
  assert.equal(r2.data.fornecedor, 'Hapvida');
  assert.equal(r2.data.valor, 100.5);
  assert.equal(r2.data.vencimento, '2027-01-15');
  assert.equal(r2.data.confirmacao, false);

  // Inválido: sem banco
  assert.equal(parseBaixaInput({ fornecedor: 'X', valor: 10, vencimento: '2027-01-15' }).ok, false);
  // Inválido: sem identificação do lançamento
  assert.equal(parseBaixaInput({ banco: 'BB', data_pagamento: '2027-01-15' }).ok, false);
  // Inválido: data errada
  assert.equal(parseBaixaInput({ id: 'x', banco: 'BB', data_pagamento: '15/01/2027' }).ok, false);
});

test('parseEditarInput valida entrada de edição', () => {
  const r = parseEditarInput({
    id: 'abc-123', fornecedor: 'Hapvida', valor_atual: 100.5, vencimento: '2027-01-15',
    nova_empresa: 'CN', novo_valor: 150, novo_vencimento: '2027-02-15', nova_descricao: 'Novo desc',
    nova_conta_contabil: '3.2', numero_boleto: '020.960.030', confirmacao: true, codigo_confirmacao: 'abc'
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.id, 'abc-123');
  assert.equal(r.data.novaEmpresa, 'CN');
  assert.equal(r.data.novoValor, 150);
  assert.equal(r.data.novoVencimento, '2027-02-15');
  assert.equal(r.data.novoNumeroBoleto, '020.960.030');
  assert.equal(r.data.confirmacao, true);

  // Inválido: sem identificação
  assert.equal(parseEditarInput({}).ok, false);
  // Inválido: novo_valor negativo
  assert.equal(parseEditarInput({ id: 'x', novo_valor: -10 }).ok, false);
  // Inválido: novo_vencimento errado
  assert.equal(parseEditarInput({ id: 'x', novo_vencimento: '15/02/2027' }).ok, false);
});

test('parseTransferenciaInput valida entrada de transferência', () => {
  const r = parseTransferenciaInput({
    banco_origem: 'BB', banco_destino: 'CAIXA', empresa_origem: 'CN', empresa_destino: 'FACEMS', valor: 500.75, data_transferencia: '2027-01-20', descricao: 'T entre bancos',
    confirmacao: true, codigo_confirmacao: 'abc'
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.bancoOrigem, 'BB');
  assert.equal(r.data.bancoDestino, 'CAIXA');
  assert.equal(r.data.empresaOrigem, 'CN');
  assert.equal(r.data.empresaDestino, 'FACEMS');
  assert.equal(r.data.valor, 500.75);
  assert.equal(r.data.confirmacao, true);

  // Inválido: bancos iguais
  assert.equal(parseTransferenciaInput({ banco_origem: 'BB', banco_destino: 'BB', valor: 10, data_transferencia: '2027-01-20' }).ok, false);
  // Inválido: valor negativo
  assert.equal(parseTransferenciaInput({ banco_origem: 'BB', banco_destino: 'CAIXA', valor: -5, data_transferencia: '2027-01-20' }).ok, false);
  // Inválido: data errada
  assert.equal(parseTransferenciaInput({ banco_origem: 'BB', banco_destino: 'CAIXA', valor: 10, data_transferencia: '20/01/2027' }).ok, false);
  // Inválido: empresa_origem ausente
  assert.equal(parseTransferenciaInput({ banco_origem: 'BB', banco_destino: 'CAIXA', valor: 10, data_transferencia: '2027-01-20' }).ok, false);
  // Inválido: empresas iguais
  assert.equal(parseTransferenciaInput({ banco_origem: 'BB', banco_destino: 'CAIXA', empresa_origem: 'CN', empresa_destino: 'CN', valor: 10, data_transferencia: '2027-01-20' }).ok, false);
});

test('parseCriarReceitaInput valida entrada de criação de receita', () => {
  const r = parseCriarReceitaInput({
    fornecedor: 'Cliente X', descricao: 'Mensalidade', empresa: 'CN', valor: 200,
    vencimento: '2027-02-10', conta_contabil: '4.1', numero_boleto: '12345', data_pagamento: '2027-02-10',
    status: 'PAGO', confirmacao: true, codigo_confirmacao: 'abc'
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.fornecedor, 'Cliente X');
  assert.equal(r.data.empresa, 'CN');
  assert.equal(r.data.valor, 200);
  assert.equal(r.data.vencimento, '2027-02-10');
  assert.equal(r.data.contaContabil, '4.1');
  assert.equal(r.data.status, 'PAGO');
  assert.equal(r.data.confirmacao, true);

  // Inválido: sem fornecedor
  assert.equal(parseCriarReceitaInput({}).ok, false);
  // Inválido: valor negativo
  assert.equal(parseCriarReceitaInput({ fornecedor: 'X', descricao: 'D', empresa: 'CN', valor: -10, vencimento: '2027-01-15' }).ok, false);
  // Inválido: vencimento errado
    assert.equal(parseCriarReceitaInput({ fornecedor: 'X', descricao: 'D', empresa: 'CN', valor: 10, vencimento: '15/01/2027' }).ok, false);
  });

  test('parseExcluirLancamentoInput valida entrada de exclusão', () => {
    const r = parseExcluirLancamentoInput({ id: 'abc-123', confirmacao: true, codigo_confirmacao: 'xyz' });
    assert.equal(r.ok, true);
    assert.equal(r.data.id, 'abc-123');
    assert.equal(r.data.confirmacao, true);

    // Inválido: sem id
    assert.equal(parseExcluirLancamentoInput({}).ok, false);
    // Inválido: id vazio
    assert.equal(parseExcluirLancamentoInput({ id: '' }).ok, false);
  });

  test('parseCriarFornecedorInput valida entrada de cadastro de fornecedor', () => {
    const r1 = parseCriarFornecedorInput({
      nome: 'TOPO BURGER LTDA',
      cnpj: '12.345.678/0001-99',
      email: 'contato@topoburger.com.br',
      telefone: '(67) 99999-0000',
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.data.nome, 'TOPO BURGER LTDA');
    assert.equal(r1.data.cnpj, '12.345.678/0001-99');
    assert.equal(r1.data.email, 'contato@topoburger.com.br');
    assert.equal(r1.data.telefone, '(67) 99999-0000');
    assert.equal(r1.data.confirmacao, false);
    assert.equal(r1.data.codigoConfirmacao, null);

    // Válido com CPF (11 dígitos) e etapa 2 (confirmação + código)
    const r2 = parseCriarFornecedorInput({
      nome: 'RODRIGO FELIPE',
      cnpj: '017.517.921-29',
      confirmacao: true,
      codigo_confirmacao: 'abc-123',
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.data.confirmacao, true);
    assert.equal(r2.data.codigoConfirmacao, 'abc-123');

    // Inválido: nome ausente ou curto demais
    assert.equal(parseCriarFornecedorInput({}).ok, false);
    assert.equal(parseCriarFornecedorInput({ nome: 'A' }).ok, false);
    // Inválido: CNPJ/CPF com quantidade de dígitos incorreta
    assert.equal(parseCriarFornecedorInput({ nome: 'Teste Ltda', cnpj: '12345' }).ok, false);
    // Inválido: confirmacao=true sem codigo_confirmacao
    assert.equal(parseCriarFornecedorInput({ nome: 'Teste Ltda', confirmacao: true }).ok, false);
  });

  test('parseBaixaLoteInput valida entrada de baixa em lote', () => {
    const id1 = '11111111-1111-4111-8111-111111111111';
    const id2 = '22222222-2222-4222-8222-222222222222';

    const r1 = parseBaixaLoteInput({
      ids: [id1, id2, id1],
      banco: 'BB Cei',
      data_pagamento: '2026-12-18',
      descricao_lote: '1/3 FERIAS POLO ITAQUIRAI',
      valor_esperado_lote: 1322.34,
    });
    assert.equal(r1.ok, true);
    assert.deepEqual(r1.data.ids, [id1, id2]);
    assert.equal(r1.data.banco, 'BB Cei');
    assert.equal(r1.data.dataPagamento, '2026-12-18');
    assert.equal(r1.data.descricaoLote, '1/3 FERIAS POLO ITAQUIRAI');
    assert.equal(r1.data.valorEsperadoLote, 1322.34);
    assert.equal(r1.data.agruparNoExtrato, true);
    assert.equal(r1.data.incluirJaPagos, false);
    assert.equal(r1.data.confirmacao, false);

    // Etapa 2 com confirmação e incluir_ja_pagos
    const r2 = parseBaixaLoteInput({
      ids: [id1, id2],
      banco: 'BB Cei',
      data_pagamento: '2026-12-18',
      incluir_ja_pagos: true,
      confirmacao: true,
      codigo_confirmacao: 'abc123',
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.data.incluirJaPagos, true);
    assert.equal(r2.data.confirmacao, true);
    assert.equal(r2.data.codigoConfirmacao, 'abc123');

    // Inválido: menos de 2 UUIDs válidos
    assert.equal(parseBaixaLoteInput({ ids: [id1], banco: 'BB Cei', data_pagamento: '2026-12-18' }).ok, false);
    assert.equal(parseBaixaLoteInput({ ids: ['nao-uuid', 'outro'], banco: 'BB Cei', data_pagamento: '2026-12-18' }).ok, false);
    // Inválido: sem banco ou data inválida
    assert.equal(parseBaixaLoteInput({ ids: [id1, id2], data_pagamento: '2026-12-18' }).ok, false);
    assert.equal(parseBaixaLoteInput({ ids: [id1, id2], banco: 'BB Cei', data_pagamento: '18/12/2026' }).ok, false);
    // Inválido: valor_esperado_lote negativo
    assert.equal(parseBaixaLoteInput({ ids: [id1, id2], banco: 'BB Cei', data_pagamento: '2026-12-18', valor_esperado_lote: -10 }).ok, false);
    // Inválido: confirmacao=true sem codigo_confirmacao
    assert.equal(parseBaixaLoteInput({ ids: [id1, id2], banco: 'BB Cei', data_pagamento: '2026-12-18', confirmacao: true }).ok, false);
  });

  test('computePayloadHash é determinístico independentemente da ordem das chaves', () => {
    const h1 = computePayloadHash({ b: 2, a: 1, nested: { y: 'z', x: 'w' } });
    const h2 = computePayloadHash({ nested: { x: 'w', y: 'z' }, a: 1, b: 2 });
    const h3 = computePayloadHash({ a: 1, b: 3, nested: { x: 'w', y: 'z' } });
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
  });

  test('parseEstornarBaixaInput valida estorno com motivo obrigatório', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const r = parseEstornarBaixaInput({ id, motivo: 'Baixado no banco errado' });
    assert.equal(r.ok, true);
    assert.equal(r.data.id, id);
    assert.equal(r.data.motivo, 'Baixado no banco errado');
    assert.equal(parseEstornarBaixaInput({ id: 'invalido', motivo: 'Teste' }).ok, false);
    assert.equal(parseEstornarBaixaInput({ id, motivo: 'ok' }).ok, false);
    assert.equal(parseEstornarBaixaInput({ id, motivo: 'Teste', confirmacao: true }).ok, false);
  });

  test('parseAuditarSaldoInput, parseFecharBancoInput e parseReabrirBancoInput validam entradas', () => {
    const a = parseAuditarSaldoInput({ banco: 'BB Cei', saldo_banco: -2000, data_corte: '2026-12-28' });
    assert.equal(a.ok, true);
    assert.equal(a.data.saldoBanco, -2000);
    assert.equal(parseAuditarSaldoInput({}).ok, false);
    assert.equal(parseAuditarSaldoInput({ banco: 'BB Cei', data_corte: '28/12/2026' }).ok, false);

    const f = parseFecharBancoInput({ banco: 'BB Cei', data_corte: '2026-12-28', saldo_banco: -2000 });
    assert.equal(f.ok, true);
    assert.equal(f.data.saldoBanco, -2000);
    assert.equal(parseFecharBancoInput({ banco: 'BB Cei', data_corte: '2026-12-28' }).ok, false);
    assert.equal(parseFecharBancoInput({ banco: 'BB Cei', data_corte: '2026-12-28', saldo_banco: -2000, confirmacao: true }).ok, false);

    const re = parseReabrirBancoInput({ banco: 'BB Cei', motivo: 'Lançar tarifa esquecida' });
    assert.equal(re.ok, true);
    assert.equal(parseReabrirBancoInput({ banco: 'BB Cei', motivo: 'oi' }).ok, false);
    assert.equal(parseReabrirBancoInput({ banco: 'BB Cei', motivo: 'Motivo valido', confirmacao: true }).ok, false);
  });
