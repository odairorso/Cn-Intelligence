import React, { useState, useEffect } from 'react';
import { CreditCard, Edit, Trash2, Plus, X, Loader2, Layers, ChevronDown, ChevronUp } from 'lucide-react';
import type { Bank, Transaction } from '../types';
import { api } from '../api';
import { cn, toInputDate } from '../lib/utils';
import { groupBankExtractRows } from '../lib/bankExtractGroups';

interface BancosTabProps {
  banks: Bank[];
  transactions: Transaction[]; // Mantido para compatibilidade de tipos
  setShowNewBankModal: (show: boolean) => void;
  setEditingBank: (bank: Bank) => void;
  deleteBank: (id: string) => void;
  onEditTransaction?: (tx: Transaction) => void;
}

const BancosTab = React.memo(({ banks, transactions, setShowNewBankModal, setEditingBank, deleteBank, onEditTransaction }: BancosTabProps) => {
  const [selectedBankForExtract, setSelectedBankForExtract] = useState<Bank | null>(null);
  const [extractFilter, setExtractFilter] = useState<'PAGO' | 'TODOS'>('PAGO');
  const [extractMonth, setExtractMonth] = useState<string>(() => String(new Date().getMonth() + 1).padStart(2, '0'));
  const [extractYear, setExtractYear] = useState<string>(() => String(new Date().getFullYear()));
  const [extractDay, setExtractDay] = useState<string>('TODOS');
  const [extractSortOrder, setExtractSortOrder] = useState<'DATA_ASC' | 'DATA_DESC' | 'LANCAMENTO_DESC' | 'LANCAMENTO_ASC'>('DATA_ASC');

  const [extractTransactions, setExtractTransactions] = useState<Transaction[]>([]);
  const [loadingExtract, setLoadingExtract] = useState(false);
  const [expandedLotes, setExpandedLotes] = useState<Record<string, boolean>>({});
  const [editingLote, setEditingLote] = useState<{
    loteId: string;
    descricao: string;
    pagamento: string;
    banco: string;
    count: number;
    total: number;
  } | null>(null);
  const [savingLote, setSavingLote] = useState(false);
  const [loteError, setLoteError] = useState('');

  const normalizeName = (name: string) => String(name || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

  // Busca lançamentos na API dinamicamente de acordo com filtros e banco
  useEffect(() => {
    if (!selectedBankForExtract) return;

    const controller = new AbortController();
    let cancelled = false;

    const loadExtract = async () => {
      setLoadingExtract(true);
      try {
        // NÃO passamos queryYear e queryMonth para a API!
        // Carregamos todos os registros para permitir filtragem por pagamento ou vencimento no frontend.
        const data = await api.getTransactions(
          5000,
          0,
          undefined, undefined, undefined, undefined, undefined, undefined, undefined,
          undefined, undefined, undefined,
          controller.signal
        );
        if (!cancelled) setExtractTransactions(Array.isArray(data) ? data : []);
      } catch (err: any) {
        if (err?.name !== 'AbortError') console.error('Erro ao buscar extrato do banco:', err);
      } finally {
        if (!cancelled) setLoadingExtract(false);
      }
    };

    // Debounce: evita recarregar 5.000 lançamentos várias vezes seguidas
    // quando um lote de pagamentos atualiza as transações em sequência.
    const timer = setTimeout(loadExtract, 400);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [selectedBankForExtract, transactions]); // Recarrega se o banco ou as transações mudarem

  const formatCreatedAt = (dateTimeStr?: string) => {
    if (!dateTimeStr) return '-';
    try {
      const date = new Date(dateTimeStr);
      if (isNaN(date.getTime())) return '-';
      return date.toLocaleDateString('pt-BR');
    } catch {
      return '-';
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-xl font-bold font-headline">Contas Bancárias</h3>
          <p className="text-sm text-on-surface-variant mt-1">Gerencie suas contas bancárias e acompanhe os saldos reais calculados</p>
        </div>
        <button
          onClick={() => setShowNewBankModal(true)}
          className="bg-primary text-background px-6 py-2.5 rounded-sm text-sm font-black uppercase tracking-widest flex items-center gap-2 hover:bg-primary-dark transition shadow-lg shadow-primary/10"
        >
          <Plus size={18} strokeWidth={3} /> Nova Conta
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {banks.map(bank => {
          // Pode vir como string do banco: sem Number(), "+" concatenava
          // ("100050") ou virava NaN no saldo atual.
          const totalPagoVal = Number(bank.total_pago || 0);
          const saldoAtualVal = Number(bank.saldo) + totalPagoVal;
          const limiteVal = Number(bank.limite || 0);
          const isUsandoLimite = saldoAtualVal < 0;
          const valorUsadoLimite = isUsandoLimite ? Math.abs(saldoAtualVal) : 0;
          const estourouLimite = limiteVal > 0 && valorUsadoLimite > limiteVal;
          const dentroDoLimite = limiteVal > 0 && isUsandoLimite && valorUsadoLimite <= limiteVal;
          const limiteDisponivel = Math.max(0, limiteVal - valorUsadoLimite);

          // Estilo dinâmico baseado no uso do limite:
          // - Estourou limite: Vermelho pulsante + sombra de alerta
          // - Usando limite contratado: Âmbar / Laranja dourado com destaque
          // - Saldo negativo sem limite: Vermelho
          // - Normal positivo: Vidro elegante padrão
          let cardBorderClass = "hover:border-primary/40";
          let cardBgClass = "";
          let iconBoxClass = "bg-primary/20 text-primary";

          if (estourouLimite) {
            cardBorderClass = "border-red-500/70 shadow-[0_0_30px_rgba(239,68,68,0.22)]";
            cardBgClass = "bg-gradient-to-b from-red-500/[0.12] via-red-950/[0.05] to-transparent";
            iconBoxClass = "bg-red-500/20 text-red-400 border border-red-500/30";
          } else if (dentroDoLimite) {
            cardBorderClass = "border-amber-500/70 shadow-[0_0_30px_rgba(245,158,11,0.22)]";
            cardBgClass = "bg-gradient-to-b from-amber-500/[0.12] via-amber-950/[0.05] to-transparent";
            iconBoxClass = "bg-amber-500/20 text-amber-400 border border-amber-500/30";
          } else if (isUsandoLimite) {
            cardBorderClass = "border-red-500/40 shadow-[0_0_20px_rgba(239,68,68,0.1)]";
            cardBgClass = "bg-gradient-to-b from-red-500/[0.06] to-transparent";
            iconBoxClass = "bg-red-500/20 text-red-400";
          }

          return (
            <div
              key={bank.id}
              className={cn(
                "glass-card p-6 relative group cursor-pointer transition hover:shadow-xl",
                cardBorderClass,
                cardBgClass
              )}
              onClick={() => setSelectedBankForExtract(bank)}
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingBank(bank);
                }}
                className="absolute top-4 right-14 p-2 text-on-surface-variant opacity-0 group-hover:opacity-100 transition-opacity hover:bg-white/10 rounded-sm z-10"
                title="Editar dados da conta e limite"
              >
                <Edit size={16} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  deleteBank(bank.id);
                }}
                className="absolute top-4 right-4 p-2 text-tertiary opacity-0 group-hover:opacity-100 transition-opacity hover:bg-tertiary/10 rounded-sm z-10"
                title="Excluir conta bancária"
              >
                <Trash2 size={16} />
              </button>
              <div className="flex items-center gap-4 mb-4">
                <div className={cn("w-12 h-12 rounded-sm flex items-center justify-center transition-colors", iconBoxClass)}>
                  <CreditCard size={24} />
                </div>
                <div>
                  <h4 className="font-bold text-on-surface flex items-center gap-2">
                    {bank.nome}
                  </h4>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                    <span className="text-[10px] text-on-surface-variant/70">{bank.ativo ? 'Ativo' : 'Inativo'}</span>
                    
                    {estourouLimite ? (
                      <span className="text-[11px] bg-red-500/20 text-red-400 border border-red-500/40 px-2 py-0.5 rounded font-black uppercase tracking-wider flex items-center gap-1 animate-pulse">
                        🚨 Limite Estourado
                      </span>
                    ) : dentroDoLimite ? (
                      <span className="text-[11px] bg-amber-500/20 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded font-black uppercase tracking-wider flex items-center gap-1">
                        ⚠️ Usando Limite ({((valorUsadoLimite / limiteVal) * 100).toFixed(0)}%)
                      </span>
                    ) : isUsandoLimite ? (
                      <span className="text-[11px] bg-red-500/15 text-red-400 border border-red-500/30 px-1.5 py-0.5 rounded font-black uppercase tracking-wider">
                        Saldo Negativo
                      </span>
                    ) : limiteVal > 0 ? (
                      <span className="text-[11px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-1.5 py-0.5 rounded font-bold uppercase tracking-wider">
                        Limite OK
                      </span>
                    ) : null}
                  </div>
                  {(bank.agencia || bank.conta) && (
                    <p className="text-[10px] text-on-surface-variant/60 mt-1">
                      {bank.agencia ? `Ag ${bank.agencia}` : ''}{bank.agencia && bank.conta ? ' • ' : ''}{bank.conta ? `Conta ${bank.conta}` : ''}
                    </p>
                  )}
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-on-surface-variant">Saldo Inicial</span>
                  <span className="text-sm font-bold" style={{ color: Number(bank.saldo) < 0 ? '#ef4444' : undefined }}>
                    {Number(bank.saldo).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-on-surface-variant">Movimentação</span>
                  <span className="text-sm font-bold" style={{ color: totalPagoVal < 0 ? '#ef4444' : '#22c55e' }}>
                    {totalPagoVal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="pt-2 border-t border-white/5">
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-bold text-primary">Saldo Atual</span>
                    <span
                      className="text-lg font-black"
                      style={{
                        color: estourouLimite ? '#ef4444' : dentroDoLimite ? '#f59e0b' : saldoAtualVal < 0 ? '#ef4444' : '#3b82f6'
                      }}
                    >
                      {saldoAtualVal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>

                {/* Bloco visual destacado para contas com Limite Contratado */}
                {limiteVal > 0 && (
                  <div className={cn(
                    "p-3 rounded-lg border mt-2 space-y-1.5 transition",
                    estourouLimite
                      ? "bg-red-500/10 border-red-500/40 text-red-200"
                      : dentroDoLimite
                        ? "bg-amber-500/10 border-amber-500/40 text-amber-200"
                        : "bg-surface-variant/20 border-white/5 text-on-surface"
                  )}>
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-on-surface-variant font-bold uppercase text-[10px] tracking-wider">
                        Limite de Crédito:
                      </span>
                      <span className="font-bold text-on-surface">
                        {limiteVal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                      </span>
                    </div>

                    {isUsandoLimite ? (
                      <>
                        {/* Barra de progresso do limite */}
                        <div className="w-full bg-white/10 rounded-full h-1.5 overflow-hidden my-1">
                          <div
                            className={cn(
                              "h-full rounded-full transition-[width,background-color] duration-500",
                              estourouLimite ? "bg-red-500" : "bg-amber-500"
                            )}
                            style={{ width: `${Math.min(100, (valorUsadoLimite / limiteVal) * 100)}%` }}
                          />
                        </div>
                        <div className="flex justify-between items-center text-[11px] font-bold">
                          <span className={dentroDoLimite ? "text-amber-400" : "text-red-400"}>
                            {estourouLimite
                              ? `Excedeu: ${(valorUsadoLimite - limiteVal).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`
                              : `Em uso: ${valorUsadoLimite.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`}
                          </span>
                          <span className={limiteDisponivel > 0 ? "text-emerald-400" : "text-red-400"}>
                            {limiteDisponivel > 0
                              ? `Resta: ${limiteDisponivel.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`
                              : '0,00 livre'}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex justify-between items-center text-[11px] text-emerald-400 pt-0.5">
                        <span className="text-[10px] uppercase font-bold text-on-surface-variant">Disponível Total:</span>
                        <span className="font-black">
                          {(saldoAtualVal + limiteVal).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <p className="text-[10px] text-primary/70 mt-2 opacity-0 group-hover:opacity-100 transition-opacity text-right font-bold">
                  Clique para ver lançamentos →
                </p>
              </div>
            </div>
          );
        })}
        {banks.length === 0 && (
          <div className="col-span-full glass-card p-12 text-center">
            <CreditCard size={48} className="mx-auto text-on-surface-variant opacity-20 mb-4" />
            <p className="text-on-surface-variant">Nenhuma conta bancária cadastrada</p>
            <p className="text-xs text-on-surface-variant/60 mt-1">Clique em "Nova Conta" para adicionar</p>
          </div>
        )}
      </div>

      {selectedBankForExtract && (() => {
        const currentBank = banks.find(b => b.id === selectedBankForExtract.id) || selectedBankForExtract;
        const bankNameNormalized = normalizeName(currentBank.nome);
        const bankTransactions = extractTransactions
          .filter(tx => tx.banco && normalizeName(tx.banco) === bankNameNormalized)
          .filter(tx => {
            if (extractFilter === 'PAGO') {
              return tx.status === 'PAGO';
            }
            return true;
          })
          .filter(tx => {
            // Regra crucial: se o lançamento está pago, a data de movimentação real é a data de PAGAMENTO.
            // Se está pendente/vencido, a data de movimentação estimada é a data de VENCIMENTO.
            const dateStr = tx.status === 'PAGO' && tx.pagamento ? tx.pagamento : tx.vencimento;
            if (!dateStr) return true;
            
            const parts = dateStr.includes('-') ? dateStr.split('-') : dateStr.split('/');
            const year = dateStr.includes('-') ? parts[0] : parts[2];
            const month = dateStr.includes('-') ? parts[1] : parts[1];
            const day = dateStr.includes('-') ? parts[2] : parts[0];
            
            const matchesYear = extractYear === 'TODOS' || year === extractYear;
            const matchesMonth = extractMonth === 'TODOS' || month === extractMonth;
            const matchesDay = extractDay === 'TODOS' || day === extractDay;
            
            return matchesYear && matchesMonth && matchesDay;
          })
          .sort((a, b) => {
            const dateA = a.pagamento || a.vencimento || '';
            const dateB = b.pagamento || b.vencimento || '';
            
            // Regra de ordenação dentro do mesmo dia:
            // Usamos paid_at (hora do pagamento/baixa) para manter a ordem exata em que foram dados como pagos.
            // Se não houver paid_at (pendente/vencido), usamos created_at como fallback.
            const getRecordTime = (tx: Transaction) => {
              const str = tx.paid_at || tx.created_at;
              if (!str) return 0;
              const dt = new Date(str);
              return isNaN(dt.getTime()) ? 0 : dt.getTime();
            };

            const timeA = getRecordTime(a);
            const timeB = getRecordTime(b);
            const ordA = typeof a.ordem_extrato === 'number' && Number.isFinite(a.ordem_extrato) ? a.ordem_extrato : null;
            const ordB = typeof b.ordem_extrato === 'number' && Number.isFinite(b.ordem_extrato) ? b.ordem_extrato : null;

            const compareSameDay = () => {
              // Prioriza ordem_extrato (vinda do OFX) para manter sequência idêntica ao banco (PRD Seção 8)
              if (ordA !== null && ordB !== null && ordA !== ordB) return ordA - ordB;
              if (ordA !== null && ordB === null) return -1;
              if (ordA === null && ordB !== null) return 1;
              if (timeA !== timeB && timeA > 0 && timeB > 0) return timeA - timeB;
              return a.id.localeCompare(b.id);
            };

            if (extractSortOrder === 'DATA_ASC') {
              if (dateA !== dateB) return dateA.localeCompare(dateB);
              return compareSameDay();
            }

            if (extractSortOrder === 'DATA_DESC') {
              if (dateA !== dateB) return dateB.localeCompare(dateA);
              return compareSameDay();
            }

            if (extractSortOrder === 'LANCAMENTO_DESC') {
              if (timeA !== timeB && timeA > 0 && timeB > 0) return timeB - timeA;
              return a.id.localeCompare(b.id);
            }

            // LANCAMENTO_ASC
            if (timeA !== timeB && timeA > 0 && timeB > 0) return timeA - timeB;
            return a.id.localeCompare(b.id);
          });

        // Totais do período filtrado
        const totalReceitas = bankTransactions
          .filter(tx => tx.status === 'PAGO' && (tx.tipo === 'RECEITA' || (tx.tipo === 'TRANSFERENCIA' && Number(tx.valor || 0) > 0)))
          .reduce((sum, tx) => sum + Math.abs(Number(tx.valor || 0)) + Number(tx.juros || 0), 0);

        const totalDespesas = bankTransactions
          .filter(tx => tx.status === 'PAGO' && (tx.tipo === 'DESPESA' || (tx.tipo === 'TRANSFERENCIA' && Number(tx.valor || 0) < 0)))
          .reduce((sum, tx) => sum + Math.abs(Number(tx.valor || 0)) + Number(tx.juros || 0), 0);

        const groupedExtractRows = groupBankExtractRows(bankTransactions);

        return (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm">
            <div className="glass-card p-6 w-full max-w-5xl border border-white/10 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
              <div className="flex justify-between items-start mb-6">
                <div>
                  <h3 className="text-xl font-bold font-headline flex items-center gap-2 text-on-surface">
                    <CreditCard className="text-primary" size={22} />
                    Extrato de Lançamentos - {currentBank.nome}
                  </h3>
                  <p className="text-xs text-on-surface-variant mt-1">
                    {currentBank.agencia && `Agência: ${currentBank.agencia}`}
                    {currentBank.agencia && currentBank.conta && ' • '}
                    {currentBank.conta && `Conta: ${currentBank.conta}`}
                  </p>
                </div>
                <button
                  onClick={() => {
                    setSelectedBankForExtract(null);
                    setExtractFilter('PAGO');
                    setExtractMonth(String(new Date().getMonth() + 1).padStart(2, '0'));
                    setExtractYear(String(new Date().getFullYear()));
                    setExtractDay('TODOS');
                    setExtractTransactions([]);
                    setExpandedLotes({});
                  }}
                  className="p-1.5 hover:bg-white/10 rounded-full text-on-surface-variant transition"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Filtros rápidos e data */}
              <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
                <div className="flex gap-2 bg-surface-variant/20 p-1 rounded-lg w-fit">
                  <button
                    disabled={loadingExtract}
                    onClick={() => setExtractFilter('PAGO')}
                    className={`px-4 py-1.5 rounded text-xs font-bold transition ${
                      extractFilter === 'PAGO'
                        ? 'bg-primary text-background'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    Apenas Pagos (Afetam o Saldo)
                  </button>
                  <button
                    disabled={loadingExtract}
                    onClick={() => setExtractFilter('TODOS')}
                    className={`px-4 py-1.5 rounded text-xs font-bold transition ${
                      extractFilter === 'TODOS'
                        ? 'bg-primary text-background'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    Todos os Lançamentos
                  </button>
                </div>

                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] text-on-surface-variant uppercase font-black tracking-wider">Mês:</span>
                    <select
                      disabled={loadingExtract}
                      value={extractMonth}
                      onChange={(e) => setExtractMonth(e.target.value)}
                      className="bg-surface border border-white/10 rounded px-2.5 py-1.5 text-xs outline-none focus:border-primary text-on-surface"
                      style={{ backgroundColor: '#1e1e2e' }}
                    >
                      <option value="TODOS">Todos</option>
                      <option value="01">Janeiro</option>
                      <option value="02">Fevereiro</option>
                      <option value="03">Março</option>
                      <option value="04">Abril</option>
                      <option value="05">Maio</option>
                      <option value="06">Junho</option>
                      <option value="07">Julho</option>
                      <option value="08">Agosto</option>
                      <option value="09">Setembro</option>
                      <option value="10">Outubro</option>
                      <option value="11">Novembro</option>
                      <option value="12">Dezembro</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] text-on-surface-variant uppercase font-black tracking-wider">Dia:</span>
                    <select
                      disabled={loadingExtract}
                      value={extractDay}
                      onChange={(e) => setExtractDay(e.target.value)}
                      className="bg-surface border border-white/10 rounded px-2.5 py-1.5 text-xs outline-none focus:border-primary text-on-surface"
                      style={{ backgroundColor: '#1e1e2e' }}
                    >
                      <option value="TODOS">Todos</option>
                      {Array.from({ length: 31 }, (_, i) => String(i + 1).padStart(2, '0')).map(d => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] text-on-surface-variant uppercase font-black tracking-wider">Ano:</span>
                    <select
                      disabled={loadingExtract}
                      value={extractYear}
                      onChange={(e) => setExtractYear(e.target.value)}
                      className="bg-surface border border-white/10 rounded px-2.5 py-1.5 text-xs outline-none focus:border-primary text-on-surface"
                      style={{ backgroundColor: '#1e1e2e' }}
                    >
                      <option value="TODOS">Todos</option>
                      {Array.from({ length: 7 }, (_, i) => String(2020 + i))
                        .reverse()
                        .map(y => (
                          <option key={y} value={y}>{y}</option>
                        ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] text-on-surface-variant uppercase font-black tracking-wider">Ordem:</span>
                    <select
                      disabled={loadingExtract}
                      value={extractSortOrder}
                      onChange={(e) => setExtractSortOrder(e.target.value as any)}
                      className="bg-surface border border-white/10 rounded px-2.5 py-1.5 text-xs outline-none focus:border-primary text-on-surface font-semibold text-primary"
                      style={{ backgroundColor: '#1e1e2e' }}
                    >
                      <option value="DATA_ASC">📅 Ordem Cronológica do Extrato (Conforme Extrato Bancário)</option>
                      <option value="DATA_DESC">📅 Data Movimentação (Mais recente no topo)</option>
                      <option value="LANCAMENTO_DESC">⏱️ Ordem por Data de Cadastro (Últimos digitados)</option>
                      <option value="LANCAMENTO_ASC">⏱️ Ordem por Data de Cadastro (Primeiros digitados)</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Tabela de Lançamentos */}
              <div className="flex-grow overflow-y-auto mb-6 border border-white/5 rounded-lg relative min-h-[250px]">
                {loadingExtract ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-background/50 backdrop-blur-xs">
                    <Loader2 className="animate-spin text-primary mb-2" size={32} />
                    <p className="text-xs text-on-surface-variant">Carregando dados diretamente do servidor...</p>
                  </div>
                ) : bankTransactions.length === 0 ? (
                  <div className="p-12 text-center text-on-surface-variant">
                    Nenhum lançamento encontrado para os filtros selecionados neste banco.
                  </div>
                ) : (
                  <table className="w-full text-left text-sm border-collapse">
                    <thead>
                      <tr className="bg-surface-variant/40 border-b border-white/10 text-on-surface-variant font-bold text-xs uppercase">
                        <th className="p-3">Data Mov.</th>
                        <th className="p-3">Cadastrado em</th>
                        <th className="p-3">Fornecedor</th>
                        <th className="p-3">Descrição</th>
                        <th className="p-3 text-center">Tipo</th>
                        <th className="p-3 text-right">Valor</th>
                        <th className="p-3 text-center">Status</th>
                        {onEditTransaction && <th className="p-3 text-center w-16">Ações</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {groupedExtractRows.map((row) => {
                        if (row.kind === 'batch') {
                          const formattedDate = row.displayDate.includes('-')
                            ? row.displayDate.split('-').reverse().join('/')
                            : row.displayDate;
                          const isExpanded = Boolean(expandedLotes[row.loteId]);
                          const toggleBatch = () =>
                            setExpandedLotes((prev) => ({ ...prev, [row.loteId]: !prev[row.loteId] }));

                          return (
                            <React.Fragment key={row.key}>
                              <tr
                                onClick={toggleBatch}
                                className="bg-emerald-500/[0.06] hover:bg-emerald-500/[0.12] transition-colors cursor-pointer"
                              >
                                <td className="p-3 text-xs text-on-surface font-semibold">{formattedDate}</td>
                                <td className="p-3 text-xs text-on-surface-variant">{formatCreatedAt(row.createdAt)}</td>
                                <td className="p-3 font-bold text-on-surface">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span>{currentBank.nome}</span>
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                                      <Layers size={10} />
                                      Lote · {row.items.length} itens
                                    </span>
                                  </div>
                                </td>
                                <td className="p-3 text-xs text-on-surface">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-semibold">{row.descricao}</span>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        toggleBatch();
                                      }}
                                      className="inline-flex items-center gap-1 text-[10px] font-bold text-primary hover:underline"
                                    >
                                      {isExpanded ? (
                                        <>Ocultar detalhes <ChevronUp size={12} /></>
                                      ) : (
                                        <>Ver {row.items.length} funcionários <ChevronDown size={12} /></>
                                      )}
                                    </button>
                                  </div>
                                </td>
                                <td className="p-3 text-center">
                                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                    row.isRevenue ? 'bg-green-500/10 text-green-400' : 'bg-red-500/10 text-red-400'
                                  }`}>
                                    {row.isRevenue ? 'Receita' : 'Despesa'}
                                  </span>
                                </td>
                                <td className={`p-3 text-right font-black ${row.isRevenue ? 'text-green-400' : 'text-red-400'}`}>
                                  <div>
                                    {row.isRevenue ? '+' : '-'}{row.totalValor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                                  </div>
                                  {row.totalJuros !== 0 && (
                                    <div className="text-[10px] text-on-surface-variant/70 font-normal">
                                      {row.totalJuros > 0 ? 'Juros: ' : 'Desconto: '}
                                      {Math.abs(row.totalJuros).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                                    </div>
                                  )}
                                </td>
                                <td className="p-3 text-center">
                                  <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-green-500/10 text-green-400">
                                    {row.status}
                                  </span>
                                </td>
                                {onEditTransaction && (
                                  <td className="p-3 text-center">
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setLoteError('');
                                          setEditingLote({
                                            loteId: row.loteId,
                                            descricao: row.descricao,
                                            pagamento: toInputDate(row.displayDate),
                                            banco: currentBank.nome,
                                            count: row.items.length,
                                            total: row.totalValor,
                                          });
                                        }}
                                        className="p-1 text-primary hover:bg-primary/15 rounded transition inline-flex items-center justify-center"
                                        title="Editar data, banco ou descrição deste lote"
                                      >
                                        <Edit size={14} />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleBatch();
                                        }}
                                        className="p-1 text-emerald-400 hover:bg-emerald-500/15 rounded transition inline-flex items-center justify-center"
                                        title={isExpanded ? 'Ocultar itens do lote' : 'Expandir itens do lote'}
                                      >
                                        {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                      </button>
                                    </div>
                                  </td>
                                )}
                              </tr>
                              {isExpanded && row.items.map((item) => {
                                const itemIsRev = item.tipo === 'RECEITA' || (item.tipo === 'TRANSFERENCIA' && Number(item.valor || 0) > 0);
                                const itemDate = item.status === 'PAGO' && item.pagamento ? item.pagamento : item.vencimento;
                                const itemFormattedDate = itemDate.includes('-')
                                  ? itemDate.split('-').reverse().join('/')
                                  : itemDate;
                                return (
                                  <tr key={item.id} className="bg-surface/40 hover:bg-white/5 transition-colors text-xs">
                                    <td className="py-2 pl-6 pr-3 text-[11px] text-on-surface-variant">↳ {itemFormattedDate}</td>
                                    <td className="py-2 px-3 text-[11px] text-on-surface-variant/70">{formatCreatedAt(item.created_at)}</td>
                                    <td className="py-2 px-3 font-medium text-on-surface">{item.fornecedor || '-'}</td>
                                    <td className="py-2 px-3 text-[11px] text-on-surface-variant">{item.descricao || '-'}</td>
                                    <td className="py-2 px-3 text-center">
                                      <span className="text-[10px] text-on-surface-variant uppercase">Item lote</span>
                                    </td>
                                    <td className={`py-2 px-3 text-right font-mono font-semibold ${itemIsRev ? 'text-green-400/90' : 'text-red-400/90'}`}>
                                      {itemIsRev ? '+' : '-'}{Math.abs(Number(item.valor || 0) + Number(item.juros || 0)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                                    </td>
                                    <td className="py-2 px-3 text-center">
                                      <span className="inline-flex px-2 py-0.5 rounded-full text-[9px] font-bold uppercase bg-green-500/10 text-green-400/80">
                                        {item.status}
                                      </span>
                                    </td>
                                    {onEditTransaction && (
                                      <td className="py-2 px-3 text-center">
                                        <button
                                          type="button"
                                          onClick={() => onEditTransaction(item)}
                                          className="p-1 text-primary hover:bg-primary/10 rounded transition inline-flex items-center justify-center"
                                          title="Editar lançamento individual"
                                        >
                                          <Edit size={13} />
                                        </button>
                                      </td>
                                    )}
                                  </tr>
                                );
                              })}
                            </React.Fragment>
                          );
                        }

                        const tx = row.tx;
                        const isRevenue = tx.tipo === 'RECEITA' || (tx.tipo === 'TRANSFERENCIA' && Number(tx.valor || 0) > 0);
                        const displayDate = tx.status === 'PAGO' && tx.pagamento ? tx.pagamento : tx.vencimento;
                        
                        const formattedDate = displayDate.includes('-')
                          ? displayDate.split('-').reverse().join('/')
                          : displayDate;

                        return (
                          <tr key={tx.id} className="hover:bg-white/5 transition-colors">
                            <td className="p-3 text-xs text-on-surface font-semibold">{formattedDate}</td>
                            <td className="p-3 text-xs text-on-surface-variant">{formatCreatedAt(tx.created_at)}</td>
                            <td className="p-3 font-medium text-on-surface">{tx.fornecedor || '-'}</td>
                            <td className="p-3 text-xs text-on-surface-variant">{tx.descricao || '-'}</td>
                            <td className="p-3 text-center">
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                isRevenue ? 'bg-green-500/10 text-green-400' : 'bg-red-500/10 text-red-400'
                              }`}>
                                {isRevenue ? 'Receita' : 'Despesa'}
                              </span>
                            </td>
                            <td className={`p-3 text-right font-bold ${isRevenue ? 'text-green-400' : 'text-red-400'}`}>
                              <div>
                                {isRevenue ? '+' : '-'}{Math.abs(Number(tx.valor || 0) + Number(tx.juros || 0)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                              </div>
                              {Number(tx.juros || 0) !== 0 && (
                                <div className="text-[10px] text-on-surface-variant/70 font-normal">
                                  {Number(tx.juros || 0) > 0 ? 'Juros: ' : 'Desconto: '}
                                  {Math.abs(Number(tx.juros)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                                </div>
                              )}
                            </td>
                            <td className="p-3 text-center">
                              <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                tx.status === 'PAGO'
                                  ? 'bg-green-500/10 text-green-400'
                                  : tx.status === 'VENCIDO'
                                  ? 'bg-red-500/10 text-red-400'
                                  : 'bg-yellow-500/10 text-yellow-400'
                              }`}>
                                {tx.status}
                              </span>
                            </td>
                            {onEditTransaction && (
                              <td className="p-3 text-center">
                                <button
                                  onClick={() => onEditTransaction(tx)}
                                  className="p-1 text-primary hover:bg-primary/10 rounded transition inline-flex items-center justify-center"
                                  title="Editar Lançamento"
                                >
                                  <Edit size={14} />
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Resumo de Conciliação */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-4 bg-surface-variant/10 rounded-lg border border-white/5">
                <div>
                  <p className="text-[10px] text-on-surface-variant uppercase font-bold">Saldo Inicial</p>
                  <p className="text-sm font-bold text-on-surface mt-0.5">
                    {Number(currentBank.saldo).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] text-green-400 uppercase font-bold">Total Receitas Pagas (Período)</p>
                  <p className="text-sm font-bold text-green-400 mt-0.5">
                    +{totalReceitas.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] text-red-400 uppercase font-bold">Total Despesas Pagas (Período)</p>
                  <p className="text-sm font-bold text-red-400 mt-0.5">
                    -{totalDespesas.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </p>
                </div>
                <div className="border-l border-white/10 pl-4">
                  <p className="text-[10px] text-primary uppercase font-bold">Saldo Atual da Conta</p>
                  <p className="text-base font-black text-primary mt-0.5">
                    {(Number(currentBank.saldo) + Number(currentBank.total_pago || 0)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </p>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {editingLote && (
        <div
          className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm"
          onClick={() => !savingLote && setEditingLote(null)}
        >
          <div
            className="glass-card p-6 w-full max-w-md border border-white/15 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="text-base font-black text-on-surface flex items-center gap-2">
                  <Layers size={18} className="text-emerald-400" />
                  Editar Lote no Extrato
                </h4>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  Atualiza todos os <strong>{editingLote.count} lançamentos</strong> deste lote ({editingLote.total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}).
                </p>
              </div>
              <button
                type="button"
                disabled={savingLote}
                onClick={() => setEditingLote(null)}
                className="p-1 rounded hover:bg-white/10 text-on-surface-variant"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">
                  Data de Pagamento (Extrato)
                </label>
                <input
                  type="date"
                  value={editingLote.pagamento}
                  onChange={(e) => setEditingLote({ ...editingLote, pagamento: e.target.value })}
                  className="w-full bg-[#161b2a] border border-white/15 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">
                  Banco
                </label>
                <select
                  value={editingLote.banco}
                  onChange={(e) => setEditingLote({ ...editingLote, banco: e.target.value })}
                  className="w-full bg-[#161b2a] border border-white/15 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
                >
                  {banks.filter((b) => b.ativo).map((b) => (
                    <option key={b.id} value={b.nome}>{b.nome}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">
                  Descrição do Lote no Extrato
                </label>
                <input
                  type="text"
                  value={editingLote.descricao}
                  onChange={(e) => setEditingLote({ ...editingLote, descricao: e.target.value })}
                  className="w-full bg-[#161b2a] border border-white/15 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
                />
              </div>
            </div>

            {loteError && (
              <p className="text-xs font-bold text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                {loteError}
              </p>
            )}

            <div className="flex items-center justify-between gap-2 pt-2">
              <button
                type="button"
                disabled={savingLote}
                onClick={async () => {
                  if (!window.confirm(`Desagrupar os ${editingLote.count} lançamentos deste lote no extrato? Os lançamentos continuarão pagos normalmente, apenas exibidos separados.`)) return;
                  setLoteError('');
                  setSavingLote(true);
                  try {
                    await api.updateLotePagamento(editingLote.loteId, { desagrupar: true });
                    setExtractTransactions((prev) =>
                      prev.map((tx) =>
                        tx.lote_pagamento_id === editingLote.loteId
                          ? { ...tx, lote_pagamento_id: null, lote_pagamento_descricao: null }
                          : tx
                      )
                    );
                    setEditingLote(null);
                  } catch (err: any) {
                    setLoteError(err?.message || 'Erro ao desagrupar lote.');
                  } finally {
                    setSavingLote(false);
                  }
                }}
                className="px-3 py-2 rounded-lg border border-amber-500/35 text-amber-300 text-xs font-bold hover:bg-amber-500/10 disabled:opacity-50"
              >
                Desagrupar Lote
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingLote}
                  onClick={() => setEditingLote(null)}
                  className="px-4 py-2 rounded-lg border border-white/10 text-xs font-bold text-on-surface-variant hover:bg-white/5"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={savingLote || !editingLote.pagamento || !editingLote.banco}
                  onClick={async () => {
                    setLoteError('');
                    setSavingLote(true);
                    try {
                      const updated = await api.updateLotePagamento(editingLote.loteId, {
                        pagamento: editingLote.pagamento,
                        banco: editingLote.banco,
                        descricao: editingLote.descricao,
                      });
                      setExtractTransactions((prev) =>
                        prev.map((tx) =>
                          tx.lote_pagamento_id === editingLote.loteId
                            ? {
                                ...tx,
                                pagamento: updated.pagamento || editingLote.pagamento,
                                banco: updated.banco || editingLote.banco,
                                lote_pagamento_descricao: updated.lote_pagamento_descricao || editingLote.descricao,
                              }
                            : tx
                        )
                      );
                      setEditingLote(null);
                    } catch (err: any) {
                      setLoteError(err?.message || 'Erro ao atualizar lote.');
                    } finally {
                      setSavingLote(false);
                    }
                  }}
                  className="px-4 py-2 rounded-lg bg-primary text-background text-xs font-black uppercase tracking-wider hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  {savingLote && <Loader2 size={13} className="animate-spin" />}
                  Salvar Lote
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

BancosTab.displayName = 'BancosTab';
export default BancosTab;
