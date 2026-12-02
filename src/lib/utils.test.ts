import { describe, it, expect } from 'vitest';
import { findContaByTypeAhead } from './utils';
import type { ContaContabil } from '../types';

const sampleContas: ContaContabil[] = [
  { id: 1, codigo: '3.1', nome: 'Folha de Pagamento', tipo: 'DESPESA', ativo: true },
  { id: 2, codigo: '3.2', nome: 'Material de Escritório', tipo: 'DESPESA', ativo: true },
  { id: 3, codigo: '3.3', nome: 'Manutenção Predial', tipo: 'DESPESA', ativo: true },
  { id: 4, codigo: '3.38', nome: 'Vale / Adiantamento Salarial', tipo: 'DESPESA', ativo: true },
  { id: 5, codigo: '3.40', nome: 'Férias', tipo: 'DESPESA', ativo: true },
  { id: 6, codigo: '3.99', nome: 'Vale Inativo', tipo: 'DESPESA', ativo: false },
  { id: 7, codigo: '4.3', nome: 'Matrículas', tipo: 'RECEITA', ativo: true },
  { id: 8, codigo: '4.14', nome: 'Rematrícula', tipo: 'RECEITA', ativo: true },
];

describe('findContaByTypeAhead', () => {
  it('selects matching DESPESA account on single letter (e.g. V -> Vale)', () => {
    const match = findContaByTypeAhead(sampleContas, 'DESPESA', 'v');
    expect(match?.id).toBe(4);
    expect(match?.nome).toBe('Vale / Adiantamento Salarial');
  });

  it('ignores RECEITA accounts when tipo is DESPESA and vice versa', () => {
    const despesaR = findContaByTypeAhead(sampleContas, 'DESPESA', 'r');
    expect(despesaR?.id).not.toBe(8);

    const receitaR = findContaByTypeAhead(sampleContas, 'RECEITA', 'r');
    expect(receitaR?.id).toBe(8);
    expect(receitaR?.nome).toBe('Rematrícula');
  });

  it('matches accent-insensitively (fer -> Férias)', () => {
    const match = findContaByTypeAhead(sampleContas, 'DESPESA', 'fer');
    expect(match?.id).toBe(5);
  });

  it('cycles through accounts starting with the same letter when pressed repeatedly', () => {
    const first = findContaByTypeAhead(sampleContas, 'DESPESA', 'm');
    expect(first?.id).toBe(3); // Manutenção Predial comes before Material alphabetically
    const second = findContaByTypeAhead(sampleContas, 'DESPESA', 'm', first?.id);
    expect(second?.id).toBe(2); // Material de Escritório
  });

  it('ignores inactive accounts', () => {
    const match = findContaByTypeAhead(sampleContas, 'DESPESA', 'vale inativo');
    expect(match).toBeUndefined();
  });
});
