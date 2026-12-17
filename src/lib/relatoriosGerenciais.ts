import type { Transaction, ContaContabil, CentroCusto } from '../types';
import { isRevenueTransaction, toInputDate } from './utils';

export type DreRegime = 'caixa' | 'competencia';

export interface DreLineItem {
  key: string;
  codigo: string;
  nome: string;
  total: number;
  percentualReceita: number;
  quantidade: number;
}

export interface DreCentroCustoRow {
  centroCustoId: number | null;
  codigo: string;
  nome: string;
  receitas: number;
  despesas: number;
  resultado: number;
  quantidade: number;
}

export interface DreResult {
  regime: DreRegime;
  totalReceitas: number;
  totalDespesas: number;
  resultadoLiquido: number;
  margemLiquidaPct: number;
  receitasPorConta: DreLineItem[];
  despesasPorConta: DreLineItem[];
  porCentroCusto: DreCentroCustoRow[];
  totalRegistros: number;
}

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export function valorEfetivoTransacao(tx: Transaction, regime: DreRegime): number {
  const base = Number(tx.valor) || 0;
  const juros = Number(tx.juros) || 0;
  // No regime de caixa (ou quando já pago), juros/descontos compõem o valor efetivo.
  if (regime === 'caixa' || tx.status === 'PAGO' || Boolean(tx.pagamento)) {
    return round2(base + juros);
  }
  return round2(base);
}

export function calcularDreGerencial(
  transactions: Transaction[],
  contasContabeis: ContaContabil[],
  centrosCusto: CentroCusto[],
  regime: DreRegime
): DreResult {
  const contaById = new Map<number, ContaContabil>();
  for (const c of contasContabeis) {
    contaById.set(c.id, c);
  }

  const centroById = new Map<number, CentroCusto>();
  for (const cc of centrosCusto) {
    centroById.set(cc.id, cc);
  }

  const receitasMap = new Map<string, DreLineItem>();
  const despesasMap = new Map<string, DreLineItem>();
  const ccMap = new Map<string, DreCentroCustoRow>();

  let totalReceitas = 0;
  let totalDespesas = 0;
  let totalRegistros = 0;

  for (const tx of transactions) {
    // Ignora transferências entre contas no DRE (não são receita nem despesa)
    if (String(tx.tipo || '').toUpperCase() === 'TRANSFERENCIA') continue;

    // No regime de caixa, considera somente efetivamente pagos/recebidos
    if (regime === 'caixa' && tx.status !== 'PAGO' && !tx.pagamento) continue;

    const valor = valorEfetivoTransacao(tx, regime);
    if (!Number.isFinite(valor) || valor === 0) continue;

    totalRegistros += 1;
    const isReceita = isRevenueTransaction(tx);
    const conta = typeof tx.conta_contabil_id === 'number' ? contaById.get(tx.conta_contabil_id) : undefined;
    const contaKey = conta ? String(conta.id) : (isReceita ? 'SEM_CONTA_REC' : 'SEM_CONTA_DESP');
    const codigo = conta ? conta.codigo : '—';
    const nome = conta ? conta.nome : (isReceita ? 'Outras Receitas (Sem Conta)' : 'Outras Despesas (Sem Conta)');

    const targetMap = isReceita ? receitasMap : despesasMap;
    const existing = targetMap.get(contaKey);
    if (existing) {
      existing.total = round2(existing.total + valor);
      existing.quantidade += 1;
    } else {
      targetMap.set(contaKey, {
        key: contaKey,
        codigo,
        nome,
        total: valor,
        percentualReceita: 0,
        quantidade: 1,
      });
    }

    if (isReceita) {
      totalReceitas = round2(totalReceitas + valor);
    } else {
      totalDespesas = round2(totalDespesas + valor);
    }

    // Consolidação por Centro de Custo
    const cc = typeof tx.centro_custo_id === 'number' ? centroById.get(tx.centro_custo_id) : undefined;
    const ccKey = cc ? String(cc.id) : 'SEM_CC';
    const existingCc = ccMap.get(ccKey);
    if (existingCc) {
      if (isReceita) existingCc.receitas = round2(existingCc.receitas + valor);
      else existingCc.despesas = round2(existingCc.despesas + valor);
      existingCc.resultado = round2(existingCc.receitas - existingCc.despesas);
      existingCc.quantidade += 1;
    } else {
      ccMap.set(ccKey, {
        centroCustoId: cc ? cc.id : null,
        codigo: cc ? cc.codigo : '—',
        nome: cc ? cc.nome : 'Sem Centro de Custo',
        receitas: isReceita ? valor : 0,
        despesas: isReceita ? 0 : valor,
        resultado: isReceita ? valor : round2(-valor),
        quantidade: 1,
      });
    }
  }

  const basePct = totalReceitas > 0 ? totalReceitas : totalDespesas;

  const sortLines = (a: DreLineItem, b: DreLineItem) => {
    if (a.codigo === '—' && b.codigo !== '—') return 1;
    if (b.codigo === '—' && a.codigo !== '—') return -1;
    return a.codigo.localeCompare(b.codigo, 'pt-BR', { numeric: true });
  };

  const receitasPorConta = Array.from(receitasMap.values())
    .map((item) => ({
      ...item,
      percentualReceita: totalReceitas > 0 ? round2((item.total / totalReceitas) * 100) : 0,
    }))
    .sort(sortLines);

  const despesasPorConta = Array.from(despesasMap.values())
    .map((item) => ({
      ...item,
      percentualReceita: basePct > 0 ? round2((item.total / basePct) * 100) : 0,
    }))
    .sort(sortLines);

  const porCentroCusto = Array.from(ccMap.values()).sort((a, b) => {
    if (a.centroCustoId === null && b.centroCustoId !== null) return 1;
    if (b.centroCustoId === null && a.centroCustoId !== null) return -1;
    return Math.abs(b.despesas + b.receitas) - Math.abs(a.despesas + a.receitas);
  });

  const resultadoLiquido = round2(totalReceitas - totalDespesas);
  const margemLiquidaPct = totalReceitas > 0 ? round2((resultadoLiquido / totalReceitas) * 100) : 0;

  return {
    regime,
    totalReceitas,
    totalDespesas,
    resultadoLiquido,
    margemLiquidaPct,
    receitasPorConta,
    despesasPorConta,
    porCentroCusto,
    totalRegistros,
  };
}

export type AgingBucketId =
  | 'vencido_90_mais'
  | 'vencido_61_90'
  | 'vencido_31_60'
  | 'vencido_1_30'
  | 'vence_0_7'
  | 'vence_8_30'
  | 'vence_31_mais';

export interface AgingItem {
  transaction: Transaction;
  diasDelta: number; // negativo = vencido há N dias; 0 = vence hoje; positivo = vence em N dias
  bucketId: AgingBucketId;
  valor: number;
}

export interface AgingBucketSummary {
  id: AgingBucketId;
  label: string;
  isOverdue: boolean;
  total: number;
  quantidade: number;
  percentual: number;
  items: AgingItem[];
}

export interface AgingReportResult {
  totalAberto: number;
  totalVencido: number;
  totalAVencer: number;
  percentualVencido: number;
  quantidadeTotal: number;
  buckets: AgingBucketSummary[];
}

const BUCKET_DEFS: Array<{ id: AgingBucketId; label: string; isOverdue: boolean }> = [
  { id: 'vencido_90_mais', label: 'Vencidos +90 dias', isOverdue: true },
  { id: 'vencido_61_90', label: 'Vencidos 61–90 dias', isOverdue: true },
  { id: 'vencido_31_60', label: 'Vencidos 31–60 dias', isOverdue: true },
  { id: 'vencido_1_30', label: 'Vencidos 1–30 dias', isOverdue: true },
  { id: 'vence_0_7', label: 'Hoje / Próx. 7 dias', isOverdue: false },
  { id: 'vence_8_30', label: 'A vencer 8–30 dias', isOverdue: false },
  { id: 'vence_31_mais', label: 'A vencer +30 dias', isOverdue: false },
];

function classifyBucket(diasDelta: number): AgingBucketId {
  if (diasDelta <= -91) return 'vencido_90_mais';
  if (diasDelta <= -61) return 'vencido_61_90';
  if (diasDelta <= -31) return 'vencido_31_60';
  if (diasDelta <= -1) return 'vencido_1_30';
  if (diasDelta <= 7) return 'vence_0_7';
  if (diasDelta <= 30) return 'vence_8_30';
  return 'vence_31_mais';
}

function parseUtcDayMs(dateStr: string): number | null {
  const iso = toInputDate(dateStr);
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

export function calcularAgingVencimentos(
  transactions: Transaction[],
  referenceIsoDate?: string
): AgingReportResult {
  const refIso = referenceIsoDate && /^\d{4}-\d{2}-\d{2}$/.test(referenceIsoDate)
    ? referenceIsoDate
    : new Date().toISOString().slice(0, 10);
  const refMs = Date.parse(`${refIso}T00:00:00Z`);
  const MS_PER_DAY = 86_400_000;

  const bucketsMap = new Map<AgingBucketId, AgingBucketSummary>();
  for (const def of BUCKET_DEFS) {
    bucketsMap.set(def.id, {
      id: def.id,
      label: def.label,
      isOverdue: def.isOverdue,
      total: 0,
      quantidade: 0,
      percentual: 0,
      items: [],
    });
  }

  let totalAberto = 0;
  let totalVencido = 0;
  let totalAVencer = 0;
  let quantidadeTotal = 0;

  for (const tx of transactions) {
    // Somente títulos em aberto (não pagos e não transferências)
    if (tx.status === 'PAGO' || Boolean(tx.pagamento)) continue;
    if (String(tx.tipo || '').toUpperCase() === 'TRANSFERENCIA') continue;

    const dueMs = parseUtcDayMs(tx.vencimento);
    if (dueMs === null) continue;

    const valor = round2(Number(tx.valor) || 0);
    if (!Number.isFinite(valor) || valor <= 0) continue;

    const diasDelta = Math.round((dueMs - refMs) / MS_PER_DAY);
    const bucketId = classifyBucket(diasDelta);
    const bucket = bucketsMap.get(bucketId)!;

    bucket.total = round2(bucket.total + valor);
    bucket.quantidade += 1;
    bucket.items.push({ transaction: tx, diasDelta, bucketId, valor });

    totalAberto = round2(totalAberto + valor);
    quantidadeTotal += 1;
    if (diasDelta < 0) totalVencido = round2(totalVencido + valor);
    else totalAVencer = round2(totalAVencer + valor);
  }

  const buckets = BUCKET_DEFS.map((def) => {
    const b = bucketsMap.get(def.id)!;
    b.percentual = totalAberto > 0 ? round2((b.total / totalAberto) * 100) : 0;
    b.items.sort((a, bItem) => a.diasDelta - bItem.diasDelta);
    return b;
  });

  const percentualVencido = totalAberto > 0 ? round2((totalVencido / totalAberto) * 100) : 0;

  return {
    totalAberto,
    totalVencido,
    totalAVencer,
    percentualVencido,
    quantidadeTotal,
    buckets,
  };
}
