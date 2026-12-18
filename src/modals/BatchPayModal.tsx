import React, { useState, useEffect, useRef, useMemo } from 'react';
import { motion } from 'motion/react';
import { CreditCard, Calendar, CheckCircle2, DollarSign, X, AlertCircle, Layers } from 'lucide-react';
import { Bank, Transaction } from '../types';
import { DialogA11y } from '../components/ui/DialogA11y';
import { cn, todayInputDate } from '../lib/utils';

interface BatchPayModalProps {
  transactions: Transaction[];
  banks: Bank[];
  initialDate?: string;
  onClose: () => void;
  onConfirm: (
    items: { id: string; juros: number }[],
    banco: string,
    dataPagamento: string,
    options?: { unificar?: boolean; agruparExtrato?: boolean; descricao?: string }
  ) => Promise<void> | void;
}

const BatchPayModal: React.FC<BatchPayModalProps> = ({
  transactions,
  banks,
  initialDate,
  onClose,
  onConfirm,
}) => {
  const [selectedBank, setSelectedBank] = useState<string | null>(null);
  const [paymentDate, setPaymentDate] = useState(initialDate || todayInputDate());
  const [dateError, setDateError] = useState('');
  const hasMultipleSuppliers = useMemo(() => {
    const uniq = new Set(transactions.map((t) => (t.fornecedor || '').trim().toUpperCase()).filter(Boolean));
    return uniq.size > 1;
  }, [transactions]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [batchMode, setBatchMode] = useState<'agrupar_extrato' | 'separado' | 'unificar'>(() =>
    transactions.length > 1 && hasMultipleSuppliers ? 'agrupar_extrato' : 'separado'
  );
  const [customDesc, setCustomDesc] = useState('');
  const paymentDateRef = useRef<HTMLInputElement | null>(null);

  // Mapa de juros individual por ID da transação
  const [jurosMap, setJurosMap] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    transactions.forEach((tx) => {
      initial[String(tx.id)] = Number(tx.juros || 0);
    });
    return initial;
  });

  useEffect(() => {
    setPaymentDate(initialDate || todayInputDate());
    setDateError('');
    setSelectedBank(null);
    const initial: Record<string, number> = {};
    transactions.forEach((tx) => {
      initial[String(tx.id)] = Number(tx.juros || 0);
    });
    setJurosMap(initial);
  }, [transactions, initialDate]);

  const handleJurosChange = (id: string, valStr: string) => {
    // Permite números e vírgula/ponto
    const normalized = valStr.replace(',', '.');
    const num = parseFloat(normalized);
    setJurosMap((prev) => ({
      ...prev,
      [id]: isNaN(num) || num < 0 ? 0 : Math.round(num * 100) / 100,
    }));
  };

  // Cálculos consolidados
  const { totalPrincipal, totalJuros, totalConsolidado } = useMemo(() => {
    let principal = 0;
    let jurosTotal = 0;

    transactions.forEach((tx) => {
      const idStr = String(tx.id);
      principal += Number(tx.valor) || 0;
      jurosTotal += Number(jurosMap[idStr] || 0);
    });

    return {
      totalPrincipal: principal,
      totalJuros: jurosTotal,
      totalConsolidado: principal + jurosTotal,
    };
  }, [transactions, jurosMap]);

  const defaultUnifiedDesc = useMemo(() => {
    const uniqueSuppliers = [...new Set(transactions.map(t => t.fornecedor).filter(Boolean))];
    const uniqueEmpresas = [...new Set(transactions.map(t => t.empresa).filter(Boolean))];
    if (batchMode === 'agrupar_extrato') {
      const firstDesc = (transactions[0]?.descricao || '').replace(/\s*\(Cód\.\s*\d+\)\s*$/i, '').trim();
      const empSuffix = uniqueEmpresas.length === 1 ? ` - ${uniqueEmpresas[0]}` : '';
      if (firstDesc && firstDesc !== '-') {
        return `${firstDesc}${empSuffix}`;
      }
      return `Pagamento em lote (${transactions.length} lançamentos)${empSuffix}`;
    }
    const supName = uniqueSuppliers.length === 1 ? uniqueSuppliers[0] : (uniqueSuppliers[0] || 'Lote');
    return `Pagamento unificado (${transactions.length} parcelas) - ${supName}`;
  }, [transactions, batchMode]);

  const handleConfirm = async () => {
    if (isSubmitting) return;
    if (selectedBank === null) return;
    const normalizedDate = paymentDateRef.current?.value || paymentDate;
    if (!normalizedDate) {
      setDateError('Informe uma data de pagamento válida.');
      return;
    }

    const items = transactions.map((tx) => ({
      id: String(tx.id),
      juros: Number(jurosMap[String(tx.id)] || 0),
    }));

    // Dois cliques/toques rápidos davam duas baixas no mesmo lote.
    setIsSubmitting(true);
    try {
      await onConfirm(items, selectedBank, normalizedDate, {
        unificar: batchMode === 'unificar' && transactions.length > 1,
        agruparExtrato: batchMode === 'agrupar_extrato' && transactions.length > 1,
        descricao: customDesc.trim() || (batchMode === 'agrupar_extrato' ? defaultUnifiedDesc : undefined),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Pagamento em lote" className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-background/80 backdrop-blur-md overflow-y-auto">
      <DialogA11y onClose={onClose} />
      <motion.div
        initial={{ scale: 0.95, opacity: 0, y: 15 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.95, opacity: 0, y: 15 }}
        className="glass-card p-6 md:p-8 w-full max-w-2xl border border-white/10 shadow-[0_0_50px_rgba(0,0,0,0.6)] my-8 max-h-[90vh] flex flex-col"
      >
        {/* Header */}
        <div className="flex items-start justify-between pb-4 border-b border-white/10 mb-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20">
                <CheckCircle2 size={20} />
              </span>
              <h3 className="text-xl font-bold font-headline text-on-surface">
                Quitação em Lote
              </h3>
            </div>
            <p className="text-xs text-on-surface-variant mt-1">
              Baixa simultânea de <strong className="text-primary font-bold">{transactions.length}</strong> parcela(s) selecionada(s) com ajuste de juros individual.
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-on-surface-variant hover:text-on-surface p-1.5 rounded-lg hover:bg-white/5 transition"
            title="Fechar"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto pr-2 space-y-6">
          {/* Tabela de Parcelas com Juros Individuais */}
          <div>
            <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-wider mb-3">
              Parcelas & Juros por Item
            </label>
            <div className="space-y-3">
              {transactions.map((tx, idx) => {
                const idStr = String(tx.id);
                const itemJuros = jurosMap[idStr] ?? Number(tx.juros || 0);
                const itemTotal = (Number(tx.valor) || 0) + itemJuros;

                return (
                  <div
                    key={tx.id || idx}
                    className="p-3.5 rounded-xl bg-surface/50 border border-white/5 hover:border-white/15 transition flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm text-on-surface truncate">
                          {tx.fornecedor || tx.descricao || 'Lançamento sem descrição'}
                        </span>
                        {tx.empresa && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-white/5 border border-white/10 text-on-surface-variant">
                            {tx.empresa}
                          </span>
                        )}
                        <span className={cn(
                          "px-2 py-0.5 rounded text-[10px] font-bold uppercase",
                          tx.tipo === 'RECEITA' ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" : "bg-red-500/10 text-red-400 border border-red-500/20"
                        )}>
                          {tx.tipo || 'DESPESA'}
                        </span>
                      </div>
                      {tx.descricao && tx.fornecedor && (
                        <p className="text-xs text-on-surface-variant truncate mt-0.5">
                          {tx.descricao}
                        </p>
                      )}
                      <div className="text-[11px] text-on-surface-variant mt-1 flex items-center gap-2">
                        <span>Valor Base: <strong>{(Number(tx.valor) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</strong></span>
                        {tx.vencimento && <span>• Venc: {tx.vencimento}</span>}
                      </div>
                    </div>

                    {/* Juros Input + Total Linha */}
                    <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                      <div>
                        <label className="block text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1 text-right">
                          + Juros (R$)
                        </label>
                        <div className="relative">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={itemJuros === 0 ? '' : itemJuros}
                            placeholder="0,00"
                            onChange={(e) => handleJurosChange(idStr, e.target.value)}
                            className="w-28 bg-surface-variant/30 border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-right outline-none focus:border-primary text-on-surface font-mono"
                          />
                        </div>
                      </div>

                      <div className="text-right min-w-[90px]">
                        <span className="block text-[10px] font-bold uppercase tracking-wider text-on-surface-variant mb-1">
                          Total Item
                        </span>
                        <span className="text-sm font-bold text-primary font-mono block">
                          {itemTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Resumo Consolidado */}
          <div className="p-4 rounded-xl bg-primary/5 border border-primary/20 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="flex items-center gap-6 text-xs text-on-surface-variant">
              <div>
                <span>Principal:</span>{' '}
                <strong className="text-on-surface font-mono">
                  {totalPrincipal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                </strong>
              </div>
              <div>
                <span>Juros Totais:</span>{' '}
                <strong className={cn("font-mono", totalJuros > 0 ? "text-amber-400 font-bold" : "text-on-surface")}>
                  {totalJuros.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                </strong>
              </div>
            </div>
            <div className="text-right flex items-center gap-2">
              <span className="text-xs uppercase font-bold text-on-surface-variant tracking-wider">
                Total a Quitar:
              </span>
              <span className="text-lg font-black text-primary font-mono">
                {totalConsolidado.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
              </span>
            </div>
          </div>

          {/* Modo de exibição no extrato bancário */}
          {transactions.length > 1 && (
            <div className="space-y-2.5">
              <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-wider">
                Como exibir este lote no Extrato do Banco
              </label>

              {/* Opção 1: Agrupar visualmente no extrato mantendo os lançamentos individuais */}
              <div
                className={cn(
                  "p-3.5 rounded-xl border transition cursor-pointer",
                  batchMode === 'agrupar_extrato'
                    ? "bg-emerald-500/10 border-emerald-500/40 shadow-sm shadow-emerald-500/10"
                    : "bg-surface/40 border-white/10 hover:border-white/20"
                )}
                onClick={() => setBatchMode('agrupar_extrato')}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    name="batch-pay-mode"
                    id="mode-agrupar-extrato"
                    checked={batchMode === 'agrupar_extrato'}
                    onChange={() => setBatchMode('agrupar_extrato')}
                    onClick={(e) => e.stopPropagation()}
                    className="mt-0.5 w-4 h-4 accent-emerald-500 cursor-pointer shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <label htmlFor="mode-agrupar-extrato" className="text-xs font-bold text-on-surface cursor-pointer flex flex-wrap items-center gap-1.5">
                      <Layers size={15} className="text-emerald-400" />
                      Agrupar no Extrato do Banco (Mantém histórico individual)
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-black uppercase">
                        Ideal para Folha / Remessa
                      </span>
                    </label>
                    <p className="text-[11px] text-on-surface-variant mt-1 leading-relaxed">
                      No <strong>Extrato do Banco</strong> aparece <strong>1 única saída de {totalConsolidado.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</strong> (igual ao extrato bancário, com botão para abrir e ver os {transactions.length} nomes). Em <strong>Lançamentos, Fornecedores e Relatórios</strong>, os {transactions.length} registros individuais continuam intactos.
                    </p>
                  </div>
                </div>
              </div>

              {/* Opção 2: Separados */}
              <div
                className={cn(
                  "p-3 rounded-xl border transition cursor-pointer",
                  batchMode === 'separado'
                    ? "bg-primary/10 border-primary/40"
                    : "bg-surface/40 border-white/10 hover:border-white/20"
                )}
                onClick={() => setBatchMode('separado')}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    name="batch-pay-mode"
                    id="mode-separado"
                    checked={batchMode === 'separado'}
                    onChange={() => setBatchMode('separado')}
                    onClick={(e) => e.stopPropagation()}
                    className="mt-0.5 w-4 h-4 accent-primary cursor-pointer shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <label htmlFor="mode-separado" className="text-xs font-bold text-on-surface cursor-pointer">
                      Baixar separados (aparece 1 linha por item no extrato do banco)
                    </label>
                  </div>
                </div>
              </div>

              {/* Opção 3: Unificar (mesclar em 1 único registro) */}
              <div
                className={cn(
                  "p-3 rounded-xl border transition cursor-pointer",
                  batchMode === 'unificar'
                    ? "bg-amber-500/10 border-amber-500/40"
                    : "bg-surface/40 border-white/10 hover:border-white/20"
                )}
                onClick={() => setBatchMode('unificar')}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    name="batch-pay-mode"
                    id="mode-unificar"
                    checked={batchMode === 'unificar'}
                    onChange={() => setBatchMode('unificar')}
                    onClick={(e) => e.stopPropagation()}
                    className="mt-0.5 w-4 h-4 accent-amber-500 cursor-pointer shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <label htmlFor="mode-unificar" className="text-xs font-bold text-on-surface cursor-pointer">
                      Mesclar em 1 único lançamento (PIX Único do mesmo fornecedor)
                    </label>
                    <p className="text-[11px] text-on-surface-variant mt-0.5">
                      Substitui as {transactions.length} parcelas por 1 único registro no sistema (ideal para vários boletos do mesmo fornecedor).
                    </p>
                  </div>
                </div>
              </div>

              {(batchMode === 'agrupar_extrato' || batchMode === 'unificar') && (
                <div className="pt-1 space-y-1.5" onClick={(e) => e.stopPropagation()}>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-primary">
                    {batchMode === 'agrupar_extrato'
                      ? 'Nome do Lote no Extrato Bancário:'
                      : 'Descrição do Lançamento Consolidado (Opcional):'}
                  </label>
                  <input
                    type="text"
                    value={customDesc}
                    placeholder={defaultUnifiedDesc}
                    onChange={(e) => setCustomDesc(e.target.value)}
                    className="w-full bg-surface-variant/30 border border-white/15 rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
                  />
                </div>
              )}
            </div>
          )}

          {/* Data do Pagamento */}
          <div>
            <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-wider mb-2 flex items-center gap-1.5">
              <Calendar size={14} className="text-primary" />
              Data do Pagamento
            </label>
            <input
              type="date"
              ref={paymentDateRef}
              value={paymentDate}
              onChange={(e) => {
                setPaymentDate(e.target.value);
                setDateError('');
              }}
              className="w-full bg-surface-variant/20 border border-white/10 rounded-lg px-4 py-2.5 text-sm outline-none focus:border-primary text-on-surface"
            />
            {dateError && (
              <p className="mt-2 text-xs font-bold text-tertiary flex items-center gap-1">
                <AlertCircle size={13} /> {dateError}
              </p>
            )}
          </div>

          {/* Seleção de Banco */}
          <div>
            <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-wider mb-2 flex items-center gap-1.5">
              <CreditCard size={14} className="text-primary" />
              Conta Bancária de Quitação
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-48 overflow-y-auto pr-1">
              <button
                type="button"
                onClick={() => setSelectedBank('')}
                className={cn(
                  "p-3 rounded-lg border text-left transition flex items-center gap-2.5",
                  selectedBank === ''
                    ? "border-primary bg-primary/10 shadow-sm shadow-primary/20"
                    : "border-white/10 hover:border-primary/40 bg-surface/30"
                )}
              >
                <CreditCard size={18} className={selectedBank === '' ? "text-primary" : "text-on-surface-variant"} />
                <span className={cn("text-xs truncate", selectedBank === '' ? "text-primary font-bold" : "text-on-surface")}>
                  Não informado (Dinheiro/Caixa)
                </span>
              </button>

              {banks
                .filter((b) => b.ativo)
                .map((bank) => (
                  <button
                    key={bank.id}
                    type="button"
                    onClick={() => setSelectedBank(bank.nome)}
                    className={cn(
                      "p-3 rounded-lg border text-left transition flex items-center gap-2.5",
                      selectedBank === bank.nome
                        ? "border-primary bg-primary/10 shadow-sm shadow-primary/20"
                        : "border-white/10 hover:border-primary/40 bg-surface/30"
                    )}
                  >
                    <CreditCard
                      size={18}
                      className={selectedBank === bank.nome ? "text-primary" : "text-on-surface-variant"}
                      style={{ color: selectedBank === bank.nome ? undefined : bank.cor }}
                    />
                    <span className={cn("text-xs font-bold truncate", selectedBank === bank.nome ? "text-primary" : "text-on-surface")}>
                      {bank.nome}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex gap-3 pt-6 border-t border-white/10 mt-6 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 px-4 py-3 rounded-lg border border-white/10 text-xs font-black uppercase tracking-widest hover:bg-white/5 transition text-on-surface-variant"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={selectedBank === null || isSubmitting}
            className="flex-1 px-4 py-3 rounded-lg bg-primary text-background text-xs font-black uppercase tracking-widest hover:bg-primary-dark transition shadow-lg shadow-primary/10 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            <CheckCircle2 size={16} />
            {isSubmitting
              ? 'Processando...'
              : batchMode === 'agrupar_extrato'
              ? `Baixar e Agrupar no Extrato (${transactions.length})`
              : batchMode === 'unificar'
              ? `Confirmar Pagamento Unificado (${transactions.length})`
              : `Confirmar Baixa (${transactions.length})`}
          </button>
        </div>
      </motion.div>
    </div>
  );
};

BatchPayModal.displayName = 'BatchPayModal';
export default React.memo(BatchPayModal);
