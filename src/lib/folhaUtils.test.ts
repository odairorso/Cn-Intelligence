import { describe, expect, it } from 'vitest';
import { gerarMesesDisponiveis } from './folhaUtils';

/** Valor "AAAA-MM" do mês com deslocamento `offset` em relação ao mês atual. */
function valueOf(offset: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

describe('item 21 — competências antigas acessíveis no seletor', () => {
  it('inclui pelo menos 30 meses para trás (fechar competências atrasadas)', () => {
    const list = gerarMesesDisponiveis();

    expect(list.some((m) => m.value === valueOf(-24))).toBe(true);
    expect(list.some((m) => m.value === valueOf(-30))).toBe(true);
    expect(list.some((m) => m.value === valueOf(-36))).toBe(true);
  });

  it('inclui o mês atual e alguns meses futuros', () => {
    const list = gerarMesesDisponiveis();

    expect(list.some((m) => m.value === valueOf(0))).toBe(true);
    expect(list.some((m) => m.value === valueOf(6))).toBe(true);
  });

  it('fica ordenado do mais recente para o mais antigo', () => {
    const values = gerarMesesDisponiveis().map((m) => m.value);
    const sorted = [...values].sort((a, b) => b.localeCompare(a));

    expect(values).toEqual(sorted);
  });

  it('gera rótulos legíveis no formato "Mês de AAAA"', () => {
    const list = gerarMesesDisponiveis();
    const atual = list.find((m) => m.value === valueOf(0));

    expect(atual?.label).toMatch(/^[A-Za-zçãéõ]+ de \d{4}$/);
  });

  it('aceita intervalos customizados (mês para trás, 2 para frente)', () => {
    const list = gerarMesesDisponiveis(1, 2);
    const values = list.map((m) => m.value);

    expect(values).toEqual([valueOf(2), valueOf(1), valueOf(0), valueOf(-1)]);
  });
});
