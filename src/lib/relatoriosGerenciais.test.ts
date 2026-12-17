import { describe, it, expect } from 'vitest';
import { calcularDreGerencial, calcularAgingVencimentos } from './relatoriosGerenciais';
import type { Transaction, ContaContabil, CentroCusto } from '../types';

const contas: ContaContabil[] = [
  { id: 1, codigo: '4.01', nome: 'Mensalidades', tipo: 'RECEITA', ativo: true },
  { id: 2, codigo: '3.01', nome: 'Folha de Pagamento', tipo: 'DESPESA', ativo: true },
  { id: 3, codigo: '3.02', nome: 'Energia Elétrica', tipo: 'DESPESA', ativo: true },
];

const centros: CentroCusto[] = [
  { id: 10, codigo: 'CC01', nome: 'Administrativo', ativo: true },
  { id: 20, codigo: 'CC02', nome: 'Pedagógico', ativo: true },
];

const sampleTxs: Transaction[] = [
  {
    id: '1',
    uid: 'u1',
    fornecedor: 'Alunos',
    descricao: 'Mensalidades Março',
    empresa: 'CN',
    vencimento: '2026-03-10',
    pagamento: '2026-03-10',
    valor: 10000,
    status: 'PAGO',
    tipo: 'RECEITA',
    conta_contabil_id: 1,
    centro_custo_id: 20,
  },
  {
    id: '2',
    uid: 'u1',
    fornecedor: 'Equipe',
    descricao: 'Salários',
    empresa: 'CN',
    vencimento: '2026-03-05',
    pagamento: '2026-03-05',
    valor: 4000,
    juros: 0,
    status: 'PAGO',
    tipo: 'DESPESA',
    conta_contabil_id: 2,
    centro_custo_id: 20,
  },
  {
    id: '3',
    uid: 'u1',
    fornecedor: 'Energisa',
    descricao: 'Conta de Luz',
    empresa: 'CN',
    vencimento: '2026-03-20',
    valor: 1000,
    status: 'PENDENTE',
    tipo: 'DESPESA',
    conta_contabil_id: 3,
    centro_custo_id: 10,
  },
  {
    id: '4',
    uid: 'u1',
    fornecedor: 'Transferência Interna',
    descricao: 'Transf entre bancos',
    empresa: 'CN',
    vencimento: '2026-03-12',
    pagamento: '2026-03-12',
    valor: 2500,
    status: 'PAGO',
    tipo: 'TRANSFERENCIA',
  },
];

describe('calcularDreGerencial', () => {
  it('calcula DRE em regime de competência ignorando transferências', () => {
    const dre = calcularDreGerencial(sampleTxs, contas, centros, 'competencia');
    expect(dre.totalReceitas).toBe(10000);
    expect(dre.totalDespesas).toBe(5000);
    expect(dre.resultadoLiquido).toBe(5000);
    expect(dre.margemLiquidaPct).toBe(50);
    expect(dre.receitasPorConta).toHaveLength(1);
    expect(dre.despesasPorConta).toHaveLength(2);
    expect(dre.porCentroCusto).toHaveLength(2);
  });

  it('calcula DRE em regime de caixa considerando apenas títulos pagos', () => {
    const dre = calcularDreGerencial(sampleTxs, contas, centros, 'caixa');
    expect(dre.totalReceitas).toBe(10000);
    expect(dre.totalDespesas).toBe(4000);
    expect(dre.resultadoLiquido).toBe(6000);
    expect(dre.margemLiquidaPct).toBe(60);
    expect(dre.totalRegistros).toBe(2);
  });
});

describe('calcularAgingVencimentos', () => {
  it('distribui títulos em aberto nas faixas corretas de atraso e vencimento', () => {
    const txs: Transaction[] = [
      { id: 'a', uid: 'u', fornecedor: 'F1', descricao: 'D1', empresa: 'CN', vencimento: '2025-11-01', valor: 500, status: 'VENCIDO', tipo: 'DESPESA' }, // >90d
      { id: 'b', uid: 'u', fornecedor: 'F2', descricao: 'D2', empresa: 'CN', vencimento: '2026-01-15', valor: 300, status: 'PENDENTE', tipo: 'DESPESA' }, // 61-90d (ref 2026-03-20 -> -64d)
      { id: 'c', uid: 'u', fornecedor: 'F3', descricao: 'D3', empresa: 'CN', vencimento: '2026-03-10', valor: 200, status: 'PENDENTE', tipo: 'DESPESA' }, // 1-30d (-10d)
      { id: 'd', uid: 'u', fornecedor: 'F4', descricao: 'D4', empresa: 'CN', vencimento: '2026-03-25', valor: 400, status: 'PENDENTE', tipo: 'DESPESA' }, // 0-7d (+5d)
      { id: 'e', uid: 'u', fornecedor: 'F5', descricao: 'D5', empresa: 'CN', vencimento: '2026-05-01', valor: 600, status: 'PENDENTE', tipo: 'DESPESA' }, // +30d (+42d)
      { id: 'f', uid: 'u', fornecedor: 'F6', descricao: 'Pago', empresa: 'CN', vencimento: '2026-03-01', pagamento: '2026-03-01', valor: 999, status: 'PAGO', tipo: 'DESPESA' }, // ignorado
    ];

    const aging = calcularAgingVencimentos(txs, '2026-03-20');
    expect(aging.totalAberto).toBe(2000);
    expect(aging.totalVencido).toBe(1000);
    expect(aging.totalAVencer).toBe(1000);
    expect(aging.percentualVencido).toBe(50);
    expect(aging.quantidadeTotal).toBe(5);

    const byId = Object.fromEntries(aging.buckets.map((b) => [b.id, b]));
    expect(byId.vencido_90_mais.total).toBe(500);
    expect(byId.vencido_61_90.total).toBe(300);
    expect(byId.vencido_1_30.total).toBe(200);
    expect(byId.vence_0_7.total).toBe(400);
    expect(byId.vence_31_mais.total).toBe(600);
  });
});
