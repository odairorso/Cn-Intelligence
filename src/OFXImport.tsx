/**
 * OFXImport.tsx
 * Componente de importação de extrato OFX (Open Financial Exchange)
 * 
 * Como usar:
 * 1. Copie este arquivo para src/OFXImport.tsx
 * 2. Siga as instruções de integração no App.tsx abaixo
 */

import React, { useState, useCallback, useRef, useMemo, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Upload,
  FileText,
  Check,
  X,
  AlertCircle,
  ArrowRight,
  Loader2,
  Download,
  RefreshCw,
  CreditCard,
  TrendingUp,
  TrendingDown,
  Info,
} from 'lucide-react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { api, apiAuth } from './api';
import type { Transaction, Supplier, Bank, TransactionStatus } from './types';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface OFXTransaction {
  fitid: string;         // ID único do OFX
  dtposted: string;      // Data da transação (YYYYMMDD ou YYYYMMDDHHMMSS)
  trnamt: number;        // Valor (positivo = crédito, negativo = débito)
  trntype: string;       // DEBIT | CREDIT | INT | DIV | FEE | etc
  memo: string;          // Descrição original do banco
  // Campos preenchidos pelo usuário na revisão:
  fornecedor: string;
  descricao: string;
  empresa: string;
  status: TransactionStatus;
  banco: string;
  tipo: 'DESPESA' | 'RECEITA';
  vencimento: string;    // formato DD/MM/AAAA para a API
  duplicate: boolean;
  selected: boolean;
  // Conciliação bancária inteligente (Fase 2)
  matchedTxId?: string;
  matchedTxLabel?: string;
  reconcile?: boolean;
}

// ---------------------------------------------------------------------------
// OFX Parser (sem dependências externas)
// ---------------------------------------------------------------------------

function parseOFXDate(raw: string): string {
  // Formatos: YYYYMMDDHHMMSS, YYYYMMDD, YYYYMMDD[+-]HH:MM
  const clean = raw.trim().replace(/\[.*\]/, '');
  const year = clean.slice(0, 4);
  const month = clean.slice(4, 6);
  const day = clean.slice(6, 8);
  return `${day}/${month}/${year}`;
}

function getTagValue(content: string, tag: string): string {
  // Suporta tanto SGML (<TAG>value) quanto XML (<TAG>value</TAG>)
  const upper = content.toUpperCase();
  const openTag = `<${tag.toUpperCase()}>`;
  const idx = upper.indexOf(openTag);
  if (idx === -1) return '';
  const start = idx + openTag.length;
  // Procura fechamento explícito ou quebra de linha / próxima tag
  const closeTag = `</${tag.toUpperCase()}>`;
  const closeIdx = upper.indexOf(closeTag, start);
  const nextTagIdx = upper.indexOf('<', start);
  const end = closeIdx !== -1
    ? closeIdx
    : nextTagIdx !== -1 ? nextTagIdx : content.length;
  return content.slice(start, end).trim();
}

export function parseOFX(raw: string): OFXTransaction[] {
  // Normaliza quebras de linha e remove cabeçalho SGML (linhas antes do primeiro <)
  const content = raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const upper = content.toUpperCase();

  // Tenta extrair bloco BANKTRANLIST (com ou sem fechamento)
  let block = content;
  const blockStart = upper.indexOf('<BANKTRANLIST>');
  if (blockStart !== -1) {
    const blockEnd = upper.indexOf('</BANKTRANLIST>');
    block = blockEnd !== -1
      ? content.slice(blockStart, blockEnd)
      : content.slice(blockStart); // sem fechamento — pega até o fim
  }

  // Divide por <STMTTRN> — suporta SGML (sem fechamento) e XML (com </STMTTRN>)
  // Estratégia: split em qualquer <STMTTRN> e pega o conteúdo até o próximo <STMTTRN> ou fim
  const parts = block.split(/<STMTTRN>/i);
  // parts[0] é o que vem antes do primeiro <STMTTRN>, ignorar
  const rawTxs = parts.slice(1).map(p => {
    // Remove tudo a partir de </STMTTRN> se existir
    const closeIdx = p.toUpperCase().indexOf('</STMTTRN>');
    return closeIdx !== -1 ? p.slice(0, closeIdx) : p;
  });

  if (rawTxs.length === 0) return [];

  return rawTxs.map((txRaw) => {
    const fitid = getTagValue(txRaw, 'FITID') || `ofx_${Math.random().toString(36).slice(2)}`;
    const dtraw = getTagValue(txRaw, 'DTPOSTED') || getTagValue(txRaw, 'DTTRADE') || '';
    const amtRaw = getTagValue(txRaw, 'TRNAMT') || '0';
    const trntype = getTagValue(txRaw, 'TRNTYPE') || 'OTHER';
    const memo = getTagValue(txRaw, 'MEMO') || getTagValue(txRaw, 'NAME') || 'Sem descrição';

    // Limpa valor: remove espaços, trata corretamente formatos brasileiros e internacionais
    let amtClean = amtRaw.replace(/\s/g, '');
    if (amtClean.includes(',') && amtClean.includes('.')) {
      amtClean = amtClean.replace(/\./g, '').replace(',', '.');
    } else if (amtClean.includes(',')) {
      amtClean = amtClean.replace(',', '.');
    }
    const trnamt = parseFloat(amtClean) || 0;
    const dtposted = dtraw ? parseOFXDate(dtraw) : '';

    const isCredit = trnamt > 0 || trntype === 'CREDIT' || trntype === 'INT' || trntype === 'DIV';

    return {
      fitid,
      dtposted,
      trnamt,
      trntype,
      memo,
      fornecedor: memo.slice(0, 60),
      descricao: memo,
      empresa: 'CN',
      // Item 6: movimento de extrato é dinheiro que JÁ saiu/entrou — nascer
      // PENDENTE inflava "A Pagar"/Vencidos e ficava fora do Saldo Realizado.
      status: 'PAGO' as TransactionStatus,
      banco: '',
      tipo: isCredit ? 'RECEITA' : 'DESPESA',
      vencimento: dtposted,
      duplicate: false,
      selected: true,
    };
  });
}

// ---------------------------------------------------------------------------
// Funções puras de importação/dedup — testadas em tests/ofx-fixes.test.js
// ---------------------------------------------------------------------------

function normalizeSupplierName(v: string): string {
  return String(v || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Payload de um movimento do extrato (item 6): nasce PAGO com a data do
 * extrato como pagamento — o dinheiro já movimentou. Se o usuário escolher
 * PENDENTE/VENCIDO na revisão (o movimento corresponde a um título em
 * aberto), não grava data de pagamento.
 */
export function buildOfxImportPayload(row: OFXTransaction, uid: string): Omit<Transaction, 'id'> {
  const dataMovimento = row.dtposted || row.vencimento;
  return {
    uid,
    fornecedor: row.fornecedor,
    descricao: `${row.descricao} [OFX:${row.fitid}]`,
    empresa: row.empresa,
    vencimento: row.vencimento || row.dtposted,
    pagamento: row.status === 'PAGO' ? dataMovimento : null,
    valor: Math.abs(row.trnamt),
    status: row.status,
    banco: row.banco || null,
    tipo: row.tipo,
  };
}

export interface OfxDedupIndex {
  fitidSet: Set<string>;
  pagamentoMap: Map<string, Array<{ fornecedor: string }>>;
  loteKeySet: Set<string>;
}

/**
 * Índice de dedup a partir do histórico completo (itens 6b/27):
 * - FITID extraído da descrição ([OFX:...]) é a prova identitária do movimento;
 * - valor|pagamento|tipo só indexa TÍTULO JÁ BAIXADO (PAGO com data de
 *   pagamento): PENDENTE/VENCIDO é dívida em aberto e não pode engolir o
 *   débito do extrato; PAGO sem data de pagamento não é verificável;
 * - loteKeySet soma lançamentos agrupados pelo mesmo lote_pagamento_id
 *   (ex.: folha/férias agrupadas) para evitar duplicidade com o débito único do OFX.
 */
export function buildOfxDedupIndex(transactions: Transaction[]): OfxDedupIndex {
  const fitidSet = new Set<string>();
  const pagamentoMap = new Map<string, Array<{ fornecedor: string }>>();
  const loteTotals = new Map<string, { cents: number; pagamento: string; tipo: string; count: number }>();

  for (const tx of transactions) {
    const fitidMatch = tx.descricao?.match(/\[OFX:(.*?)\]/);
    if (fitidMatch) fitidSet.add(fitidMatch[1]);

    if (tx.status !== 'PAGO' || !tx.pagamento) continue;

    const txValue = Number(tx.valor) + Number(tx.juros || 0);
    const tipo = tx.tipo || 'DESPESA';
    // Chave inclui o tipo para não confundir RECEITA vs DESPESA de mesmo valor
    const key = `${txValue.toFixed(2)}|${tx.pagamento}|${tipo}`;
    if (!pagamentoMap.has(key)) pagamentoMap.set(key, []);
    pagamentoMap.get(key)!.push({ fornecedor: tx.fornecedor });

    const loteId = tx.lote_pagamento_id ? String(tx.lote_pagamento_id).trim() : '';
    if (loteId) {
      const curr = loteTotals.get(loteId) || { cents: 0, pagamento: tx.pagamento, tipo, count: 0 };
      curr.cents += Math.round(Math.abs(txValue) * 100);
      curr.count += 1;
      loteTotals.set(loteId, curr);
    }
  }

  const loteKeySet = new Set<string>();
  for (const info of loteTotals.values()) {
    if (info.count >= 2 && info.cents > 0) {
      loteKeySet.add(`${(info.cents / 100).toFixed(2)}|${info.pagamento}|${info.tipo}`);
    }
  }

  return { fitidSet, pagamentoMap, loteKeySet };
}

export function isOfxDuplicateRow(row: OFXTransaction, index: OfxDedupIndex): boolean {
  if (index.fitidSet.has(row.fitid)) return true;

  const rowKey = `${Math.abs(row.trnamt).toFixed(2)}|${row.dtposted}|${row.tipo || 'DESPESA'}`;
  if (index.loteKeySet?.has(rowKey)) return true;

  const candidates = index.pagamentoMap.get(rowKey);
  if (!candidates) return false;

  const rowNorm = normalizeSupplierName(row.fornecedor);
  for (const tx of candidates) {
    const txNorm = normalizeSupplierName(tx.fornecedor);
    if (txNorm === rowNorm) return true;
    // Nome parcial (contido, ≥5 caracteres) desambigua pagamento do extrato
    if (txNorm.length >= 5 && rowNorm.includes(txNorm)) return true;
    if (rowNorm.length >= 5 && txNorm.includes(rowNorm)) return true;
  }
  return false;
}

function parseBrOrIsoToUtcMs(raw?: string): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const ms = Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) {
    const ms = Date.parse(`${m[3]}-${m[2]}-${m[1]}T00:00:00Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Conciliação Bancária Inteligente (Fase 2):
 * Encontra um título em aberto (PENDENTE/VENCIDO) correspondente ao movimento OFX
 * pelo mesmo tipo, valor (tolerância R$ 0,01) e proximidade de data (até 7 dias)
 * ou semelhança do fornecedor.
 */
export function findOfxPendingMatch(
  row: OFXTransaction,
  transactions: Transaction[],
  usedIds: Set<string>
): Transaction | null {
  const rowAmt = Math.abs(Number(row.trnamt) || 0);
  if (rowAmt <= 0) return null;
  const rowMs = parseBrOrIsoToUtcMs(row.dtposted || row.vencimento);
  const rowNorm = normalizeSupplierName(row.fornecedor || row.memo);
  const MS_PER_DAY = 86_400_000;

  let best: { tx: Transaction; score: number } | null = null;

  for (const tx of transactions) {
    if (!tx.id || usedIds.has(String(tx.id))) continue;
    if (tx.status === 'PAGO' || Boolean(tx.pagamento)) continue;
    if (String(tx.tipo || 'DESPESA').toUpperCase() !== row.tipo) continue;

    const txAmt = Math.abs(Number(tx.valor) || 0);
    if (Math.abs(txAmt - rowAmt) > 0.01) continue;

    const txMs = parseBrOrIsoToUtcMs(tx.vencimento);
    const diffDays = rowMs !== null && txMs !== null
      ? Math.abs(Math.round((rowMs - txMs) / MS_PER_DAY))
      : 999;

    const txNorm = normalizeSupplierName(tx.fornecedor);
    const nameMatch =
      (txNorm.length >= 4 && rowNorm.includes(txNorm)) ||
      (rowNorm.length >= 4 && txNorm.includes(rowNorm));

    // Aceita se data estiver dentro de ±7 dias OU se nome bater e data dentro de ±30 dias
    if (diffDays > 7 && !(nameMatch && diffDays <= 30)) continue;

    const score = (nameMatch ? 100 : 0) + Math.max(0, 30 - diffDays);
    if (!best || score > best.score) {
      best = { tx, score };
    }
  }

  return best ? best.tx : null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const fmt = (v: number) =>
  Math.abs(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 });

const EMPRESAS = ['CN', 'FACEMS', 'LAB', 'CEI', 'UNOPAR'];

// ---------------------------------------------------------------------------
// Main Component
// ---------------------------------------------------------------------------

interface OFXImportProps {
  transactions: Transaction[];   // existentes, para detectar duplicatas
  suppliers: Supplier[];
  banks: Bank[];
  onSuccess: () => void;
  showNotification: (msg: string, type: 'success' | 'error' | 'info') => void;
  fetchTransactions: (
    append?: boolean,
    year?: string,
    month?: string,
    search?: string,
    tipo?: string,
    options?: { limit?: number }
  ) => void;
}

export const OFXImportTab: React.FC<OFXImportProps> = ({
  transactions,
  suppliers,
  banks,
  onSuccess,
  showNotification,
  fetchTransactions,
}) => {
  const [ofxRows, setOfxRows] = useState<OFXTransaction[]>([]);
  const [loading, setLoading] = useState(false);
  const [fileName, setFileName] = useState('');
  const [step, setStep] = useState<'upload' | 'review' | 'done'>('upload');
  const [importCount, setImportCount] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const [activeSearchIdx, setActiveSearchIdx] = useState(-1);
  const [searchTerm, setSearchTerm] = useState('');

  // Busca o histórico COMPLETO no mount (item 6b): com o limit padrão (100) o
  // dedup via FITID só via os lançamentos mais recentes e reimportar um
  // extrato antigo duplicava tudo.
  useEffect(() => {
    fetchTransactions(false, 'TODOS', undefined, undefined, undefined, { limit: 5000 });
  }, [fetchTransactions]);

  // Índice de dedup — funções puras testadas em tests/ofx-fixes.test.js
  const dedupIndex = useMemo(() => buildOfxDedupIndex(transactions), [transactions]);

  // ── Detect duplicates ──────────────────────────────────────────────────
  const isDuplicate = useCallback(
    (row: OFXTransaction) => isOfxDuplicateRow(row, dedupIndex),
    [dedupIndex]
  );

  // Re-avaliar duplicatas dinamicamente caso a lista de transações atualize no fundo (resolve a race condition)
  useEffect(() => {
    if (ofxRows.length > 0) {
      setOfxRows((prev) =>
        prev.map((row) => {
          const dup = isDuplicate(row);
          if (row.duplicate === dup) return row; // Evita re-renders desnecessários
          return {
            ...row,
            duplicate: dup,
            selected: dup ? false : row.selected,
          };
        })
      );
    }
  }, [isDuplicate]); // isDuplicate muda quando fitidSet ou valueDateMap mudam

  // ── File handler ───────────────────────────────────────────────────────
  const handleFile = useCallback(
    async (file: File) => {
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.ofx') &&
        !file.name.toLowerCase().endsWith('.qfx') &&
        !file.name.toLowerCase().endsWith('.ofc')) {
        showNotification('Selecione um arquivo OFX, QFX ou OFC válido.', 'error');
        return;
      }

      setLoading(true);
      setFileName(file.name);

      try {
        const text = await file.text();
        const parsed = parseOFX(text);

        if (!parsed.length) {
          showNotification('Nenhuma transação encontrada no arquivo OFX.', 'error');
          setLoading(false);
          return;
        }

        const usedMatchIds = new Set<string>();
        const withDuplicates = parsed.map((row) => {
          const dup = isDuplicate(row);
          const match = !dup ? findOfxPendingMatch(row, transactions, usedMatchIds) : null;
          if (match?.id) usedMatchIds.add(String(match.id));
          return {
            ...row,
            fornecedor: match?.fornecedor || row.fornecedor,
            empresa: match?.empresa || row.empresa,
            duplicate: dup,
            selected: !dup,   // Pré-seleciona apenas os não-duplicados
            matchedTxId: match?.id ? String(match.id) : undefined,
            matchedTxLabel: match ? `${match.fornecedor} • Venc ${match.vencimento}` : undefined,
            reconcile: Boolean(match),
          };
        });

        setOfxRows(withDuplicates);
        setStep('review');
        const matchedCount = withDuplicates.filter((r) => r.reconcile).length;
        showNotification(
          `${parsed.length} transação(ões) lida(s)${matchedCount > 0 ? ` — ${matchedCount} correspondência(s) para conciliação automática` : ''}.`,
          'success'
        );
      } catch (err) {
        console.error(err);
        showNotification('Erro ao processar o arquivo OFX.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [isDuplicate, showNotification]
  );

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) handleFile(f);
    e.target.value = '';
  };

  // ── Drag & Drop ────────────────────────────────────────────────────────
  const [dragging, setDragging] = useState(false);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  };

  // ── Row edit helpers ───────────────────────────────────────────────────
  const updateRow = (idx: number, patch: Partial<OFXTransaction>) =>
    setOfxRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));

  const toggleSelect = (idx: number) =>
    updateRow(idx, { selected: !ofxRows[idx].selected });

  const toggleAll = () => {
    const allSelected = ofxRows.filter((r) => !r.duplicate).every((r) => r.selected);
    setOfxRows((prev) =>
      prev.map((r) => (r.duplicate ? r : { ...r, selected: !allSelected }))
    );
  };

  // ── Confirm import ─────────────────────────────────────────────────────
  const handleConfirm = async () => {
    const toImport = ofxRows.filter((r) => r.selected && !r.duplicate);
    if (!toImport.length) {
      showNotification('Nenhuma transação selecionada para importar.', 'info');
      return;
    }

    setLoading(true);
    try {
      const toReconcile = toImport.filter((r) => r.reconcile && r.matchedTxId);
      const toCreate = toImport.filter((r) => !(r.reconcile && r.matchedTxId));

      let reconciledCount = 0;
      for (const row of toReconcile) {
        const dataMovimento = row.dtposted || row.vencimento;
        await api.updateTransaction(row.matchedTxId!, {
          status: 'PAGO',
          pagamento: dataMovimento,
          banco: row.banco || undefined,
          conciliado_ofx: true,
          ofx_fitid: row.fitid,
          descricao: `${row.descricao} [OFX:${row.fitid}]`,
        });
        reconciledCount += 1;
      }

      if (toCreate.length > 0) {
        const txList = toCreate.map((row) => ({
          ...buildOfxImportPayload(row, apiAuth.getUid() || ''),
          conciliado_ofx: true,
          ofx_fitid: row.fitid,
        }));

        if (txList.length === 1) {
          await api.createTransaction(txList[0]);
        } else {
          await api.createTransactionsBatch(txList as any);
        }
      }

      const totalProcessed = reconciledCount + toCreate.length;
      setImportCount(totalProcessed);
      setStep('done');
      onSuccess();
      showNotification(
        `${toCreate.length} lançado(s) e ${reconciledCount} conciliado(s) com sucesso!`,
        'success'
      );
    } catch (err: any) {
      console.error(err);
      const isDuplicate = err.message && (
        err.message.includes('Boleto já lançado') ||
        err.message.includes('Lançamento duplicado')
      );
      const msg = isDuplicate
        ? 'Este boleto já foi lançado no sistema.'
        : 'Erro ao importar lançamentos. Tente novamente.';
      showNotification(msg, isDuplicate ? 'info' : 'error');
    } finally {
      setLoading(false);
    }
  };

  const reset = () => {
    setOfxRows([]);
    setFileName('');
    setStep('upload');
    setImportCount(0);
  };

  // ── Counters ───────────────────────────────────────────────────────────
  const totalRows = ofxRows.length;
  const dupRows = ofxRows.filter((r) => r.duplicate).length;
  const selectedRows = ofxRows.filter((r) => r.selected && !r.duplicate).length;
  const creditSum = ofxRows.filter((r) => r.selected && r.trnamt > 0).reduce((s, r) => s + r.trnamt, 0);
  const debitSum = ofxRows.filter((r) => r.selected && r.trnamt < 0).reduce((s, r) => s + Math.abs(r.trnamt), 0);

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="space-y-6 pb-12">
      {/* Page Title */}
      <div>
        <h2 className="text-2xl font-black font-headline premium-gradient-text tracking-tighter">
          Importar Extrato OFX
        </h2>
        <p className="text-xs text-on-surface-variant/60 uppercase tracking-widest mt-1">
          Importe extratos bancários no formato OFX / QFX e lance direto no sistema
        </p>
      </div>

      <AnimatePresence mode="wait">

        {/* ─── Step: Upload ─────────────────────────────────────────────── */}
        {step === 'upload' && (
          <motion.div
            key="upload"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="space-y-6"
          >
            {/* Drop zone */}
            <div
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              onClick={() => fileRef.current?.click()}
              className={cn(
                'glass-card border-2 border-dashed rounded-xl p-16 flex flex-col items-center justify-center gap-4 cursor-pointer transition duration-200',
                dragging
                  ? 'border-primary bg-primary/5 scale-[1.01]'
                  : 'border-white/10 hover:border-primary/50 hover:bg-primary/5'
              )}
            >
              {loading ? (
                <Loader2 size={48} className="text-primary animate-spin" />
              ) : (
                <div className="w-20 h-20 rounded-2xl bg-primary/10 flex items-center justify-center border border-primary/20">
                  <Upload size={36} className="text-primary" />
                </div>
              )}
              <div className="text-center">
                <p className="text-lg font-bold text-on-surface">
                  {loading ? 'Processando extrato...' : 'Arraste o arquivo OFX aqui'}
                </p>
                <p className="text-sm text-on-surface-variant/60 mt-1">
                  ou clique para selecionar. Aceita .ofx, .qfx, .ofc
                </p>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept=".ofx,.qfx,.ofc"
                className="hidden"
                onChange={onFileChange}
              />
            </div>

            {/* Info boxes */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                {
                  icon: <FileText size={20} className="text-primary" />,
                  title: 'O que é OFX?',
                  desc: 'Formato padrão de extrato bancário eletrônico. A maioria dos bancos disponibiliza no internet banking.',
                },
                {
                  icon: <Check size={20} className="text-primary" />,
                  title: 'Revisão antes de importar',
                  desc: 'Você pode revisar, editar empresa, status e fornecedor de cada transação antes de confirmar.',
                },
                {
                  icon: <AlertCircle size={20} className="text-secondary" />,
                  title: 'Detecção de duplicatas',
                  desc: 'Transações já existentes no sistema são identificadas automaticamente e ficam desabilitadas.',
                },
              ].map((item, i) => (
                <div key={i} className="glass-card p-5 flex gap-4 items-start">
                  <div className="w-10 h-10 rounded-lg bg-white/5 flex items-center justify-center flex-shrink-0">
                    {item.icon}
                  </div>
                  <div>
                    <p className="text-sm font-bold text-on-surface">{item.title}</p>
                    <p className="text-xs text-on-surface-variant/60 mt-1 leading-relaxed">{item.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        )}

        {/* ─── Step: Review ─────────────────────────────────────────────── */}
        {step === 'review' && (
          <motion.div
            key="review"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="space-y-4"
          >
            {/* Summary bar */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {[
                { label: 'Total no arquivo', value: totalRows, color: 'text-on-surface' },
                { label: 'Duplicatas', value: dupRows, color: 'text-secondary' },
                { label: 'Selecionados', value: selectedRows, color: 'text-primary' },
                { label: 'Créditos', value: fmt(creditSum), color: 'text-primary', sub: `Débitos: ${fmt(debitSum)}` },
              ].map((s, i) => (
                <div key={i} className="glass-card p-4">
                  <p className="text-[10px] font-black uppercase tracking-widest text-on-surface-variant/50 mb-1">{s.label}</p>
                  <p className={cn('text-xl font-black font-headline', s.color)}>{s.value}</p>
                  {s.sub && <p className="text-[10px] text-tertiary mt-0.5">{s.sub}</p>}
                </div>
              ))}
            </div>

            {/* File info + action buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 bg-primary/10 rounded-lg flex items-center justify-center">
                  <FileText size={16} className="text-primary" />
                </div>
                <span className="text-sm font-bold text-on-surface-variant">{fileName}</span>
              </div>
              <div className="flex gap-3">
                <button
                  onClick={reset}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-bold text-on-surface-variant hover:bg-white/5 border border-white/10 transition"
                >
                  <RefreshCw size={14} /> Trocar arquivo
                </button>
                <button
                  onClick={handleConfirm}
                  disabled={loading || selectedRows === 0}
                  className={cn(
                    'flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-black uppercase tracking-widest transition',
                    selectedRows > 0 && !loading
                      ? 'bg-primary text-background hover:bg-primary/80'
                      : 'bg-white/10 text-on-surface-variant cursor-not-allowed'
                  )}
                >
                  {loading ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <ArrowRight size={14} />
                  )}
                  {loading ? 'Importando...' : `Importar ${selectedRows} lançamento(s)`}
                </button>
              </div>
            </div>

            {/* Table header */}
            <div className="glass-card overflow-hidden">
              <div className="px-4 py-3 border-b border-white/5 flex items-center gap-3">
                <button
                  onClick={toggleAll}
                  className="w-5 h-5 rounded border border-white/20 flex items-center justify-center hover:border-primary transition flex-shrink-0"
                >
                  {ofxRows.filter((r) => !r.duplicate).every((r) => r.selected) && (
                    <Check size={12} className="text-primary" />
                  )}
                </button>
                <span className="text-[10px] font-black uppercase tracking-widest text-on-surface-variant/40">
                  Selecionar todos
                </span>
              </div>

              <div className="divide-y divide-white/5 max-h-[60vh] overflow-y-auto">
                {ofxRows.map((row, idx) => (
                  <div
                    key={row.fitid}
                    className={cn(
                      'p-4 transition',
                      row.duplicate
                        ? 'opacity-40'
                        : row.selected
                          ? 'bg-primary/5 hover:bg-primary/8'
                          : 'hover:bg-white/5'
                    )}
                  >
                    {/* Row top */}
                    <div className="flex items-start gap-3">
                      {/* Checkbox */}
                      <button
                        disabled={row.duplicate}
                        onClick={() => toggleSelect(idx)}
                        className={cn(
                          'mt-1 w-5 h-5 rounded border flex items-center justify-center flex-shrink-0 transition',
                          row.duplicate
                            ? 'border-white/10 cursor-not-allowed'
                            : row.selected
                              ? 'border-primary bg-primary/20'
                              : 'border-white/20 hover:border-primary'
                        )}
                      >
                        {row.selected && !row.duplicate && <Check size={12} className="text-primary" />}
                      </button>

                      {/* Icon */}
                      <div
                        className={cn(
                          'w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0',
                          row.trnamt > 0 ? 'bg-primary/10' : 'bg-tertiary/10'
                        )}
                      >
                        {row.trnamt > 0 ? (
                          <TrendingUp size={16} className="text-primary" />
                        ) : (
                          <TrendingDown size={16} className="text-tertiary" />
                        )}
                      </div>

                      {/* Editable fields */}
                      <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-2 min-w-0">
                        {/* Date (read-only) */}
                        <div className="md:col-span-2">
                          <p className="text-[11px] font-bold uppercase text-on-surface-variant/50 mb-1">Data</p>
                          <p className="text-xs font-bold text-on-surface">{row.dtposted}</p>
                        </div>

                        {/* Fornecedor */}
                        <div className="md:col-span-3">
                          <p className="text-[11px] font-bold uppercase text-on-surface-variant/50 mb-1">Fornecedor / Sacado</p>
                          <div className="relative">
                            <input
                              value={row.fornecedor}
                              onChange={(e) => {
                                updateRow(idx, { fornecedor: e.target.value });
                                setActiveSearchIdx(idx);
                                setSearchTerm(e.target.value);
                              }}
                              onFocus={() => { setActiveSearchIdx(idx); setSearchTerm(row.fornecedor); }}
                              placeholder="Digite para buscar fornecedor..."
                              className="w-full bg-surface-variant/30 border border-white/10 rounded-lg px-2 py-1.5 text-xs outline-none focus:border-primary"
                              disabled={row.duplicate}
                            />
                            {activeSearchIdx === idx && searchTerm && (
                              <div
                                className="absolute z-50 top-full left-0 right-0 mt-1 bg-[#1e1e2e] border border-white/10 rounded-lg shadow-2xl max-h-40 overflow-y-auto"
                                onMouseDown={(e) => e.preventDefault()}
                              >
                                {suppliers
                                  .filter(s => normalizeSupplierName(s.nome).includes(normalizeSupplierName(searchTerm)))
                                  .slice(0, 8)
                                  .map(s => (
                                    <button
                                      type="button"
                                      key={s.id || s.nome}
                                      className="w-full text-left px-3 py-2 text-xs hover:bg-primary/20 hover:text-primary transition-colors truncate"
                                      onMouseDown={(e) => {
                                        e.preventDefault();
                                        updateRow(idx, { fornecedor: s.nome });
                                        setActiveSearchIdx(-1);
                                        setSearchTerm('');
                                      }}
                                    >
                                      {s.nome}
                                    </button>
                                  ))}
                                {suppliers.filter(s => normalizeSupplierName(s.nome).includes(normalizeSupplierName(searchTerm))).length === 0 && (
                                  <p className="px-3 py-2 text-xs text-on-surface-variant italic">Nenhum fornecedor encontrado</p>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Descrição */}
                        <div className="md:col-span-3">
                          <p className="text-[11px] font-bold uppercase text-on-surface-variant/50 mb-1">Descrição</p>
                          <input
                            value={row.descricao}
                            onChange={(e) => updateRow(idx, { descricao: e.target.value })}
                            className="w-full bg-surface-variant/30 border border-white/10 rounded-lg px-2 py-1.5 text-xs outline-none focus:border-primary"
                            disabled={row.duplicate}
                          />
                        </div>

                        {/* Empresa */}
                        <div className="md:col-span-2">
                          <p className="text-[11px] font-bold uppercase text-on-surface-variant/50 mb-1">Empresa</p>
                          <select
                            value={row.empresa}
                            onChange={(e) => updateRow(idx, { empresa: e.target.value })}
                            className="w-full bg-surface-variant/30 border border-white/10 rounded-lg px-2 py-1.5 text-xs outline-none focus:border-primary text-on-surface"
                            style={{ backgroundColor: '#1e1e2e', color: '#e0e0e0' }}
                            disabled={row.duplicate}
                          >
                            {EMPRESAS.map((emp) => (
                              <option key={emp} value={emp} style={{ backgroundColor: '#1e1e2e' }}>
                                {emp}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Status */}
                        <div className="md:col-span-2">
                          <p className="text-[11px] font-bold uppercase text-on-surface-variant/50 mb-1">Status</p>
                          <select
                            value={row.status}
                            onChange={(e) => updateRow(idx, { status: e.target.value as TransactionStatus })}
                            className="w-full bg-surface-variant/30 border border-white/10 rounded-lg px-2 py-1.5 text-xs outline-none focus:border-primary text-on-surface"
                            style={{ backgroundColor: '#1e1e2e', color: '#e0e0e0' }}
                            disabled={row.duplicate}
                          >
                            <option value="PENDENTE" style={{ backgroundColor: '#1e1e2e' }}>PENDENTE</option>
                            <option value="PAGO" style={{ backgroundColor: '#1e1e2e' }}>PAGO</option>
                            <option value="VENCIDO" style={{ backgroundColor: '#1e1e2e' }}>VENCIDO</option>
                          </select>
                        </div>
                      </div>

                      {/* Value + badges */}
                      <div className="flex flex-col items-end gap-1.5 flex-shrink-0 min-w-[100px]">
                        <span
                          className={cn(
                            'text-sm font-black font-headline',
                            row.trnamt > 0 ? 'text-primary' : 'text-tertiary'
                          )}
                        >
                          {row.trnamt > 0 ? '+' : '-'}{fmt(row.trnamt)}
                        </span>
                        {row.duplicate && (
                          <span className="text-[11px] font-black uppercase px-2 py-0.5 rounded bg-secondary/10 text-secondary border border-secondary/30">
                            Duplicado
                          </span>
                        )}
                        {!row.duplicate && row.matchedTxId && (
                          <button
                            type="button"
                            onClick={() => updateRow(idx, { reconcile: !row.reconcile })}
                            title={row.matchedTxLabel || 'Título pendente correspondente'}
                            className={cn(
                              'text-[10px] font-bold px-2 py-0.5 rounded border transition text-right max-w-[160px] truncate',
                              row.reconcile
                                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40'
                                : 'bg-white/5 text-on-surface-variant border-white/15 line-through'
                            )}
                          >
                            {row.reconcile ? `Conciliar: ${row.matchedTxLabel}` : 'Criar novo (não conciliar)'}
                          </button>
                        )}
                        {/* Banco */}
                        <select
                          value={row.banco}
                          onChange={(e) => updateRow(idx, { banco: e.target.value })}
                          className="w-full bg-surface-variant/20 border border-white/5 rounded px-1.5 py-1 text-[10px] outline-none focus:border-primary text-on-surface-variant"
                          style={{ backgroundColor: '#1e1e2e', color: '#e0e0e0' }}
                          disabled={row.duplicate}
                        >
                          <option value="" style={{ backgroundColor: '#1e1e2e' }}>Banco...</option>
                          {banks.map((b) => (
                            <option key={b.id} value={b.nome} style={{ backgroundColor: '#1e1e2e' }}>
                              {b.nome}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <datalist id="ofx-supplier-suggestions">
              {suppliers.map((s) => (
                <option key={s.id || s.nome} value={s.nome} />
              ))}
            </datalist>
          </motion.div>
        )}

        {/* ─── Step: Done ───────────────────────────────────────────────── */}
        {step === 'done' && (
          <motion.div
            key="done"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            className="flex flex-col items-center justify-center py-24 gap-6"
          >
            <div className="w-24 h-24 rounded-full bg-primary/20 flex items-center justify-center border border-primary/30">
              <Check size={48} className="text-primary" />
            </div>
            <div className="text-center">
              <h3 className="text-3xl font-black font-headline premium-gradient-text">
                Importação concluída!
              </h3>
              <p className="text-on-surface-variant/60 mt-2 text-sm">
                {importCount} lançamento(s) adicionado(s) ao sistema com sucesso.
              </p>
            </div>
            <button
              onClick={reset}
              className="flex items-center gap-2 px-6 py-3 rounded-xl bg-primary text-background font-black uppercase tracking-widest text-sm hover:bg-primary/80 transition"
            >
              <Upload size={16} /> Importar outro extrato
            </button>
          </motion.div>
        )}

      </AnimatePresence>
    </div>
  );
};

export default OFXImportTab;

/**
 * ════════════════════════════════════════════════════════════
 * INSTRUÇÕES DE INTEGRAÇÃO NO App.tsx
 * ════════════════════════════════════════════════════════════
 *
 * 1. IMPORT (no topo do App.tsx, junto com os outros imports):
 *
 *    import { OFXImportTab } from './OFXImport';
 *
 * 2. TIPO Tab (linha ~173):
 *    Adicione 'extrato' ao union type:
 *
 *    type Tab = 'dashboard' | 'lancamentos' | 'fornecedores' | 'relatorios'
 *             | 'receitas' | 'bancos' | 'extrato' | 'configuracoes';
 *
 * 3. BOTÃO NO MENU DESKTOP (dentro do <nav className="hidden lg:flex...">):
 *    Cole após o botão de "Bancos":
 *
 *    <button
 *      onClick={() => setActiveTab('extrato')}
 *      className={cn("transition duration-200 font-medium text-sm",
 *        activeTab === 'extrato' ? "text-primary border-b-2 border-primary pb-1"
 *                                : "text-on-surface-variant hover:text-white")}
 *    >
 *      Extrato OFX
 *    </button>
 *
 * 4. BOTÃO NO MENU MOBILE (dentro do <nav className="lg:hidden fixed...">):
 *    Cole após o ícone de Bancos:
 *
 *    <button
 *      onClick={() => setActiveTab('extrato')}
 *      className={cn("flex flex-col items-center gap-1 transition",
 *        activeTab === 'extrato' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
 *    >
 *      <Download size={22} strokeWidth={activeTab === 'extrato' ? 3 : 2} />
 *      <span className="text-[11px] font-black uppercase tracking-tighter">OFX</span>
 *    </button>
 *
 *    (Adicione Download ao import do lucide-react se ainda não tiver)
 *
 * 5. RENDERIZAÇÃO DA ABA (dentro do bloco de switch/ternários de abas):
 *    Procure onde está o bloco que renderiza cada aba (ex: activeTab === 'bancos' && ...)
 *    e adicione:
 *
 *    {activeTab === 'extrato' && (
 *      <OFXImportTab
 *        transactions={transactions}
 *        suppliers={suppliers}
 *        banks={banks}
 *        onSuccess={() => { fetchTransactions(); }}
 *        showNotification={showNotification}
 *      />
 *    )}
 *
 * ════════════════════════════════════════════════════════════
 */
