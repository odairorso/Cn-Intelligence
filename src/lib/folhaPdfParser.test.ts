import { describe, it, expect } from 'vitest';
import {
  parseFolhaLiquidosText,
  sugerirEmpresaFolha,
  sugerirContaContabilFolha,
  matchSupplierForEmployee,
} from './folhaPdfParser';
import type { ContaContabil, Supplier } from '../types';

const SAMPLE_PDF_TEXT = `
RELAÇÃO GERAL DOS LÍQUIDOS
Código Nome do empregado Identidade Valor
Empresa: COLEGIO NAVIRAI LTDA - ME
CNPJ: 24.227.497/0001-43
Cálculo: 13o. Integral
Competência: 12/2026
Empregados
215 ANA PAULA PONTES NASCIMENTO 1556167 721,77
126 DAIANE FABRICIA CARVALHO BARROS MARTINS 1.767,83
62 DAMARYS GRACITE FERREIRA TADANO 8.750.400-0 1.036,34
107 THAIS MAYARA SOARES GUIZOLFI DE OLIVEIRA 1.712.672 1.789,82
202 THAIS MAYARA SOARES GUIZOLFI DE OLIVEIRA 1.712.672 242,77
Empregados: 5 Estagiários: 0 Contribuintes: 0 Total da Empresa: 5.558,53
NAVIRAI, 14/12/2026 Responsável:
`;

describe('folhaPdfParser', () => {
  it('extrai cabeçalho, empregados com/sem identidade, 2 vínculos e confere total', () => {
    const parsed = parseFolhaLiquidosText(SAMPLE_PDF_TEXT);
    expect(parsed.empresaPdf).toBe('COLEGIO NAVIRAI LTDA - ME');
    expect(parsed.cnpj).toBe('24.227.497/0001-43');
    expect(parsed.calculo).toBe('13o. Integral');
    expect(parsed.competencia).toBe('12/2026');
    expect(parsed.itens).toHaveLength(5);
    expect(parsed.itens[0]).toEqual({
      codigo: '215',
      nome: 'ANA PAULA PONTES NASCIMENTO',
      identidade: '1556167',
      valor: 721.77,
    });
    expect(parsed.itens[1]).toEqual({
      codigo: '126',
      nome: 'DAIANE FABRICIA CARVALHO BARROS MARTINS',
      identidade: undefined,
      valor: 1767.83,
    });
    expect(parsed.somaItens).toBe(5558.53);
    expect(parsed.totalInformado).toBe(5558.53);
    expect(parsed.confereTotal).toBe(true);
  });

  it('sugere empresa e conta contábil corretamente', () => {
    expect(sugerirEmpresaFolha('COLEGIO NAVIRAI LTDA - ME', ['CN', 'CEI', 'FACEMS'])).toBe('CN');
    expect(sugerirEmpresaFolha('FACULDADE FACEMS', ['CN', 'CEI', 'FACEMS'])).toBe('FACEMS');

    const contas: ContaContabil[] = [
      { id: 1, codigo: '3.1', nome: 'Folha de Pagamento', tipo: 'DESPESA', ativo: true },
      { id: 64, codigo: '3.39', nome: '13º Salário', tipo: 'DESPESA', ativo: true },
      { id: 65, codigo: '3.40', nome: 'Férias', tipo: 'DESPESA', ativo: true },
    ];
    expect(sugerirContaContabilFolha('13o. Integral', contas)).toBe(64);
    expect(sugerirContaContabilFolha('Férias Coletivas', contas)).toBe(65);
    expect(sugerirContaContabilFolha('Mensal', contas)).toBe(1);
  });

  it('casa fornecedor existente mesmo com nome truncado no PDF', () => {
    const suppliers: Supplier[] = [
      { id: '1', uid: 'u', nome: 'ODAIR ROBERTO DOS SANTOS DE OLIVEIRA' },
    ];
    const match = matchSupplierForEmployee('ODAIR ROBERTO DOS SANTOS DE', suppliers);
    expect(match?.nome).toBe('ODAIR ROBERTO DOS SANTOS DE OLIVEIRA');
  });
});
