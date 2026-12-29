import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBaixaInput,
  parseEditarInput,
  parseTransferenciaInput,
  parseCriarReceitaInput,
  parseExcluirLancamentoInput,
  parseCriarFornecedorInput,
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
    nova_conta_contabil: '3.2', confirmacao: true, codigo_confirmacao: 'abc'
  });
  assert.equal(r.ok, true);
  assert.equal(r.data.id, 'abc-123');
  assert.equal(r.data.novaEmpresa, 'CN');
  assert.equal(r.data.novoValor, 150);
  assert.equal(r.data.novoVencimento, '2027-02-15');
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
