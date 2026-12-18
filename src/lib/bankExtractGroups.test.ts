import { describe, it, expect } from 'vitest';
import { groupBankExtractRows } from './bankExtractGroups';
import type { Transaction } from '../types';

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx-1',
    uid: 'u1',
    fornecedor: 'FUNCIONARIO',
    descricao: '13o Integral',
    empresa: 'CN',
    vencimento: '2026-12-18',
    pagamento: '2026-12-18',
    valor: 1000,
    status: 'PAGO',
    banco: 'Sicredi CN',
    tipo: 'DESPESA',
    ...overrides,
  };
}

describe('groupBankExtractRows', () => {
  it('mantém lançamentos sem lote_pagamento_id como linhas individuais', () => {
    const txs = [
      makeTx({ id: '1', fornecedor: 'CAMBARU', valor: 12.5 }),
      makeTx({ id: '2', fornecedor: 'ENERGISA', valor: 450 }),
    ];
    const rows = groupBankExtractRows(txs);
    expect(rows).toHaveLength(2);
    expect(rows[0].kind).toBe('single');
    expect(rows[1].kind).toBe('single');
  });

  it('agrupa lançamentos com mesmo lote_pagamento_id em 1 única linha preservando centavos e itens individuais', () => {
    const loteId = '11111111-2222-3333-4444-555555555555';
    const txs = [
      makeTx({ id: 'a', fornecedor: 'CAMBARU', valor: 12.5 }),
      makeTx({
        id: 'b1',
        fornecedor: 'ANA PAULA',
        valor: 721.77,
        lote_pagamento_id: loteId,
        lote_pagamento_descricao: '13o. Integral - CN',
      }),
      makeTx({
        id: 'b2',
        fornecedor: 'ANDRESSA',
        valor: 697.61,
        lote_pagamento_id: loteId,
        lote_pagamento_descricao: '13o. Integral - CN',
      }),
      makeTx({ id: 'c', fornecedor: 'OUTRO', valor: 500 }),
    ];

    const rows = groupBankExtractRows(txs);
    expect(rows).toHaveLength(3);
    expect(rows[0].kind).toBe('single');
    expect(rows[1].kind).toBe('batch');
    if (rows[1].kind === 'batch') {
      expect(rows[1].descricao).toBe('13o. Integral - CN');
      expect(rows[1].totalValor).toBe(1419.38);
      expect(rows[1].items).toHaveLength(2);
      expect(rows[1].items.map((i) => i.fornecedor)).toEqual(['ANA PAULA', 'ANDRESSA']);
      expect(rows[1].isRevenue).toBe(false);
    }
    expect(rows[2].kind).toBe('single');
  });

  it('não agrupa lote com apenas 1 item visível no filtro', () => {
    const txs = [
      makeTx({
        id: 'only-1',
        fornecedor: 'UNICO',
        valor: 800,
        lote_pagamento_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      }),
    ];
    const rows = groupBankExtractRows(txs);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('single');
  });
});
