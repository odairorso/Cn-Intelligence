import { describe, it, expect } from 'vitest';
import { parseLinhaDigitavel } from './boletoParser';

// ─── Fixtures ────────────────────────────────────────────────────────────────
// Linha de 47 dígitos com DVs mod10 corretos nos campos 1-3
// (campo1 "237933812"+DV 8, campo2 "6000716201"+DV 3, campo3 "0400006409"+DV 9),
// campo4 "8" e campo5 = fator 1651 + valor 0000026470 (R$ 264,70).
const LINHA_1651 = '23793381286000716201304000064099816510000026470';
const FORMATADA = '23793.38128 60007.162013 04000.064099 8 16510000026470';
const FORMATADA_PONTO = '23793.38128 60007.162013 04000.064099 8 1651.0000026470';
const BARRAS_44 = '23791234501651000002647012345678901234567890';
// Linha real de boleto (a mesma do teste de regressão Bradesco em parser.test.ts):
// DVs mod10 5/2/4 gerados pelo banco; fator 1634 + 9.000 dias = 18/11/2026,
// igual ao vencimento impresso no PDF.
const BRADESCO_REAL = '23793.39605 97062.336942 07999.999704 2 16340000007900';

describe('parseLinhaDigitavel — itens 4 e 11 (auditoria 2026-12-03)', () => {
  it('item 4: fator nas posições 34-37 e valor nas 38-47 da linha de 47 dígitos', () => {
    const r = parseLinhaDigitavel(LINHA_1651);
    expect(r).not.toBeNull();
    expect(r!.valor).toBe(264.7);
    // item 11: fator 1651 cai no ciclo novo (exemplo da auditoria) → 05/12/2026,
    // e não 15/04/2002 como o cálculo sem o reinício produzia.
    expect(r!.vencimento).toBe('05/12/2026');
  });

  it('item 4: aceita a linha formatada com pontos e com ponto também no campo 5', () => {
    expect(parseLinhaDigitavel(FORMATADA)).toEqual({ vencimento: '05/12/2026', valor: 264.7 });
    expect(parseLinhaDigitavel(FORMATADA_PONTO)).toEqual({ vencimento: '05/12/2026', valor: 264.7 });
  });

  it('item 4: aceita o código de barras de 44 dígitos (fator 11-14, valor 15-24)', () => {
    const r = parseLinhaDigitavel(BARRAS_44);
    expect(r).not.toBeNull();
    expect(r!.valor).toBe(264.7);
    expect(r!.vencimento).toBe('05/12/2026');
  });

  it('item 11: reinício do fator — 1000 vira 22/02/2025 (não 03/07/2000)', () => {
    const r = parseLinhaDigitavel(LINHA_1651.replace('1651', '1000'));
    expect(r).not.toBeNull();
    expect(r!.vencimento).toBe('22/02/2025');
  });

  // Guarda pós-fix: a linha corrompida é rejeitada pelo DV e o import cai no
  // texto do PDF em vez de gravar data/valor errados. (Hoje já devolve null,
  // mas pelo teto de valor errado — após o fix a recusa vem do DV.)
  it('item 4: DV mod10 dos campos 1-3 invalida a linha', () => {
    const corrompida = '23793.38128 60007.162014 04000.064099 8 16510000026470';
    expect(parseLinhaDigitavel(corrompida)).toBeNull();
  });

  it('regressão: linha real Bradesco valida o DV e bate com o vencimento impresso', () => {
    const r = parseLinhaDigitavel(BRADESCO_REAL);
    expect(r).not.toBeNull();
    expect(r!.valor).toBe(79);
    expect(r!.vencimento).toBe('18/11/2026');
  });
});
