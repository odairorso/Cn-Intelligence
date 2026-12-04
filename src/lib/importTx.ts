/**
 * Regras de classificação e de relato da importação de planilhas (Excel/CSV).
 *
 * Motivo da existência: o schema do lote exige `tipo` (enum). Uma linha sem
 * tipo derrubava o lote INTEIRO (400), o catch descartava em silêncio e a
 * tela ainda mostrava "N lançamentos processados" com zero gravado.
 */

export type TipoTx = 'RECEITA' | 'DESPESA' | 'TRANSFERENCIA';

/** Colunas de operação/tipo aceitas, na ordem em que o App as consulta. */
export const COLUNAS_OPERACAO = [
  'CONC_OPERACAO',
  'OPERACAO',
  'OPERAÇÃO',
  'TIPO_LANC',
  'TIPO',
] as const;

const MAPA_OPERACAO: Record<string, TipoTx> = {
  '+': 'RECEITA',
  RECEITA: 'RECEITA',
  RECEITAS: 'RECEITA',
  CREDITO: 'RECEITA',
  CREDITOS: 'RECEITA',
  ENTRADA: 'RECEITA',
  ENTRADAS: 'RECEITA',
  RECEBIMENTO: 'RECEITA',
  RECEBIMENTOS: 'RECEITA',
  R: 'RECEITA',
  C: 'RECEITA',
  '-': 'DESPESA',
  DESPESA: 'DESPESA',
  DESPESAS: 'DESPESA',
  DEBITO: 'DESPESA',
  DEBITOS: 'DESPESA',
  SAIDA: 'DESPESA',
  SAIDAS: 'DESPESA',
  PAGAMENTO: 'DESPESA',
  PAGAMENTOS: 'DESPESA',
  D: 'DESPESA',
  TRANSFERENCIA: 'TRANSFERENCIA',
  TRANSFERENCIAS: 'TRANSFERENCIA',
  TRANSF: 'TRANSFERENCIA',
};

/** Remove acentos, espaços e caixa para comparar o valor da coluna. */
export function normalizarOperacao(raw: unknown): string {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

/**
 * Decide o `tipo` de uma linha de importação sem nunca devolver `undefined`.
 *
 * Precedência:
 * 1. colunas CREDITO/DEBITO quando não há valor próprio (regra antiga do App);
 * 2. coluna TIPO/OPERACAO (texto normalizado);
 * 3. sinal do valor (negativo → DESPESA com valor absoluto);
 * 4. padrão do app (NewTxModal usa DESPESA como `initialTipo`), sinalizando
 *    `semSinal` para o relato — a linha é importada, mas o usuário é avisado.
 */
export function inferirTipoLinha(opts: {
  valor: number;
  credito?: number;
  debito?: number;
  operacao?: unknown;
}): { tipo: TipoTx; valor: number; semSinal: boolean } {
  const credito = Number(opts.credito) || 0;
  const debito = Number(opts.debito) || 0;
  let valor = Number(opts.valor) || 0;
  let tipo: TipoTx | null = null;

  if (valor === 0 && (credito > 0 || debito > 0)) {
    if (credito > 0) {
      valor = credito;
      tipo = 'RECEITA';
    } else {
      valor = debito;
      tipo = 'DESPESA';
    }
  }

  if (!tipo) {
    tipo = MAPA_OPERACAO[normalizarOperacao(opts.operacao)] ?? null;
  }

  if (!tipo && valor < 0) {
    tipo = 'DESPESA';
    valor = Math.abs(valor);
  }

  const semSinal = tipo === null;
  if (!tipo) tipo = 'DESPESA';

  return { tipo, valor, semSinal };
}

/**
 * Monta a notificação final da importação a partir dos números REAIS
 * (contagens devolvidas pelo servidor + falhas de envio), nunca das linhas
 * apenas mapeadas.
 */
export function montarMensagemImportacao(res: {
  importados: number;
  bloqueados: number;
  falha: number;
  tipoPadrao: number;
}): { mensagem: string; nivel: 'success' | 'error' | 'info' } {
  const { importados, bloqueados, falha, tipoPadrao } = res;

  if (falha > 0) {
    return {
      nivel: 'error',
      mensagem:
        `${falha} lançamentos NÃO importados (falha no envio de lote) — ` +
        `${importados} importados${bloqueados ? `, ${bloqueados} bloqueados` : ''}.`,
    };
  }

  if (importados === 0) {
    return {
      nivel: 'info',
      mensagem:
        bloqueados > 0
          ? `Nenhum lançamento importado: ${bloqueados} bloqueados como duplicados.`
          : 'Nenhum lançamento importado.',
    };
  }

  const extras: string[] = [];
  if (bloqueados > 0) extras.push(`${bloqueados} duplicados/bloqueados`);
  if (tipoPadrao > 0) {
    extras.push(`${tipoPadrao} sem coluna de tipo (gravados como despesa)`);
  }

  return {
    nivel: 'success',
    mensagem: `${importados} lançamentos importados${extras.length ? ` (${extras.join(', ')})` : ''}!`,
  };
}
