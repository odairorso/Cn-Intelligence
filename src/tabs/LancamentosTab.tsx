import React, { useState, useRef, useEffect, useMemo, useDeferredValue } from 'react';
import {
  Search, ChevronLeft, ChevronRight, ChevronDown, Check, Edit, Trash2, Plus, Loader2, RefreshCw, X, UserPlus,
} from 'lucide-react';
import type { Transaction, ContaContabil } from '../types';
import {
  cn, toDisplayDate, dateSortKey, formatBRL, isRevenueTransaction,
} from '../lib/utils';
import { PAGE_SIZE } from '../lib/constants';

interface LancamentosTabProps {
  transactions: Transaction[];
  contasContabeis?: ContaContabil[];
  companyOptions?: string[];
  onMarkAsPaid: (tx: Transaction) => void;
  onMarkAsPaidBatch: (txs: Transaction[]) => void;
  deleteTransaction: (id: string) => void;
  setShowNewTxModal: (show: boolean) => void;
  onQuickCreateSupplier?: (nome: string) => Promise<void>;
  onOpenNewTxWithSupplier?: (nome: string) => void;
  setEditingTx: (tx: Transaction) => void;
  onLoadMore?: (
    append?: boolean,
    year?: string,
    month?: string,
    search?: string,
    status?: string,
    contaContabilId?: number,
    empresa?: string
  ) => void;
  isLoadingMore?: boolean;
  hasMoreTransactions?: boolean;
}

const LancamentosTab = React.memo(({
  transactions, contasContabeis = [], companyOptions = [],
  onMarkAsPaid, onMarkAsPaidBatch, deleteTransaction, setShowNewTxModal, onQuickCreateSupplier, onOpenNewTxWithSupplier, setEditingTx,
  onLoadMore, isLoadingMore, hasMoreTransactions
}: LancamentosTabProps) => {
  const [creatingQuickSupplier, setCreatingQuickSupplier] = useState(false);
  const [filter, setFilter] = useState(() => {
    try { return sessionStorage.getItem('cn_lancamentos_filter') || ''; } catch { return ''; }
  });
  const [statusFilter, setStatusFilter] = useState(() => {
    try { return sessionStorage.getItem('cn_lancamentos_statusFilter') || 'TODOS'; } catch { return 'TODOS'; }
  });
  const [monthFilter, setMonthFilter] = useState(() => {
    try { return sessionStorage.getItem('cn_lancamentos_monthFilter') || 'TODOS'; } catch { return 'TODOS'; }
  });
  const [yearFilter, setYearFilter] = useState(() => {
    try { return sessionStorage.getItem('cn_lancamentos_yearFilter') || 'TODOS'; } catch { return 'TODOS'; }
  });
  const [specialFilter, setSpecialFilter] = useState(() => {
    try { return sessionStorage.getItem('cn_lancamentos_specialFilter') || 'TODOS'; } catch { return 'TODOS'; }
  });
  const [contaFilter, setContaFilter] = useState(() => {
    try { return sessionStorage.getItem('cn_lancamentos_contaFilter') || 'TODOS'; } catch { return 'TODOS'; }
  });
  const [contaDropdownOpen, setContaDropdownOpen] = useState(false);
  const [contaSearch, setContaSearch] = useState('');
  const contaDropdownRef = useRef<HTMLDivElement>(null);
  const contaSearchInputRef = useRef<HTMLInputElement>(null);
  const [empresaFilter, setEmpresaFilter] = useState(() => {
    try { return sessionStorage.getItem('cn_lancamentos_empresaFilter') || 'TODOS'; } catch { return 'TODOS'; }
  });

  useEffect(() => {
    if (!contaDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (contaDropdownRef.current && !contaDropdownRef.current.contains(e.target as Node)) {
        setContaDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContaDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    setTimeout(() => contaSearchInputRef.current?.focus(), 0);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [contaDropdownOpen]);

  const activeContas = useMemo(
    () => contasContabeis.filter((c) => c.ativo !== false),
    [contasContabeis]
  );

  const selectedContaObj = useMemo(
    () => (contaFilter === 'TODOS' ? null : activeContas.find((c) => String(c.id) === String(contaFilter)) || null),
    [activeContas, contaFilter]
  );

  const filteredContasDropdown = useMemo(() => {
    const q = contaSearch
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
    if (!q) return activeContas;
    return activeContas.filter((c) => {
      const text = `${c.codigo} ${c.nome}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      return text.includes(q);
    });
  }, [activeContas, contaSearch]);
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>(() => {
    try { return (sessionStorage.getItem('cn_lancamentos_sortOrder') as 'desc' | 'asc') || 'desc'; } catch { return 'desc'; }
  });
  const [page, setPage] = useState(() => {
    try { return Number(sessionStorage.getItem('cn_lancamentos_page')) || 0; } catch { return 0; }
  });
  const [selectedMap, setSelectedMap] = useState<Map<string, Transaction>>(new Map());

  // Save states to sessionStorage on change
  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_filter', filter); } catch { /* ignore */ }
  }, [filter]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_statusFilter', statusFilter); } catch { /* ignore */ }
  }, [statusFilter]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_monthFilter', monthFilter); } catch { /* ignore */ }
  }, [monthFilter]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_yearFilter', yearFilter); } catch { /* ignore */ }
  }, [yearFilter]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_specialFilter', specialFilter); } catch { /* ignore */ }
  }, [specialFilter]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_contaFilter', contaFilter); } catch { /* ignore */ }
  }, [contaFilter]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_empresaFilter', empresaFilter); } catch { /* ignore */ }
  }, [empresaFilter]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_sortOrder', sortOrder); } catch { /* ignore */ }
  }, [sortOrder]);

  useEffect(() => {
    try { sessionStorage.setItem('cn_lancamentos_page', String(page)); } catch { /* ignore */ }
  }, [page]);

  // Deferred search: UI stays responsive while filtering heavy lists
  const deferredFilter = useDeferredValue(filter);
  const isFilterStale = filter !== deferredFilter;

  // Busca no servidor ao mudar filtros (debounce para o texto)
  // Usa ref para evitar busca no mount inicial se os filtros forem padrões
  const parsedContaId = contaFilter !== 'TODOS' && Number.isFinite(Number(contaFilter)) ? Number(contaFilter) : undefined;
  const parsedEmpresa = empresaFilter !== 'TODOS' ? empresaFilter : undefined;

  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      const hasActiveFilters =
        filter !== '' ||
        statusFilter !== 'TODOS' ||
        monthFilter !== 'TODOS' ||
        yearFilter !== 'TODOS' ||
        contaFilter !== 'TODOS' ||
        empresaFilter !== 'TODOS';
      if (!hasActiveFilters) {
        return;
      }
    }
    if (onLoadMore) {
      const timer = setTimeout(() => {
        onLoadMore(false, yearFilter, monthFilter, filter, statusFilter, parsedContaId, parsedEmpresa);
      }, 400);
      return () => clearTimeout(timer);
    }
  }, [filter, yearFilter, monthFilter, statusFilter, contaFilter, empresaFilter]);

  // Mantém a seleção acumulada ao trocar de busca/filtro para permitir selecionar
  // vários lançamentos de fornecedores diferentes em sequência antes de baixar em lote.

  // Extrair meses e anos únicos para os filtros
  const availableYears = useMemo(() => {
    const years = transactions.map(tx => {
      const dateParts = tx.vencimento.includes('-') ? tx.vencimento.split('-') : tx.vencimento.split('/');
      return tx.vencimento.includes('-') ? dateParts[0] : dateParts[2];
    }).filter(Boolean);
    const set = new Set<string>(years);
    const currentYear = new Date().getFullYear();
    for (let yr = currentYear; yr >= 2020; yr -= 1) {
      set.add(String(yr));
    }
    return Array.from(set).sort().reverse();
  }, [transactions]);

  const availableMonths = [
    { value: '01', label: 'Janeiro' },
    { value: '02', label: 'Fevereiro' },
    { value: '03', label: 'Março' },
    { value: '04', label: 'Abril' },
    { value: '05', label: 'Maio' },
    { value: '06', label: 'Junho' },
    { value: '07', label: 'Julho' },
    { value: '08', label: 'Agosto' },
    { value: '09', label: 'Setembro' },
    { value: '10', label: 'Outubro' },
    { value: '11', label: 'Novembro' },
    { value: '12', label: 'Dezembro' }
  ];

  const parseTxDate = (value?: string | null): Date | null => {
    if (!value) return null;
    const raw = String(value).trim();
    if (!raw) return null;
    if (raw.includes('/')) {
      const [dd, mm, yyyy] = raw.split('/').map(Number);
      if (!dd || !mm || !yyyy) return null;
      const parsed = new Date(yyyy, mm - 1, dd);
      parsed.setHours(0, 0, 0, 0);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return null;
    parsed.setHours(0, 0, 0, 0);
    return parsed;
  };

  const normalizeText = (value?: string | null) =>
    String(value || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toUpperCase();

  const matchesSpecialFilter = (tx: Transaction) => {
    if (specialFilter === 'TODOS') return true;
    const supplier = normalizeText(tx.fornecedor);

    if (specialFilter === 'missing_supplier') {
      return !supplier || supplier.includes('NAO IDENTIFICADO');
    }
    if (specialFilter === 'missing_company') {
      return !String(tx.empresa || '').trim();
    }
    if (specialFilter === 'missing_account') {
      return !tx.conta_contabil_id;
    }
    if (specialFilter === 'missing_bank_paid') {
      return tx.status === 'PAGO' && !String(tx.banco || '').trim();
    }
    if (specialFilter === 'incomplete_registration') {
      return !supplier || supplier.includes('NAO IDENTIFICADO') || !String(tx.empresa || '').trim() || !tx.conta_contabil_id;
    }
    if (specialFilter === 'due_soon' || specialFilter === 'due_7' || specialFilter === 'due_15' || specialFilter === 'special_due_15' || specialFilter === 'due_30' || specialFilter === 'special_due_30') {
      if (tx.status === 'PAGO') return false;
      let days = 7;
      if (specialFilter.includes('15')) days = 15;
      else if (specialFilter.includes('30')) days = 30;
      
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const limit = new Date(today);
      limit.setDate(today.getDate() + days);
      const due = parseTxDate(tx.vencimento);
      return Boolean(due && due >= today && due <= limit);
    }
    return true;
  };

  const filtered = useMemo(() => {
    const searchRaw = String(deferredFilter || '').trim();
    const removeAccents = (str: string) =>
      str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const searchNormalized = removeAccents(searchRaw);

    const parseMoneySearch = (input: string): number | null => {
      const raw = String(input || '').trim();
      if (!raw) return null;
      const cleaned = raw.replace(/[^\d,.\-]/g, '');
      if (!cleaned) return null;
      let n: number;
      if (cleaned.includes(',') && cleaned.includes('.')) {
        const lastComma = cleaned.lastIndexOf(',');
        const lastDot = cleaned.lastIndexOf('.');
        if (lastComma > lastDot) n = Number(cleaned.replace(/\./g, '').replace(',', '.'));
        else n = Number(cleaned.replace(/,/g, ''));
      } else if (cleaned.includes(',')) {
        n = Number(cleaned.replace(/\./g, '').replace(',', '.'));
      } else {
        n = Number(cleaned);
      }
      return Number.isFinite(n) ? n : null;
    };
    const moneySearch = parseMoneySearch(searchRaw);

    return transactions.filter(tx => {
      const matchesTextSearch = !searchNormalized ||
        removeAccents(tx.fornecedor || '').includes(searchNormalized) ||
        (tx.descricao && removeAccents(tx.descricao).includes(searchNormalized)) ||
        (tx.empresa && removeAccents(tx.empresa).includes(searchNormalized));

      const txValor = Number(tx.valor) || 0;
      const txJuros = Number(tx.juros || 0) || 0;
      const txTotal = txValor + txJuros;
      const matchesMoneySearch = moneySearch !== null && (
        Math.abs(txValor - moneySearch) < 0.01 ||
        Math.abs(txTotal - moneySearch) < 0.01
      );

      const matchesSearch = matchesTextSearch || matchesMoneySearch;
      const matchesStatus = (() => {
        if (statusFilter === 'TODOS') return true;
        if (statusFilter === 'VENCIDO') {
          const today = new Date(); today.setHours(0, 0, 0, 0);
          const due = parseTxDate(tx.vencimento);
          const isOverdue = Boolean(due && due < today);
          return tx.status === 'VENCIDO' || (tx.status === 'PENDENTE' && isOverdue);
        }
        if (statusFilter === 'PENDENTE') {
          const today = new Date(); today.setHours(0, 0, 0, 0);
          const due = parseTxDate(tx.vencimento);
          const isOverdue = Boolean(due && due < today);
          return tx.status === 'PENDENTE' && !isOverdue;
        }
        return tx.status === statusFilter;
      })();

      let matchesMonth = true;
      let matchesYear = true;

      if (monthFilter !== 'TODOS' || yearFilter !== 'TODOS') {
        const parts = tx.vencimento.split('/');
        if (parts.length === 3) {
          if (monthFilter !== 'TODOS') matchesMonth = parts[1] === monthFilter;
          if (yearFilter !== 'TODOS') matchesYear = parts[2] === yearFilter;
        }
      }

      const matchesConta = contaFilter === 'TODOS' || Number(tx.conta_contabil_id) === Number(contaFilter);
      const matchesEmpresa =
        empresaFilter === 'TODOS' ||
        normalizeText(tx.empresa) === normalizeText(empresaFilter);

      return matchesSearch && matchesStatus && matchesMonth && matchesYear && matchesConta && matchesEmpresa && matchesSpecialFilter(tx);
    })
      // Chave calculada uma vez por item, em vez de 2x por comparação do sort.
      .map((tx) => ({ tx, key: dateSortKey(tx.vencimento) }))
      .sort((a, b) => (sortOrder === 'desc' ? b.key - a.key : a.key - b.key))
      .map((item) => item.tx);
  }, [transactions, deferredFilter, statusFilter, monthFilter, yearFilter, contaFilter, empresaFilter, specialFilter, sortOrder]);

  // Reset page when filters change, avoiding initial mount reset
  const isFirstPageResetRef = useRef(true);
  useEffect(() => {
    if (isFirstPageResetRef.current) {
      isFirstPageResetRef.current = false;
      return;
    }
    setPage(0);
  }, [deferredFilter, statusFilter, monthFilter, yearFilter, contaFilter, empresaFilter, specialFilter, sortOrder]);
  // Preserve selection when filters change (do not clear)
  // The selection will automatically stay consistent with the filtered list.
  // If needed, we could prune IDs that are no longer in the filtered view elsewhere.
  // Clear selection only when transactions update (e.g. after batch pay)
  useEffect(() => {
    setSelectedMap(prev => {
      if (prev.size === 0) return prev;
      // Remove ids that are now PAGO
      const paidIds = new Set(transactions.filter(tx => tx.status === 'PAGO').map(tx => tx.id));
      const next = new Map<string, Transaction>(prev);
      let changed = false;
      for (const id of next.keys()) {
        if (paidIds.has(id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [transactions]);

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const paginated = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const toggleSelect = (tx: Transaction) => {
    const isSelected = selectedMap.has(tx.id);
    const next = new Map<string, Transaction>(selectedMap);
    if (isSelected) {
      next.delete(tx.id);
    } else {
      next.set(tx.id, tx);
    }
    setSelectedMap(next);
  };

  const pendingOnPage = paginated.filter(tx => tx.status === 'PENDENTE');
  const allPagePendingSelected = pendingOnPage.length > 0 && pendingOnPage.every(tx => selectedMap.has(tx.id));

  const toggleSelectAll = () => {
    const next = new Map<string, Transaction>(selectedMap);
    if (allPagePendingSelected) {
      pendingOnPage.forEach(tx => next.delete(tx.id));
    } else {
      pendingOnPage.forEach(tx => next.set(tx.id, tx));
    }
    setSelectedMap(next);
  };

  const selectedTxs: Transaction[] = Array.from(selectedMap.values());
  const selectedTotal = selectedTxs.reduce((s, tx) => s + Number(tx.valor) + Number(tx.juros || 0), 0);

  return (
    <div className="space-y-5">
      <div className="glass-card p-3">
        <div className="flex flex-col xl:flex-row justify-between gap-3">
        <div className="flex flex-wrap gap-2 flex-grow">
          <div className="bg-background/60 flex items-center px-3 py-2 rounded-lg border border-surface-variant flex-grow min-w-[260px] focus-within:border-primary/60 transition-colors duration-150">
            <Search size={18} className="text-on-surface-variant" />
            <input
              type="text"
              placeholder="Buscar fornecedor, descrição, empresa ou valor (ex: 750,00)..."
              className="bg-transparent border-none text-sm text-on-surface placeholder:text-on-surface-variant/50 focus:ring-0 p-0 outline-none w-full ml-3"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>


          <div className="relative" ref={contaDropdownRef}>
            <button
              type="button"
              onClick={() => {
                setContaDropdownOpen((o) => !o);
                setContaSearch('');
              }}
              title="Filtrar por Conta Contábil (digite para buscar)"
              className={cn(
                "bg-background/60 border text-sm rounded-lg px-3 py-2 outline-none focus:border-primary/60 hover:bg-surface-variant/30 transition-colors duration-150 flex items-center justify-between gap-2 min-w-[180px] max-w-[240px]",
                contaFilter !== 'TODOS'
                  ? "border-primary/60 text-primary font-bold"
                  : "border-surface-variant text-on-surface"
              )}
            >
              <span className="truncate">
                {selectedContaObj ? `${selectedContaObj.codigo} - ${selectedContaObj.nome}` : 'Todas as Contas'}
              </span>
              <span className="flex items-center gap-1 shrink-0">
                {contaFilter !== 'TODOS' && (
                  <span
                    role="button"
                    aria-label="Limpar conta contábil"
                    onClick={(e) => {
                      e.stopPropagation();
                      setContaFilter('TODOS');
                      setContaDropdownOpen(false);
                    }}
                    className="p-0.5 rounded hover:bg-white/10 text-on-surface-variant hover:text-rose-400"
                  >
                    <X size={13} />
                  </span>
                )}
                <ChevronDown size={14} className={cn("transition-transform", contaDropdownOpen && "rotate-180")} />
              </span>
            </button>

            {contaDropdownOpen && (
              <div className="absolute left-0 mt-1.5 w-72 bg-[#131826] border border-white/15 rounded-xl shadow-2xl z-[60] overflow-hidden">
                <div className="p-2 border-b border-white/10">
                  <div className="flex items-center gap-2 bg-surface-variant/30 border border-white/10 rounded-lg px-2.5 py-1.5 focus-within:border-primary/60">
                    <Search size={14} className="text-on-surface-variant shrink-0" />
                    <input
                      ref={contaSearchInputRef}
                      type="text"
                      value={contaSearch}
                      onChange={(e) => setContaSearch(e.target.value)}
                      placeholder="Digite ex: 13, férias, folha..."
                      className="w-full bg-transparent text-xs text-on-surface placeholder:text-on-surface-variant/60 outline-none"
                    />
                    {contaSearch && (
                      <button
                        type="button"
                        onClick={() => setContaSearch('')}
                        className="text-on-surface-variant hover:text-on-surface"
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setContaFilter('TODOS');
                      setContaDropdownOpen(false);
                    }}
                    className={cn(
                      "w-full text-left px-3 py-2 text-xs hover:bg-white/10 transition flex items-center justify-between",
                      contaFilter === 'TODOS' ? "text-primary font-bold bg-primary/10" : "text-on-surface-variant"
                    )}
                  >
                    <span>Todas as Contas</span>
                    {contaFilter === 'TODOS' && <Check size={13} />}
                  </button>
                  {filteredContasDropdown.map((c) => {
                    const isSelected = String(c.id) === String(contaFilter);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setContaFilter(String(c.id));
                          setContaDropdownOpen(false);
                        }}
                        className={cn(
                          "w-full text-left px-3 py-2 text-xs hover:bg-white/10 transition flex items-center gap-2",
                          isSelected ? "bg-primary/15 text-primary font-bold" : "text-on-surface"
                        )}
                      >
                        <span className="px-1.5 py-0.5 rounded bg-primary/20 text-primary font-mono text-[10px] font-bold shrink-0">
                          {c.codigo}
                        </span>
                        <span className="truncate flex-1">{c.nome}</span>
                        {isSelected && <Check size={13} className="shrink-0" />}
                      </button>
                    );
                  })}
                  {filteredContasDropdown.length === 0 && (
                    <div className="px-3 py-4 text-center text-xs text-on-surface-variant">
                      Nenhuma conta encontrada para "{contaSearch}".
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <select
            className={cn(
              "bg-background/60 border text-on-surface text-sm rounded-lg px-3 py-2 outline-none focus:border-primary/60 hover:bg-surface-variant/30 transition-colors duration-150",
              empresaFilter !== 'TODOS' ? "border-primary/60 text-primary font-bold" : "border-surface-variant"
            )}
            value={empresaFilter}
            onChange={(e) => setEmpresaFilter(e.target.value)}
            title="Filtrar por Empresa"
          >
            <option value="TODOS" className="bg-surface text-on-surface font-normal">Todas Empresas</option>
            {companyOptions.map((emp) => (
              <option key={emp} value={emp} className="bg-surface text-on-surface font-normal">
                {emp}
              </option>
            ))}
          </select>

          <select
            className="bg-background/60 border border-surface-variant text-on-surface text-sm rounded-lg px-3 py-2 outline-none focus:border-primary/60 hover:bg-surface-variant/30 transition-colors duration-150"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="TODOS" className="bg-surface text-on-surface">Todos Status</option>
            <option value="PAGO" className="bg-surface text-on-surface">PAGO</option>
            <option value="PENDENTE" className="bg-surface text-on-surface">PENDENTE</option>
            <option value="VENCIDO" className="bg-surface text-on-surface">VENCIDO</option>
          </select>

          <select
            className="bg-background/60 border border-surface-variant text-on-surface text-sm rounded-lg px-3 py-2 outline-none focus:border-primary/60 hover:bg-surface-variant/30 transition-colors duration-150"
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
          >
            <option value="TODOS" className="bg-surface text-on-surface">Todos os Meses</option>
            {availableMonths.map(m => (
              <option key={m.value} value={m.value} className="bg-surface text-on-surface">{m.label}</option>
            ))}
          </select>

          <select
            className="bg-background/60 border border-surface-variant text-on-surface text-sm rounded-lg px-3 py-2 outline-none focus:border-primary/60 hover:bg-surface-variant/30 transition-colors duration-150"
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
          >
            <option value="TODOS" className="bg-surface text-on-surface">Todos os Anos</option>
            {availableYears.map(y => (
              <option key={y} value={y || ''} className="bg-surface text-on-surface">{y}</option>
            ))}
          </select>

          <select
            className={cn(
              "bg-background/60 border text-on-surface text-sm rounded-lg px-3 py-2 outline-none focus:border-primary/60 hover:bg-surface-variant/30 transition-colors duration-150",
              specialFilter !== 'TODOS' ? "border-secondary/60 text-secondary font-bold" : "border-surface-variant"
            )}
            value={specialFilter}
            onChange={(e) => setSpecialFilter(e.target.value)}
          >
            <option value="TODOS" className="bg-surface text-on-surface font-normal">Sem Filtro Especial</option>
            <option value="due_soon" className="bg-surface text-on-surface font-normal">Vencem em 7 dias</option>
            <option value="due_15" className="bg-surface text-on-surface font-normal">Vencem em 15 dias</option>
            <option value="due_30" className="bg-surface text-on-surface font-normal">Vencem em 30 dias</option>
            <option value="missing_bank_paid" className="bg-surface text-on-surface font-normal">Pagos sem banco</option>
            <option value="missing_supplier" className="bg-surface text-on-surface font-normal">Fornecedor faltando</option>
            <option value="missing_company" className="bg-surface text-on-surface font-normal">Empresa faltando</option>
            <option value="missing_account" className="bg-surface text-on-surface font-normal">Conta contábil faltando</option>
            <option value="incomplete_registration" className="bg-surface text-on-surface font-normal">Cadastro incompleto</option>
          </select>

          <button
            onClick={() => setSortOrder(o => o === 'desc' ? 'asc' : 'desc')}
            className="bg-background/60 border border-surface-variant text-on-surface-variant text-xs font-semibold px-3 py-2 rounded-lg hover:bg-surface-variant/30 hover:text-on-surface transition-colors duration-150 whitespace-nowrap"
            title={sortOrder === 'desc' ? 'Mais recentes primeiro' : 'Mais antigos primeiro'}
          >
            {sortOrder === 'desc' ? '↓ Recentes' : '↑ Antigos'}
          </button>

        </div>
        <div className="flex flex-wrap gap-2 justify-end">
          {selectedMap.size > 0 && (
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => onMarkAsPaidBatch(selectedTxs)}
                className="bg-primary/20 border border-primary/40 text-primary px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 hover:bg-primary/30 transition-colors duration-150 whitespace-nowrap"
              >
                <Check size={18} strokeWidth={3} /> Receber {selectedMap.size} selecionado{selectedMap.size > 1 ? 's' : ''} – {formatBRL(selectedTotal)}
              </button>
              <button
                type="button"
                onClick={() => setSelectedMap(new Map())}
                title="Limpar seleção"
                className="p-2 rounded-lg border border-white/10 text-on-surface-variant hover:text-rose-400 hover:border-rose-400/40 hover:bg-rose-500/10 transition"
              >
                <X size={15} />
              </button>
            </div>
          )}
          <button
            onClick={() => setShowNewTxModal(true)}
            className="bg-primary text-white px-5 py-2 rounded-lg text-xs font-bold flex items-center gap-2 hover:bg-primary-dark transition-colors duration-150 whitespace-nowrap shadow-lg shadow-primary/15"
          >
            <Plus size={18} strokeWidth={3} /> Novo Lançamento
          </button>
        </div>

        </div>
      </div>

      {/* Mobile: cards */}
      <div className="space-y-3 md:hidden">
        {filtered.length === 0 ? (
          <div className="glass-card p-8 text-center text-on-surface-variant italic text-sm">
            Nenhum lançamento encontrado.
          </div>
        ) : (
          paginated.map((tx) => (
            <div key={tx.id} className={cn(
              "glass-card p-4 border-l-4",
              tx.status === 'PAGO' && "border-primary/60",
              tx.status === 'PENDENTE' && "border-secondary/60",
              tx.status === 'VENCIDO' && "border-tertiary/60"
            )}>
              <div className="flex justify-between items-start gap-2 mb-2">
                {tx.status !== 'PAGO' && (
                  <input
                    type="checkbox"
                    checked={selectedMap.has(tx.id)}
                    onChange={() => toggleSelect(tx)}
                    className="mt-1 accent-primary cursor-pointer"
                  />
                )}
                <span className="font-semibold text-sm leading-tight flex-1">
                  <div>{tx.fornecedor}</div>
                  {tx.numero_boleto && (
                    <div className="text-[10px] text-on-surface-variant font-mono font-normal mt-0.5" title="Número do Boleto/Título">
                      Doc: {tx.numero_boleto}
                    </div>
                  )}
                </span>
                <div className="flex flex-col items-end">
                  <span className={cn(
                    "font-bold text-sm whitespace-nowrap",
                    tx.valor < 0 ? "text-tertiary" : (isRevenueTransaction(tx) ? "text-success" : "text-primary")
                  )}>
                    {(Number(tx.valor || 0) + Number(tx.juros || 0)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  {Number(tx.juros) > 0 && (
                    <span className="text-[11px] text-tertiary font-normal">(inclui {Number(tx.juros).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })} juros)</span>
                  )}
                  {Number(tx.juros) < 0 && (
                    <span className="text-[11px] text-success font-normal">(desconto de {Number(Math.abs(tx.juros)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })})</span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-on-surface-variant mb-3">
                <span><span className="font-bold text-on-surface">Venc:</span> {toDisplayDate(tx.vencimento)}</span>
                {tx.pagamento && <span><span className="font-bold text-on-surface">Pago:</span> {toDisplayDate(tx.pagamento)}</span>}
                <span className="bg-primary/10 text-primary px-1.5 py-0.5 rounded">{tx.empresa}</span>
              </div>
              {tx.descricao && tx.descricao !== '-' && (
                <p className="text-[11px] text-on-surface-variant mb-3 truncate">{tx.descricao}</p>
              )}
              <div className="flex justify-between items-center">
                <span className={cn(
                  "text-[10px] font-bold px-2 py-0.5 rounded-full border",
                  tx.status === 'PAGO' && "bg-success/20 text-success border-success/30",
                  tx.status === 'PENDENTE' && "bg-secondary/20 text-secondary border-secondary/30",
                  tx.status === 'VENCIDO' && "bg-tertiary/20 text-tertiary border-tertiary/30"
                )}>
                  {tx.status}
                </span>
                <div className="flex gap-2">
                  {tx.status !== 'PAGO' && (
                    <button onClick={() => onMarkAsPaid(tx)} className="p-2 text-primary bg-primary/10 rounded-lg">
                      <Check size={16} />
                    </button>
                  )}
                  <button onClick={() => setEditingTx(tx)} className="p-2 text-on-surface-variant bg-surface-variant/40 rounded-lg">
                    <Edit size={16} />
                  </button>
                  <button onClick={() => deleteTransaction(tx.id)} className="p-2 text-tertiary bg-tertiary/10 rounded-lg">
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Desktop: table */}
      <div className="glass-card overflow-hidden hidden md:block">
        <div className="overflow-x-auto custom-scrollbar">
          <table className="w-full text-left min-w-[1100px]">
            <thead>
              <tr className="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant border-b border-surface-variant bg-surface">
                <th className="px-3 py-3 w-8 whitespace-nowrap text-center">
                  <input
                    type="checkbox"
                    checked={allPagePendingSelected}
                    onChange={toggleSelectAll}
                    className="accent-primary cursor-pointer"
                    title="Selecionar todos pendentes desta página"
                  />
                </th>
                <th className="px-3 py-3 whitespace-nowrap min-w-[140px] max-w-[180px]">Fornecedor</th>
                <th className="px-3 py-3 whitespace-nowrap w-28">Número / Título</th>
                <th className="px-3 py-3 whitespace-nowrap max-w-[200px]">Descrição</th>
                <th className="px-3 py-3 whitespace-nowrap w-32 text-right">Valor</th>
                <th className="px-3 py-3 whitespace-nowrap w-24 text-center">Status</th>
                <th className="px-3 py-3 whitespace-nowrap w-20 text-center">Empresa</th>
                <th className="px-3 py-3 whitespace-nowrap w-28 text-center">Vencimento</th>
                <th className="px-3 py-3 whitespace-nowrap w-28 text-center">Pagamento</th>
                <th className="px-3 py-3 whitespace-nowrap w-24 text-center">Conta</th>
                <th className="px-3 py-3 whitespace-nowrap w-20 sticky right-0 bg-surface z-10 border-l border-surface-variant shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.3)] text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="text-sm divide-y divide-surface-variant/80">
              {paginated.map((tx) => (
                <tr key={tx.id} className={cn("hover:bg-surface-variant/40 transition-colors", selectedMap.has(tx.id) && "bg-primary/5")}>
                  <td className="px-3 py-3 text-center">
                    {tx.status !== 'PAGO' && (
                      <input
                        type="checkbox"
                        checked={selectedMap.has(tx.id)}
                        onChange={() => toggleSelect(tx)}
                        className="accent-primary cursor-pointer"
                      />
                    )}
                  </td>
                  <td className="px-3 py-2.5 font-semibold max-w-[180px] truncate" title={tx.fornecedor}>
                    {tx.fornecedor}
                  </td>
                  <td className="px-3 py-2.5 text-on-surface-variant font-mono text-xs max-w-[120px] truncate" title={tx.numero_boleto || ''}>
                    {tx.numero_boleto || '-'}
                  </td>
                  <td className="px-3 py-2.5 text-on-surface-variant max-w-[200px] truncate" title={tx.descricao}>{tx.descricao}</td>
                  <td className={cn(
                    "px-3 py-3 font-bold text-right whitespace-nowrap",
                    tx.valor < 0 ? "text-tertiary" : (isRevenueTransaction(tx) ? "text-success" : "text-primary")
                  )}>
                    {(Number(tx.valor) + Number(tx.juros || 0)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    {Number(tx.juros) > 0 && (
                      <p className="text-[11px] text-tertiary font-normal">(inclui {Number(tx.juros).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })} juros)</p>
                    )}
                    {Number(tx.juros) < 0 && (
                      <p className="text-[11px] text-success font-normal">(desconto de {Number(Math.abs(tx.juros)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })})</p>
                    )}
                  </td>
                  <td className="px-3 py-3 text-center">
                    <span className={cn(
                      "text-[10px] font-bold px-2.5 py-0.5 rounded-full border inline-block whitespace-nowrap",
                      tx.status === 'PAGO' && "bg-success/20 text-success border-success/30",
                      tx.status === 'PENDENTE' && "bg-secondary/20 text-secondary border-secondary/30",
                      tx.status === 'VENCIDO' && "bg-tertiary/20 text-tertiary border-tertiary/30"
                    )}>
                      {tx.status}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-center">
                    <span className="bg-primary/10 text-primary text-[10px] px-2 py-0.5 rounded truncate max-w-[80px] inline-block text-center" title={tx.empresa}>
                      {tx.empresa}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-center font-mono text-xs whitespace-nowrap">{toDisplayDate(tx.vencimento)}</td>
                  <td className="px-3 py-3 text-center font-mono text-xs whitespace-nowrap">
                    {tx.pagamento ? (
                      <span className="text-emerald-400 font-semibold">{toDisplayDate(tx.pagamento)}</span>
                    ) : (
                      <span className="text-on-surface-variant/40">-</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-center text-[11px] uppercase tracking-wider text-on-surface-variant font-bold truncate max-w-[100px]" title={tx.banco}>{tx.banco || '-'}</td>
                  <td className="px-3 py-3 sticky right-0 bg-surface z-10 border-l border-surface-variant shadow-[-10px_0_15px_-3px_rgba(0,0,0,0.3)] group-hover:bg-surface-variant/20 transition-colors">
                    <div className="flex gap-1.5 justify-end">
                      {tx.status !== 'PAGO' && (
                        <button
                          onClick={() => onMarkAsPaid(tx)}
                          className="p-1.5 text-primary hover:bg-primary/10 rounded transition-colors"
                          title="Marcar como pago"
                        >
                          <Check size={16} />
                        </button>
                      )}
                      <button
                        onClick={() => setEditingTx(tx)}
                        className="p-1.5 text-on-surface-variant hover:bg-surface-variant/60 rounded transition-colors"
                        title="Editar"
                      >
                        <Edit size={16} />
                      </button>
                      <button
                        onClick={() => deleteTransaction(tx.id)}
                        className="p-1.5 text-tertiary hover:bg-tertiary/10 rounded transition-colors"
                        title="Excluir"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Paginação */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-4 pt-2">
          <span className="text-xs text-on-surface-variant">
            {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, filtered.length)} de {filtered.length} lançamentos (carregados)
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
              aria-label="Página anterior"
              className="p-2 rounded-lg bg-surface-variant/40 text-on-surface-variant disabled:opacity-30 hover:bg-surface-variant/60 transition-colors"
            >
              <ChevronLeft size={16} />
            </button>
            <span className="text-xs font-bold px-2">{page + 1} / {totalPages}</span>
            <button
              onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))}
              disabled={page === totalPages - 1}
              aria-label="Próxima página"
              className="p-2 rounded-lg bg-surface-variant/40 text-on-surface-variant disabled:opacity-30 hover:bg-surface-variant/60 transition-colors"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Carregar mais do Banco de Dados */}
      <div className="flex justify-center pt-4 border-t border-surface-variant">
        {hasMoreTransactions ? (
          <button
            onClick={() => onLoadMore?.(true, yearFilter, monthFilter, filter, statusFilter, parsedContaId, parsedEmpresa)}
            disabled={isLoadingMore}
            className="flex items-center gap-2 px-6 py-3 bg-primary/10 text-primary rounded-xl text-sm font-bold hover:bg-primary/20 transition disabled:opacity-50"
          >
            {isLoadingMore ? (
              <>
                <Loader2 size={18} className="animate-spin" /> Carregando do Banco...
              </>
            ) : (
              <>
                <RefreshCw size={18} /> Carregar mais registros do Banco de Dados
              </>
            )}
          </button>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <div className="text-xs text-on-surface bg-surface-variant/20 px-4 py-2.5 rounded-lg border border-surface-variant/30 flex items-center gap-2 font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
              Todos os registros deste filtro foram carregados ({filtered.length} no total)
            </div>
            {filtered.length === 0 && filter.trim().length >= 2 && (onQuickCreateSupplier || onOpenNewTxWithSupplier) && (
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {onQuickCreateSupplier && (
                  <button
                    type="button"
                    disabled={creatingQuickSupplier}
                    onClick={async () => {
                      setCreatingQuickSupplier(true);
                      try {
                        await onQuickCreateSupplier(filter.trim());
                      } finally {
                        setCreatingQuickSupplier(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 text-xs font-bold hover:bg-emerald-500/25 transition disabled:opacity-50"
                  >
                    {creatingQuickSupplier ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
                    Cadastrar fornecedor &quot;{filter.trim()}&quot;
                  </button>
                )}
                {onOpenNewTxWithSupplier && (
                  <button
                    type="button"
                    onClick={() => onOpenNewTxWithSupplier(filter.trim())}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary/15 border border-primary/35 text-primary text-xs font-bold hover:bg-primary/25 transition"
                  >
                    <Plus size={14} />
                    Novo lançamento para &quot;{filter.trim()}&quot;
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

LancamentosTab.displayName = 'LancamentosTab';
export default LancamentosTab;
