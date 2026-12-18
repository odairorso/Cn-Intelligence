import type { Transaction, TransactionStatus } from '../types';

export interface BankExtractSingleRow {
  kind: 'single';
  key: string;
  tx: Transaction;
}

export interface BankExtractBatchRow {
  kind: 'batch';
  key: string;
  loteId: string;
  descricao: string;
  displayDate: string;
  createdAt?: string;
  isRevenue: boolean;
  totalValor: number;
  totalJuros: number;
  status: TransactionStatus;
  items: Transaction[];
}

export type BankExtractRow = BankExtractSingleRow | BankExtractBatchRow;

function isTxRevenue(tx: Transaction): boolean {
  return tx.tipo === 'RECEITA' || (tx.tipo === 'TRANSFERENCIA' && Number(tx.valor || 0) > 0);
}

/**
 * Agrupa lançamentos que compartilham o mesmo `lote_pagamento_id` (ex.: remessa de folha)
 * em uma única linha consolidada para conferência 1:1 com o extrato bancário,
 * preservando a ordem cronológica da lista já ordenada e mantendo todos os itens individuais acessíveis.
 */
export function groupBankExtractRows(transactions: Transaction[]): BankExtractRow[] {
  const loteGroups = new Map<string, Transaction[]>();

  for (const tx of transactions) {
    const loteId = tx.lote_pagamento_id ? String(tx.lote_pagamento_id).trim() : '';
    if (!loteId) continue;
    const list = loteGroups.get(loteId);
    if (list) list.push(tx);
    else loteGroups.set(loteId, [tx]);
  }

  const emittedLotes = new Set<string>();
  const result: BankExtractRow[] = [];

  for (const tx of transactions) {
    const loteId = tx.lote_pagamento_id ? String(tx.lote_pagamento_id).trim() : '';
    const group = loteId ? loteGroups.get(loteId) : undefined;

    if (!loteId || !group || group.length < 2) {
      result.push({ kind: 'single', key: tx.id, tx });
      continue;
    }

    if (emittedLotes.has(loteId)) continue;
    emittedLotes.add(loteId);

    const totalValorCents = group.reduce(
      (sum, item) => sum + Math.round((Math.abs(Number(item.valor || 0)) + Number(item.juros || 0)) * 100),
      0
    );
    const totalJurosCents = group.reduce(
      (sum, item) => sum + Math.round(Number(item.juros || 0) * 100),
      0
    );

    const first = group[0];
    const displayDate = first.status === 'PAGO' && first.pagamento ? first.pagamento : first.vencimento;
    const descricao =
      group.find((it) => it.lote_pagamento_descricao)?.lote_pagamento_descricao ||
      `Pagamento em lote (${group.length} itens)`;

    const allPaid = group.every((it) => it.status === 'PAGO');
    const allRevenue = group.every(isTxRevenue);

    result.push({
      kind: 'batch',
      key: `lote:${loteId}`,
      loteId,
      descricao,
      displayDate,
      createdAt: first.created_at,
      isRevenue: allRevenue,
      totalValor: totalValorCents / 100,
      totalJuros: totalJurosCents / 100,
      status: allPaid ? 'PAGO' : first.status,
      items: group,
    });
  }

  return result;
}
