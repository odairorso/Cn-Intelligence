import type { Transaction, TransactionStatus } from '../types';
import { isRevenueTransaction, dateSortKey } from './utils';

export interface TotaisRelatorio {
  total: number;
  totalReceitas: number;
  totalDespesas: number;
  jurosTotal: number;
  realizadoTotal: number;
  realizadoReceitas: number;
  realizadoDespesas: number;
  naoPagoCount: number;
  naoPagoReceitas: number;
  naoPagoDespesas: number;
  naoPagoReceitasCount: number;
  naoPagoDespesasCount: number;
  naoPagoSaldo: number;
  count: number;
}

// Espelho do effectiveStatus do RelatoriosTab (sem harness de React, a lógica
// vive aqui e o componente consome esta função).
const effectiveStatusRelatorio = (tx: Transaction, hojeKey: number): TransactionStatus => {
  if (tx.pagamento) return 'PAGO';
  if (tx.status === 'VENCIDO') return 'VENCIDO';
  const dueKey = dateSortKey(tx.vencimento);
  if (dueKey && dueKey < hojeKey) return 'VENCIDO';
  return 'PENDENTE';
};

/**
 * Totais do período do relatório (itens 2 e 10 da auditoria 2026-12-03).
 *
 * Item 2: transferências NÃO são receita nem despesa — as duas pernas ficam
 * fora dos somatórios, dos juros e das contagens de em aberto (mesma regra do
 * DashboardTab). Antes, a perna de saída (-valor) caia no ramo de despesas e
 * era subtraída de um total negativo, virando +valor: uma transferência de
 * R$ 10.000 inflava o total em R$ 20.000. As transferências continuam
 * aparecendo como linhas (`count` = length de filteredData).
 */
export const calcularTotaisRelatorio = (transacoes: Transaction[], hojeKey: number): TotaisRelatorio => {
  let total = 0;
  let totalReceitas = 0;
  let totalDespesas = 0;
  let jurosTotal = 0;

  let realizadoTotal = 0;
  let realizadoReceitas = 0;
  let realizadoDespesas = 0;

  let naoPagoCount = 0;
  let naoPagoReceitas = 0;
  let naoPagoDespesas = 0;
  let naoPagoReceitasCount = 0;
  let naoPagoDespesasCount = 0;

  for (const tx of transacoes) {
    if (tx.tipo === 'TRANSFERENCIA') continue;

    const isRev = tx.tipo === 'RECEITA' || (tx.tipo !== 'DESPESA' && isRevenueTransaction(tx));
    const valorTotal = Number(tx.valor) || 0;
    const juros = Number(tx.juros) || 0;
    const totalTx = valorTotal + juros;
    const isPago = effectiveStatusRelatorio(tx, hojeKey) === 'PAGO';

    if (isRev) {
      totalReceitas += totalTx;
      total += totalTx;
      if (isPago) {
        realizadoReceitas += totalTx;
        realizadoTotal += totalTx;
      } else {
        naoPagoCount += 1;
        naoPagoReceitasCount += 1;
        naoPagoReceitas += totalTx;
      }
    } else {
      totalDespesas += totalTx;
      total -= totalTx;
      if (isPago) {
        realizadoDespesas += totalTx;
        realizadoTotal -= totalTx;
      } else {
        naoPagoCount += 1;
        naoPagoDespesasCount += 1;
        naoPagoDespesas += totalTx;
      }
    }
    jurosTotal += juros;
  }

  return {
    total,
    totalReceitas,
    totalDespesas,
    jurosTotal,
    realizadoTotal,
    realizadoReceitas,
    realizadoDespesas,
    naoPagoCount,
    naoPagoReceitas,
    naoPagoDespesas,
    naoPagoReceitasCount,
    naoPagoDespesasCount,
    naoPagoSaldo: naoPagoReceitas - naoPagoDespesas,
    count: transacoes.length,
  };
};
