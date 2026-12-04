import { describe, it, expect } from 'vitest';
import { inferirTipoLinha, montarMensagemImportacao } from './importTx';

describe('inferirTipoLinha (importação Excel/CSV)', () => {
  it('usa a coluna TIPO/OPERACAO quando presente', () => {
    expect(inferirTipoLinha({ valor: 1500, operacao: 'RECEITA' })).toEqual({
      tipo: 'RECEITA',
      valor: 1500,
      semSinal: false,
    });
    expect(inferirTipoLinha({ valor: 1500, operacao: '-' }).tipo).toBe('DESPESA');
    expect(inferirTipoLinha({ valor: 1500, operacao: 'transferência' }).tipo).toBe('TRANSFERENCIA');
  });

  it('normaliza acentos, caixa e espaços da coluna de operação', () => {
    expect(inferirTipoLinha({ valor: 10, operacao: '  Débito  ' }).tipo).toBe('DESPESA');
    expect(inferirTipoLinha({ valor: 10, operacao: 'Crédito' }).tipo).toBe('RECEITA');
    expect(inferirTipoLinha({ valor: 10, operacao: 'C' }).tipo).toBe('RECEITA');
    expect(inferirTipoLinha({ valor: 10, operacao: 'D' }).tipo).toBe('DESPESA');
  });

  it('infere DESPESETA pelo sinal e guarda o valor absoluto', () => {
    const r = inferirTipoLinha({ valor: -1500.5 });
    expect(r.tipo).toBe('DESPESA');
    expect(r.valor).toBe(1500.5);
    expect(r.semSinal).toBe(false);
  });

  it('mantém a precedência credito/debito quando não há valor', () => {
    const credito = inferirTipoLinha({ valor: 0, credito: 800 });
    expect(credito).toEqual({ tipo: 'RECEITA', valor: 800, semSinal: false });

    const debito = inferirTipoLinha({ valor: 0, debito: 300 });
    expect(debito).toEqual({ tipo: 'DESPESA', valor: 300, semSinal: false });
  });

  it('nunca devolve tipo indefinido: sem sinal cai no padrão DESPESETA do app', () => {
    const r = inferirTipoLinha({ valor: 99.9, operacao: 'qualquer coisa' });
    expect(r.tipo).toBe('DESPESA');
    expect(r.valor).toBe(99.9);
    expect(r.semSinal).toBe(true);
  });

  it('coluna TIPO vence o sinal quando conflitam', () => {
    const r = inferirTipoLinha({ valor: -100, operacao: 'RECEITA' });
    expect(r.tipo).toBe('RECEITA');
    expect(r.valor).toBe(-100);
  });
});

describe('montarMensagemImportacao', () => {
  it('reporta falha de lote como erro, com a contagem de não importados', () => {
    const r = montarMensagemImportacao({ importados: 250, bloqueados: 0, falha: 250, tipoPadrao: 0 });
    expect(r.nivel).toBe('error');
    expect(r.mensagem).toContain('250');
    expect(r.mensagem).toContain('NÃO importados');
  });

  it('avisa quando nada foi importado por duplicidade', () => {
    const r = montarMensagemImportacao({ importados: 0, bloqueados: 12, falha: 0, tipoPadrao: 0 });
    expect(r.nivel).toBe('info');
    expect(r.mensagem).toContain('12');
    expect(r.mensagem).toContain('duplicad');
  });

  it('mostra os totais reais vindos do servidor no sucesso', () => {
    const r = montarMensagemImportacao({ importados: 480, bloqueados: 15, falha: 0, tipoPadrao: 7 });
    expect(r.nivel).toBe('success');
    expect(r.mensagem).toContain('480');
    expect(r.mensagem).toContain('15');
    expect(r.mensagem).toContain('7');
  });

  it('mensagem simples quando tudo importou limpo', () => {
    const r = montarMensagemImportacao({ importados: 100, bloqueados: 0, falha: 0, tipoPadrao: 0 });
    expect(r.nivel).toBe('success');
    expect(r.mensagem).toBe('100 lançamentos importados!');
  });
});
