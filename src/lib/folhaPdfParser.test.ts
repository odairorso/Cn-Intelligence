import { describe, it, expect } from 'vitest';
import {
  parseFolhaLiquidosText,
  parseFolhaSpreadsheetMatrix,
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

  it('lê PDF tabular estilo FACEMS 2ª Parcela 13º (com BB, agência, conta, ##, R$ e OBS)', () => {
    const facems13Pdf = `
FACEMS 2ª PARCELA 13º SALÁRIO PAGAR ATÉ 18/12/2026
NOME BANCO AGÊNCIA CONTA LIQUIdo OBS
1 CAIO SANTOS DORCE BB 0954-7 40.819-0 R$ 1.262,85
2 CELINA ESPINOSA PEREZ BB 0954-7 40.795-X R$ 831,92
3 EMILI JULIANA PEREIRA BRADOSKI BB 0954-7 48337-0 R$ 782,82
4 JUCIELY MORETI DOS REIS BB 0954-7 40807-7 R$ 1.441,58 LABORATÓRIO
5 MARIANE AIME W.AZEVEDO R$ 688,93
6 PRISCILA ALVES CRISTALDO FIAUX R$ 938,62
7 RENATA VALERIA DA SILVA ATAIDE R$ 184,30
## TAINARA CAVALCANTE DOS SANTOS R$ 722,89
## THAIS SOUZA UMEMURA R$ 637,50
TOTAL FACEMS ANHANGUERA MATRIZ R$ 7.491,41
`;
    const parsed = parseFolhaLiquidosText(facems13Pdf);
    expect(parsed.empresaPdf).toBe('FACEMS');
    expect(parsed.vencimentoSugerido).toBe('2026-12-18');
    expect(parsed.competencia).toBe('12/2026');
    expect(parsed.itens).toHaveLength(9);
    expect(parsed.itens[0]).toMatchObject({ nome: 'CAIO SANTOS DORCE', valor: 1262.85 });
    expect(parsed.itens[3]).toMatchObject({ nome: 'JUCIELY MORETI DOS REIS', valor: 1441.58, obs: 'LABORATÓRIO' });
    expect(parsed.itens[7]).toMatchObject({ nome: 'TAINARA CAVALCANTE DOS SANTOS', valor: 722.89 });
    expect(parsed.somaItens).toBe(7491.41);
    expect(parsed.totalInformado).toBe(7491.41);
    expect(parsed.confereTotal).toBe(true);
  });

  it('lê PDF tabular estilo FACEMS Férias com CPF e ignora recibos nas páginas seguintes', () => {
    const facemsFeriasPdf = `
FACEMS e LABORATÓRIO FÉRIAS 2026
NOME BANCO CPF AGÊNCIA CONTA LQ FÉRIAS
1 CAIO SANTOS DORCE BB 050.442.051-84 0954-7 40.819-0 R$ 1.644,65
2 CELINA ESPINOSA PEREZ BB 901.007.431-53 0954-7 40.795-X R$ 1.247,29
3 EMILI JULIANA PEREIRA BRADOSKI BB 069.591.381-67 0954-7 48337-0 R$ 1.223,05
4 JUCIELY MORETI DOS REIS BB 027.029.941-64 0954-7 40807-7 R$ 1.808,38
5 MARIANE AIME W.AZEVEDO R$ 999,62
7 RENATA VALERIA DA SILVA ATAIDE R$ 245,73
8 PRISCILA ALVES CRISTALDO FIAUX R$ 1.249,54
9 TAINARA CAVALCANTE DOS SANTOS R$ 1.149,47
10 THAIS SOUZA UMEMURA R$ 925,00
TOTAL FACEMS ANHANGUERA MATRIZ E LABORATÓRIO R$ 10.492,73
RECIBO DE FÉRIAS
1 CAIO SANTOS DORCE R$ 1.644,65
`;
    const parsed = parseFolhaLiquidosText(facemsFeriasPdf);
    expect(parsed.empresaPdf).toBe('FACEMS');
    expect(parsed.calculo).toBe('Férias');
    expect(parsed.itens).toHaveLength(9);
    expect(parsed.itens[0]).toMatchObject({
      nome: 'CAIO SANTOS DORCE',
      cpf: '050.442.051-84',
      valor: 1644.65,
    });
    expect(parsed.somaItens).toBe(10492.73);
    expect(parsed.totalInformado).toBe(10492.73);
    expect(parsed.confereTotal).toBe(true);
  });

  it('lê matriz de planilha Excel (.xlsx) estilo FACEMS', () => {
    const matrix = [
      ['FACEMS 2ª PARCELA 13º SALÁRIO PAGAR ATÉ 18/12/2026', null, null, null, null, null, null],
      [null, 'NOME', 'BANCO', 'AGÊNCIA', 'CONTA', 'LIQUIdo', 'OBS'],
      [1, 'CAIO SANTOS DORCE', 'BB', '0954-7', '40.819-0', 1262.85, null],
      [4, 'JUCIELY MORETI DOS REIS', 'BB', '0954-7', '40807-7', 1441.58, 'LABORATÓRIO'],
      ['##', 'THAIS SOUZA UMEMURA', null, null, null, 'R$ 637,50', null],
      [null, 'TOTAL FACEMS ANHANGUERA MATRIZ', null, null, null, 3341.93, null],
    ];
    const parsed = parseFolhaSpreadsheetMatrix(matrix);
    expect(parsed.empresaPdf).toBe('FACEMS');
    expect(parsed.vencimentoSugerido).toBe('2026-12-18');
    expect(parsed.itens).toHaveLength(3);
    expect(parsed.somaItens).toBe(3341.93);
    expect(parsed.totalInformado).toBe(3341.93);
    expect(parsed.confereTotal).toBe(true);
  });

  it('lê Aviso e Recibo de Férias (individual e múltiplos no mesmo PDF) com data do recibo e período de gozo', () => {
    const reciboFeriasText = `
AVISO E RECIBO DE FÉRIAS
AVISO PRÉVIO DE FÉRIAS
NOTIFICAÇÃO
Nome do empregado Número Carteira Profissional Série
VALDENIRA CARMINATTI DA SILVA 54768 00008
PERÍODOS
22/12/2022 A 21/12/2023 21/12/2026 A 04/01/2027 = 15 Dias
TOTAL DOS PROVENTOS: 1.577,89 P
TOTAL DOS DESCONTOS: 118,34 D
TOTAL LIQUIDO: 1.459,55 P
CIENTE, Data: 19/11/2026
VALDENIRA CARMINATTI DA SILVA CENTRO EDUCACIONAL DE ITAQUIRAI LTDA
CNPJ: 04.571.721/0001-02
RECIBO DE FÉRIAS
Recebi da firma CENTRO EDUCACIONAL DE ITAQUIRAI LTDA, estabelecida a RUA ANTONIO DE MELO GONÇALVES, 215 em ITAQUIRAI a importância de R$ 1.459,55
Data: 18/12/2026
ITAQUIRAI VALDENIRA CARMINATTI DA SILVA
AVISO E RECIBO DE FÉRIAS
Nome do empregado Número Carteira Profissional Série
VALDENIRA CARMINATTI DA SILVA 54768 00008
22/12/2023 A 21/12/2024 05/01/2027 A 19/01/2027 = 15 Dias
TOTAL LIQUIDO: 1.433,87 P
CIENTE, Data: 04/12/2026
RECIBO DE FÉRIAS
Recebi da firma CENTRO EDUCACIONAL DE ITAQUIRAI LTDA, estabelecida a RUA ANTONIO DE MELO GONÇALVES, 215 em ITAQUIRAI a importância de R$ 1.433,87
Data: 31/12/2026
`;
    const parsed = parseFolhaLiquidosText(reciboFeriasText);
    expect(parsed.empresaPdf).toBe('CENTRO EDUCACIONAL DE ITAQUIRAI LTDA');
    expect(parsed.calculo).toBe('Férias');
    expect(parsed.itens).toHaveLength(2);
    expect(parsed.itens[0]).toMatchObject({
      nome: 'VALDENIRA CARMINATTI DA SILVA',
      valor: 1459.55,
      vencimento: '2026-12-18',
      obs: '21/12/2026 A 04/01/2027 = 15 Dias',
    });
    expect(parsed.itens[1]).toMatchObject({
      nome: 'VALDENIRA CARMINATTI DA SILVA',
      valor: 1433.87,
      vencimento: '2026-12-31',
      obs: '05/01/2027 A 19/01/2027 = 15 Dias',
    });
    expect(parsed.somaItens).toBe(2893.42);
  });

  it('lê Relatório Folha Pagamentos do Banco do Brasil (multi-página, 17 itens, R$ 9.358,53)', () => {
    const bbPdfText = `
Relatório Folha Pagamentos
Empresa: Centro Educacional de Itaquirai Ltda
CNPJ: 04.571.721/0001-02 Agência/Conta: 954-7 / 42617-2
Nome da Folha: 1/3 Ferias Cei
Data Pagamento: 16/12/2026 Situação: Processada
Valor Total: R$ 9.358,53 Tipo: Salário Quantidade de Pagamentos: 17
1 Adriana Neves Dos Santos de So 005.743.511-16 3933-0 / 19537-5 Pago Salário R$ 1.166,45
2 Nilson Paulino Kraieski 007.449.039-71 3933-0 / 13664-6 Pago Salário R$ 160,38
3 Eliane Aparecida Amaro da Silv 007.585.161-00 3933-0 / 9483-8 Pago Salário R$ 439,72
4 Eliane da Silva Mota 036.975.241-43 3933-0 / 16429-1 Pago Salário R$ 475,74
5 Ana Paula Silva 041.645.891-24 3933-0 / 22870-2 Pago Salário R$ 612,77
6 Sara Dos Santos Chagas 041.812.521-08 3933-0 / 13698-0 Pago Salário R$ 681,27
7 Jaqueline Sotto Dantas Deutner 050.609.461-85 954-7 / 30040-3 Pago Salário R$ 267,31
8 Ytamara Braga Feliciano 050.734.621-14 3933-0 / 19929-X Pago Salário R$ 181,61
9 Nayla Vitoria Dos Santos Costa 050.855.241-95 3933-0 / 20440-4 Pago Salário R$ 617,73
10 Regina Freitas Barbosa 060.572.261-78 3933-0 / 18081-5 Pago Salário R$ 267,31
11 Michele Fernanda Alonso 064.613.471-00 3933-0 / 25611-0 Pago Salário R$ 270,17
12 Victoria Thalita de Souza Gabr 066.900.491-08 3933-0 / 20052-2 Pago Salário R$ 1.120,72
13 Bruna Eduarda Lobo Porto 071.331.081-27 3933-0 / 21915-0 Pago Salário R$ 472,22
14 Emilly Leonice Rocha da Silva 072.674.471-98 3933-0 / 25027-9 Pago Salário R$ 270,17
15 Maria Eduarda Pacheco Dos Sant 078.829.361-38 3933-0 / 20431-5 Pago Salário R$ 959,40
16 Joraci Terezinha de Oliveira B 662.667.771-34 3933-0 / 6623-0 Pago Salário R$ 524,64
17 Renata Oliveira de Souza 710.471.331-05 3933-0 / 24149-0 Pago Salário R$ 870,92
`;
    const parsed = parseFolhaLiquidosText(bbPdfText);
    expect(parsed.empresaPdf).toBe('CEI');
    expect(parsed.calculo).toBe('1/3 Ferias Cei');
    expect(parsed.vencimentoSugerido).toBe('2026-12-16');
    expect(parsed.statusSugerido).toBe('PAGO');
    expect(parsed.bancoSugerido).toBe('BB Cei');
    expect(parsed.itens).toHaveLength(17);
    expect(parsed.somaItens).toBe(9358.53);
    expect(parsed.totalInformado).toBe(9358.53);
    expect(parsed.confereTotal).toBe(true);
  });
});
