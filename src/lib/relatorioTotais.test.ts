import { describe, it, expect } from 'vitest';
import type { Transaction } from '../types';
import { dateSortKey } from './utils';
import { calcularTotaisRelatorio } from './relatorioTotais';

// Data de referência fixa (mesma convenção de timestamp do RelatoriosTab)
const HOJE = dateSortKey('2026-12-05');

const tx = (over: Partial<Transaction>): Transaction =>
  ({
    id: 't1',
    uid: 'u1',
    fornecedor: 'Fornecedor X',
    descricao: '',
    empresa: 'EMPRESA',
    vencimento: '2026-12-10',
    valor: 100,
    status: 'PENDENTE',
    ...over,
  }) as Transaction;

describe('calcularTotaisRelatorio — item 2 (transferências fora dos totais)', () => {
  it('transferência de R$ 10.000 (pernas ±) não altera receitas, despesas nem o total', () => {
    const receita = tx({ id: 'r1', tipo: 'RECEITA', valor: 5000, status: 'PAGO', pagamento: '2026-12-01' });
    const despesa = tx({ id: 'd1', tipo: 'DESPESA', valor: 2000, status: 'PAGO', pagamento: '2026-12-02' });
    // Pernas de uma transferência interna de R$ 10.000 (saída e entrada)
    const saida = tx({ id: 'tf1', tipo: 'TRANSFERENCIA', valor: -10000, status: 'PAGO', pagamento: '2026-12-03' });
    const entrada = tx({ id: 'tf2', tipo: 'TRANSFERENCIA', valor: 10000, status: 'PAGO', pagamento: '2026-12-03' });

    const t = calcularTotaisRelatorio([receita, despesa, saida, entrada], HOJE);

    // Sem o fix a perna de saída (-10.000) caía no else e virava +10.000 no
    // total, e a perna de entrada somava +10.000 como receita → total 23.000.
    expect(t.totalReceitas).toBe(5000);
    expect(t.totalDespesas).toBe(2000);
    expect(t.total).toBe(3000);
    expect(t.realizadoTotal).toBe(3000);
    expect(t.realizadoReceitas).toBe(5000);
    expect(t.realizadoDespesas).toBe(2000);
    expect(t.jurosTotal).toBe(0);
    expect(t.naoPagoCount).toBe(0);
    // As transferências continuam como linhas do relatório
    expect(t.count).toBe(4);
  });

  it('sem transferências, os totais continuam iguais (regressão)', () => {
    const receita = tx({ id: 'r1', tipo: 'RECEITA', valor: 5000, status: 'PAGO', pagamento: '2026-12-01' });
    const despesaPaga = tx({ id: 'd1', tipo: 'DESPESA', valor: 2000, status: 'PAGO', pagamento: '2026-12-02' });
    const despesaAberta = tx({ id: 'd2', tipo: 'DESPESA', valor: 800, vencimento: '2026-12-20' });

    const t = calcularTotaisRelatorio([receita, despesaPaga, despesaAberta], HOJE);

    expect(t.totalReceitas).toBe(5000);
    expect(t.totalDespesas).toBe(2800);
    expect(t.total).toBe(2200);
    expect(t.realizadoTotal).toBe(3000);
    expect(t.realizadoReceitas).toBe(5000);
    expect(t.realizadoDespesas).toBe(2000);
    expect(t.naoPagoCount).toBe(1);
    expect(t.naoPagoDespesas).toBe(800);
    expect(t.naoPagoDespesasCount).toBe(1);
    expect(t.naoPagoSaldo).toBe(-800);
    expect(t.jurosTotal).toBe(0);
    expect(t.count).toBe(3);
  });

  it('juros entram no valor total e no acumulado de juros', () => {
    const d = tx({ tipo: 'DESPESA', valor: 1000, juros: 50, status: 'PAGO', pagamento: '2026-12-01' });
    const t = calcularTotaisRelatorio([d], HOJE);
    expect(t.totalDespesas).toBe(1050);
    expect(t.total).toBe(-1050);
    expect(t.realizadoDespesas).toBe(1050);
    expect(t.jurosTotal).toBe(50);
  });

  it('transferência pendente não conta como título em aberto', () => {
    const tf = tx({ id: 'tf1', tipo: 'TRANSFERENCIA', valor: 500, vencimento: '2026-12-20' });
    const t = calcularTotaisRelatorio([tf], HOJE);
    expect(t.naoPagoCount).toBe(0);
    expect(t.naoPagoReceitas).toBe(0);
    expect(t.naoPagoDespesas).toBe(0);
    expect(t.count).toBe(1);
  });

  it('despesa vencida sem pagamento conta como não pago (effectiveStatus)', () => {
    const vencida = tx({ tipo: 'DESPESA', valor: 300, vencimento: '2026-11-10' });
    const t = calcularTotaisRelatorio([vencida], HOJE);
    expect(t.naoPagoCount).toBe(1);
    expect(t.naoPagoDespesas).toBe(300);
    expect(t.naoPagoSaldo).toBe(-300);
    // Vencida entra no total previsto mas não no realizado
    expect(t.totalDespesas).toBe(300);
    expect(t.realizadoDespesas).toBe(0);
  });
});
