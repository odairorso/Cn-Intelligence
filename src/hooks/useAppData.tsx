import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { api, apiAuth, decodeJwtPayload } from '../api';
import type { Transaction, Supplier, Bank, ContaContabil, CentroCusto } from '../types';
import { DEFAULT_COMPANIES } from '../lib/constants';
import { normalizeCompanyKey, formatBRL, toInputDate, todayInputDate } from '../lib/utils';

// ── Cache helpers (localStorage) ─────────────────────────────────────────────
const CACHE_PREFIX = 'cn_cache_';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutos

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

// Camada em memória por cima do localStorage: evita repetir JSON.parse na
// leitura e mantém a escrita fora do caminho crítico (a lista de fornecedores
// pode ter milhares de itens e travava 20-80 ms no boot).
const memCache = new Map<string, CacheEntry<unknown>>();

function getCache<T>(key: string): T | null {
  const hit = memCache.get(key) as CacheEntry<T> | undefined;
  if (hit) {
    if (Date.now() - hit.timestamp <= CACHE_TTL_MS) return hit.data;
    memCache.delete(key);
  }
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const entry: CacheEntry<T> = JSON.parse(raw);
    if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
      localStorage.removeItem(CACHE_PREFIX + key);
      return null;
    }
    memCache.set(key, entry as CacheEntry<unknown>);
    return entry.data;
  } catch {
    return null;
  }
}

function setCache<T>(key: string, data: T): void {
  const entry: CacheEntry<T> = { data, timestamp: Date.now() };
  memCache.set(key, entry as CacheEntry<unknown>);
  // Persistência adiada: não bloqueia a resposta da requisição.
  const persist = () => {
    try {
      localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
    } catch { /* ignore */ }
  };
  if (typeof (window as any).requestIdleCallback === 'function') {
    (window as any).requestIdleCallback(persist, { timeout: 2000 });
  } else {
    window.setTimeout(persist, 0);
  }
}

function clearCache(key: string): void {
  memCache.delete(key);
  try {
    localStorage.removeItem(CACHE_PREFIX + key);
  } catch { /* ignore */ }
}


const API_BASE = '/api';

// --------------------------------------------------------------
// Estado global da aplicação
// --------------------------------------------------------------
interface AppDataState {
  transactions: Transaction[];
  transactionPage: number;
  hasMoreTransactions: boolean;
  loadingTransactions: boolean;
  suppliers: Supplier[];
  banks: Bank[];
  contasContabeis: ContaContabil[];
  centrosCusto: CentroCusto[];
  boletoPatterns: any[];
  globalStats: any;
  activeFilters: {
    year: string;
    month: string;
    search: string;
    tipo: string;
    empresa: string;
    status: string;
    conta_contabil_id: number | undefined;
  };
  isAuthorized: boolean;
  userEmail: string | null;
  displayName: string | null;
  balance: number;
  companyOptions: string[];
  notification: { message: string; type: 'success' | 'error' | 'info' } | null;
  isLoading: boolean;
  isLoadingMore: boolean;
}

interface AppDataProviderProps {
  children: React.ReactNode;
}

type AppDataActions = {
  login: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  fetchTransactions: (append?: boolean, year?: string, month?: string, search?: string, tipo?: string, options?: any) => Promise<void>;
  setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
  addTransaction: (tx: Partial<Transaction>) => Promise<void>;
  updateTransaction: (id: string, data: Partial<Transaction>) => Promise<void>;
  deleteTransaction: (id: string) => Promise<void>;
  loadMoreTransactions: () => Promise<void>;
  markAsPaidBatch: (itemsOrIds: (string | { id: string; juros?: number })[], banco?: string, dataPagamento?: string, options?: { unificar?: boolean; agruparExtrato?: boolean; descricao?: string; empresa?: string }) => Promise<void>;
  undoUnifyBatch: (id: string) => Promise<void>;
  importOFX: (ofxData: any[]) => Promise<void>;
  fixReceitasTipo: () => Promise<number>;
  dedupeMovimentos: () => Promise<number>;
  searchTransactions: (query: string) => Promise<void>;
  fetchSuppliers: (force?: boolean) => Promise<void>;
  addSupplier: (supplier: Omit<Supplier, 'id'>) => Promise<void>;
  updateSupplier: (id: string, data: Partial<Supplier>) => Promise<void>;
  deleteSupplier: (id: string) => Promise<void>;
  mergeSuppliers: (target: string, aliases: string[]) => Promise<{ updated: number; removed: number }>;
  mergeSuppliersAuto: () => Promise<{ updated: number; removed: number }>;
  syncSuppliers: () => Promise<void>;
  fetchBanks: (force?: boolean) => Promise<void>;
  addBank: (bank: Omit<Bank, 'id'>) => Promise<void>;
  updateBank: (id: string, data: Partial<Bank>) => Promise<void>;
  deleteBank: (id: string) => Promise<void>;
  fetchContasContabeis: () => Promise<void>;
  fetchCentrosCusto: () => Promise<void>;
  fetchBoletoPatterns: (force?: boolean) => Promise<void>;
  saveBoletoPattern: (data: Record<string, any>) => Promise<void>;
  deleteBoletoPattern: (id: number) => Promise<void>;
  fetchStats: (year?: string, period?: string, empresa?: string, tipo?: string, status?: string, search?: string, startDate?: string, endDate?: string) => Promise<void>;
  setupTables: () => Promise<void>;
  exportBackup: () => Promise<void>;
  addCompanyOption: (name: string) => void;
  removeCompanyOption: (name: string) => void;
  updateCompanyOption: (oldName: string, newName: string) => void;
  showNotification: (message: string, type?: 'success' | 'error' | 'info') => void;
  extractBoleto: (text?: string, fileName?: string) => Promise<void>;
  importBoletoOFX: (ofxData: any[]) => Promise<void>;
};

type AppDataContextValue = {
  state: AppDataState;
  actions: AppDataActions;
};

const AppDataContext = createContext<AppDataContextValue | null>(null);

// Contextos separados para subscriptions otimizadas
// - useDataContext: apenas dados (transactions, suppliers, etc.)
// - useUIContext: apenas UI (auth, loading, notificações, etc.)
const DataSubContext = createContext<Pick<AppDataState, 'transactions' | 'suppliers' | 'banks' | 'contasContabeis' | 'centrosCusto' | 'boletoPatterns' | 'globalStats' | 'loadingTransactions' | 'isLoadingMore' | 'hasMoreTransactions'> | null>(null);
const UISubContext = createContext<Pick<AppDataState, 'isAuthorized' | 'userEmail' | 'displayName' | 'companyOptions' | 'notification' | 'isLoading' | 'balance' | 'activeFilters'> | null>(null);

// Hooks otimizados: só re-renderizam quando o contexto específico muda
export const useDataContext = () => {
  const ctx = useContext(DataSubContext);
  if (!ctx) throw new Error('useDataContext must be used within AppDataProvider');
  return ctx;
};

export const useUIContext = () => {
  const ctx = useContext(UISubContext);
  if (!ctx) throw new Error('useUIContext must be used within AppDataProvider');
  return ctx;
};

// --------------------------------------------------------------
// Helper: obter UID do JWT (sem fallback para 'guest')
// --------------------------------------------------------------
const getAuthenticatedUid = (): string | null => {
  return apiAuth.getUid();
};

export const AppDataProvider = ({ children }: AppDataProviderProps) => {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [transactionPage, setTransactionPage] = useState(0);
  const [hasMoreTransactions, setHasMoreTransactions] = useState(true);
  const [loadingTransactions, setLoadingTransactions] = useState(false);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [contasContabeis, setContasContabeis] = useState<ContaContabil[]>([]);
  const [centrosCusto, setCentrosCusto] = useState<CentroCusto[]>([]);
  const [boletoPatterns, setBoletoPatterns] = useState<any[]>([]);
  const [globalStats, setGlobalStats] = useState<any>(null);
  const [activeFilters, setActiveFilters] = useState({
    year: 'TODOS',
    month: 'TODOS',
    search: '',
    tipo: 'TODOS',
    empresa: 'TODOS',
    status: 'TODOS',
    conta_contabil_id: undefined as number | undefined,
  });
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [balance, setBalance] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [companyOptions, setCompanyOptions] = useState<string[]>(() => {
    try {
      const keys = ['cn_company_options', 'cn_companyOptions', 'companyOptions', 'cn_companies'];
      for (const k of keys) {
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
      return DEFAULT_COMPANIES;
    } catch {
      return DEFAULT_COMPANIES;
    }
  });
  const [notification, setNotification] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const companiesRef = useRef<string[]>(companyOptions);
  const abortControllerRef = useRef<AbortController | null>(null);
  const transactionPageRef = useRef(0);

  companiesRef.current = companyOptions;

  // --------------------------------------------------------------
  // Persistência
  // --------------------------------------------------------------
  const saveCompanies = (list: string[]) => {
    companiesRef.current = list;
    setCompanyOptions(list);
    try { localStorage.setItem('cn_company_options', JSON.stringify(list)); } catch { /* ignore */ }
  };

  const loadCompanies = () => {
    try {
      const keys = ['cn_company_options', 'cn_companyOptions', 'companyOptions', 'cn_companies'];
      for (const k of keys) {
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setCompanyOptions(parsed);
          companiesRef.current = parsed;
          return;
        }
      }
    } catch { /* ignore */ }
  };

  // --------------------------------------------------------------
  // Verificar autenticação no mount
  // --------------------------------------------------------------
  useEffect(() => {
    loadCompanies();
    const verifySession = async () => {
      if (apiAuth.isAuthenticated()) {
        try {
          // Verifica se o cookie HttpOnly ainda está válido no servidor
          const user = await apiAuth.checkSession();
          setIsAuthorized(true);
          setUserEmail(user.email || null);
          setDisplayName(user.name || user.email || null);
        } catch {
          setIsAuthorized(false);
          setUserEmail(null);
          setDisplayName(null);
        }
      }
    };
    verifySession();
  }, []);

  const notificationTimerRef = useRef<number | null>(null);

  const showNotification = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setNotification({ message, type });
    // Sem limpar o timer anterior, uma notificação antiga apagava a nova
    // 3 s depois; e o timeout podia rodar com o componente já desmontado.
    if (notificationTimerRef.current) window.clearTimeout(notificationTimerRef.current);
    notificationTimerRef.current = window.setTimeout(() => {
      setNotification(null);
      notificationTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => () => {
    if (notificationTimerRef.current) window.clearTimeout(notificationTimerRef.current);
  }, []);

  const addCompanyOption = useCallback((name: string) => {
    const trimmed = String(name || '').trim();
    if (!trimmed) return;
    const key = normalizeCompanyKey(trimmed);
    const existing = companiesRef.current || [];
    if (existing.some((c) => normalizeCompanyKey(c) === key)) return;
    saveCompanies([...existing, trimmed]);
  }, []);

  const removeCompanyOption = useCallback((name: string) => {
    const key = normalizeCompanyKey(name);
    const existing = companiesRef.current || [];
    saveCompanies(existing.filter((c) => normalizeCompanyKey(c) !== key));
  }, []);

  const updateCompanyOption = useCallback((oldName: string, newName: string) => {
    const fromKey = normalizeCompanyKey(oldName);
    const to = String(newName || '').trim();
    if (!to) return;
    const toKey = normalizeCompanyKey(to);
    const existing = companiesRef.current || [];
    const idx = existing.findIndex((c) => normalizeCompanyKey(c) === fromKey);
    if (idx === -1) return;
    if (existing.some((c, i) => i !== idx && normalizeCompanyKey(c) === toKey)) return;
    const next = existing.slice();
    next[idx] = to;
    saveCompanies(next);
  }, []);

  // --------------------------------------------------------------
  // Auth actions
  // --------------------------------------------------------------
  const login = useCallback(async (email: string, password: string) => {
    try {
      const data = await apiAuth.login(email, password);
      if (data.user) {
        setIsAuthorized(true);
        setUserEmail(data.user.email || null);
        setDisplayName(data.user.name || data.user.email || null);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, []);

  const logout = useCallback(() => {
    apiAuth.logout();
    setIsAuthorized(false);
    setUserEmail(null);
    setDisplayName(null);
    setTransactions([]);
    setSuppliers([]);
    setBanks([]);
    setContasContabeis([]);
    setCentrosCusto([]);
    setGlobalStats(null);
    setTransactionPage(0);
    setHasMoreTransactions(true);
    setNotification(null);
  }, []);

  // ─── Interceptar erros 401 centrais ──────────────────────────────────
  useEffect(() => {
    const handleUnauthorized = () => {
      logout();
      showNotification('Sessão expirada. Faça login novamente.', 'error');
    };
    window.addEventListener('cn-unauthorized', handleUnauthorized);
    return () => {
      window.removeEventListener('cn-unauthorized', handleUnauthorized);
    };
  }, [logout, showNotification]);

  // --------------------------------------------------------------
  // Fetch Transactions
  // --------------------------------------------------------------
  const lastFiltersRef = useRef<{ year?: string; month?: string; search?: string; tipo?: string; options?: any }>({});
  // Geração da busca: garante que uma resposta atrasada (filtro antigo) não
  // sobrescreva a lista atual.
  const fetchGenerationRef = useRef(0);

  const fetchTransactions = useCallback(async (append = false, year?: string, month?: string, search?: string, tipo?: string, options?: any) => {
    if (!apiAuth.isAuthenticated()) {
      showNotification('Faça login para acessar os dados.', 'error');
      return;
    }
    const generation = append ? fetchGenerationRef.current : ++fetchGenerationRef.current;
    try {
      setLoadingTransactions(true);

      // Preservar filtros anteriores se for chamada de atualização sem parâmetros (ex: pós-criação ou syncSuppliers)
      const activeYear = year !== undefined ? year : (!append ? lastFiltersRef.current.year : undefined);
      const activeMonth = month !== undefined ? month : (!append ? lastFiltersRef.current.month : undefined);
      const activeSearch = search !== undefined ? search : (!append ? lastFiltersRef.current.search : undefined);
      const activeTipo = tipo !== undefined ? tipo : (!append ? lastFiltersRef.current.tipo : undefined);
      const activeOptions = options !== undefined ? options : (!append ? lastFiltersRef.current.options : undefined);

      if (!append) {
        lastFiltersRef.current = {
          year: activeYear,
          month: activeMonth,
          search: activeSearch,
          tipo: activeTipo,
          options: activeOptions,
        };
      }

      const limit = activeOptions?.limit || 100;
      const offset = append ? transactionPageRef.current * limit : 0;
      const data = await api.getTransactions(
        limit,
        offset,
        activeYear,
        activeMonth,
        activeSearch,
        activeTipo,
        activeOptions?.empresa,
        activeOptions?.status,
        activeOptions?.conta_contabil_id,
        activeOptions?.startDate,
        activeOptions?.endDate
      );
      const list = Array.isArray(data) ? data : [];
      // Chegou uma resposta de uma busca que já foi substituída: descarta.
      if (generation !== fetchGenerationRef.current) return;
      if (append) {
        setTransactions((prev) => {
          const existingIds = new Set(prev.map(t => String(t.id)));
          const newItems = list.filter(t => !existingIds.has(String(t.id)));
          return [...prev, ...newItems];
        });
        transactionPageRef.current += 1;
        setTransactionPage(transactionPageRef.current);
      } else {
        setTransactions(list);
        transactionPageRef.current = 1;
        setTransactionPage(1);
      }
      setHasMoreTransactions(list.length >= limit);
    } catch (err: any) {
      if (generation !== fetchGenerationRef.current) return;
      if (err.message?.includes('Autenticação')) {
        setIsAuthorized(false);
        showNotification('Sessão expirada. Faça login novamente.', 'error');
      } else {
        showNotification(err.message || 'Erro ao carregar transações.', 'error');
      }
    } finally {
      if (generation === fetchGenerationRef.current) setLoadingTransactions(false);
    }
  }, [showNotification]);

  const loadingMoreRef = useRef(false);

  const loadMoreTransactions = useCallback(async () => {
    // Trava síncrona: dois cliques rápidos incrementavam a página duas vezes
    // e uma página era pulada (offset avançava sem o append correspondente).
    if (loadingMoreRef.current || loadingTransactions || !hasMoreTransactions) return;
    loadingMoreRef.current = true;
    setIsLoadingMore(true);
    try {
      await fetchTransactions(
        true,
        lastFiltersRef.current.year,
        lastFiltersRef.current.month,
        lastFiltersRef.current.search,
        lastFiltersRef.current.tipo,
        lastFiltersRef.current.options
      );
    } finally {
      loadingMoreRef.current = false;
      setIsLoadingMore(false);
    }
  }, [fetchTransactions, loadingTransactions, hasMoreTransactions]);



  // --------------------------------------------------------------
  // Mark as Paid
  // --------------------------------------------------------------
  const markAsPaid = useCallback(async (
    id: string,
    banco?: string,
    pagamento?: string,
    partialData?: {
      valorPago: number;
      saldoRestante: number;
      novoVencimentoSaldo: string;
      originalTx: Transaction;
    }
  ) => {
    const today = todayInputDate();
    const dataPagamento = pagamento || today;

    if (partialData && partialData.saldoRestante > 0) {
      const { valorPago, saldoRestante, novoVencimentoSaldo, originalTx } = partialData;

      // 1. Atualiza o lançamento original com o valor parcial recebido e marca como PAGO
      const updatedOriginal = await api.updateTransaction(id, {
        status: 'PAGO',
        banco: banco,
        pagamento: dataPagamento,
        valor: valorPago,
      });

      // 2. Cria o novo lançamento correspondente ao saldo restante com status PENDENTE
      const originalDesc = originalTx.descricao || '';
      const novaDescricao = originalDesc.includes('(Saldo Parcial)')
        ? originalDesc
        : `${originalDesc} (Saldo Parcial)`.trim();

      const novoNumeroBoleto = originalTx.numero_boleto
        ? `${originalTx.numero_boleto}-PARC2`
        : undefined;

      const createdRemainder = await api.createTransaction({
        uid: originalTx.uid,
        fornecedor: originalTx.fornecedor,
        descricao: novaDescricao,
        empresa: originalTx.empresa,
        vencimento: toInputDate(novoVencimentoSaldo || originalTx.vencimento),
        valor: saldoRestante,
        status: 'PENDENTE',
        tipo: originalTx.tipo,
        banco: originalTx.banco || '',
        numero_boleto: novoNumeroBoleto,
        conta_contabil_id: originalTx.conta_contabil_id,
      });

      // 3. Atualiza a lista de transações no estado local
      setTransactions((prev) => [
        createdRemainder,
        ...prev.map((t) => (String(t.id) === String(id) ? { ...t, ...updatedOriginal, valor: valorPago } : t))
      ]);

      showNotification(`Baixa parcial de ${formatBRL(valorPago)} confirmada! Saldo restante de ${formatBRL(saldoRestante)} gerado.`, 'success');
    } else {
      const updated = await api.updateTransaction(id, {
        status: 'PAGO',
        banco: banco,
        pagamento: dataPagamento,
      });
      setTransactions((prev) => prev.map((t) => (String(t.id) === String(id) ? { ...t, ...updated } : t)));
      showNotification('Marcado como pago!', 'success');
    }
  }, [showNotification]);

  const markAsPaidBatch = useCallback(async (
    itemsOrIds: (string | { id: string; juros?: number })[],
    banco?: string,
    dataPagamento?: string,
    options?: { unificar?: boolean; agruparExtrato?: boolean; descricao?: string; empresa?: string }
  ) => {
    if (!Array.isArray(itemsOrIds) || itemsOrIds.length === 0) return;
    const items = itemsOrIds.map(item => (typeof item === 'string' ? { id: item } : item));
    const ids = items.map(i => String(i.id));
    // Só envia juros de quem tem valor explícito; enviar 0 para todos
    // apagava descontos/acréscimos já lançados no título.
    const jurosMap = Object.fromEntries(
      items
        .filter(i => i.juros !== undefined && i.juros !== null)
        .map(i => [String(i.id), Number(i.juros) || 0])
    );

    const today = todayInputDate();
    const dataPag = dataPagamento || today;
    const result = await api.updateTransactionsBatch(items, banco || '', dataPag, options);

    if (options?.unificar && result?.unifiedTransaction) {
      const unifiedTx = result.unifiedTransaction;
      setTransactions((prev) => [
        unifiedTx,
        ...prev.filter((t) => !ids.includes(String(t.id)))
      ]);
      showNotification(`${ids.length} parcelas unificadas em 1 pagamento com sucesso!`, 'success');
      return;
    }

    setTransactions((prev) => prev.map((t) => {
      const idStr = String(t.id);
      if (ids.includes(idStr)) {
        const jurosVal = jurosMap[idStr] !== undefined ? jurosMap[idStr] : (t.juros || 0);
        return {
          ...t,
          status: 'PAGO',
          banco: banco || t.banco,
          pagamento: dataPag,
          juros: jurosVal,
          ...(result?.agrupadoExtrato
            ? {
                lote_pagamento_id: result.lote_pagamento_id || null,
                lote_pagamento_descricao: result.lote_pagamento_descricao || null,
              }
            : {}),
        };
      }
      return t;
    }));
    showNotification(
      result?.agrupadoExtrato
        ? `${ids.length} lançamento(s) baixados individualmente e agrupados em 1 linha no extrato do banco!`
        : `${ids.length} lançamento(s) marcados como pagos!`,
      'success'
    );
  }, [showNotification]);

  // --------------------------------------------------------------
  // Fix Receitas Tipo
  // --------------------------------------------------------------
  const fixReceitasTipo = useCallback(async () => {
    if (!apiAuth.isAuthenticated()) return 0;
    try {
      const res = await fetchWithSecurity(`${API_BASE}?route=fix-receitas-tipo`, { method: 'POST' });
      if (!res.ok) return 0;
      const data = await res.json();
      return data.updated || 0;
    } catch {
      return 0;
    }
  }, []);

  const dedupeMovimentos = useCallback(async () => {
    if (!apiAuth.isAuthenticated()) return 0;
    try {
      const res = await fetchWithSecurity(`${API_BASE}?route=transactions-dedupe-movimentos`, { method: 'DELETE' });
      if (!res.ok) return 0;
      const data = await res.json();
      return data.count || 0;
    } catch {
      return 0;
    }
  }, []);

  // --------------------------------------------------------------
  // Search Transactions
  // --------------------------------------------------------------
  const searchTransactions = useCallback(async (query: string) => {
    await fetchTransactions(false, undefined, undefined, query);
  }, [fetchTransactions]);

  // --------------------------------------------------------------
  // Fetch Suppliers
  // --------------------------------------------------------------
  const fetchSuppliers = useCallback(async (force = false) => {
    if (!apiAuth.isAuthenticated()) return;
    try {
      const cacheKey = `suppliers_${apiAuth.getUid()}`;
      if (!force) {
        const cached = getCache<Supplier[]>(cacheKey);
        if (cached) {
          setSuppliers(cached);
          return;
        }
      }
      const data = await api.getSuppliers(force);
      const list = Array.isArray(data) ? data : [];
      setSuppliers(list);
      setCache(cacheKey, list);
    } catch (err: any) {
      if (err.message?.includes('Autenticação')) setIsAuthorized(false);
      else showNotification(err.message || 'Erro ao carregar fornecedores.', 'error');
    }
  }, [showNotification]);

  const addSupplier = useCallback(async (supplier: Omit<Supplier, 'id'>) => {
    await api.createSupplier(supplier);
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await fetchSuppliers(true);
    showNotification('Fornecedor criado!', 'success');
  }, [fetchSuppliers, showNotification]);

  const updateSupplier = useCallback(async (id: string, data: Partial<Supplier>) => {
    await api.updateSupplier(id, data);
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await fetchSuppliers(true);
    showNotification('Fornecedor atualizado!', 'success');
  }, [fetchSuppliers, showNotification]);

  const deleteSupplier = useCallback(async (id: string) => {
    await api.deleteSupplier(id);
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await fetchSuppliers(true);
    showNotification('Fornecedor excluído!', 'success');
  }, [fetchSuppliers, showNotification]);

  const mergeSuppliers = useCallback(async (target: string, aliases: string[]) => {
    const result = await api.mergeSuppliers(target, aliases);
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await fetchSuppliers(true);
    showNotification('Fornecedores mesclados!', 'success');
    return result;
  }, [fetchSuppliers, showNotification]);

  const mergeSuppliersAuto = useCallback(async () => {
    const result = await api.mergeSuppliersAuto();
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await fetchSuppliers(true);
    showNotification('Merge automático concluído!', 'success');
    return result;
  }, [fetchSuppliers, showNotification]);

  const syncSuppliers = useCallback(async () => {
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await fetchSuppliers(true);
    await fetchTransactions();
  }, [fetchSuppliers, fetchTransactions]);

  // --------------------------------------------------------------
  // Fetch Banks
  // --------------------------------------------------------------
  const fetchBanks = useCallback(async (force = false) => {
    if (!apiAuth.isAuthenticated()) return;
    try {
      // Respeita o parâmetro: sem force, o navegador pode reutilizar o cache.
      const data = await api.getBanks(force);
      const list = Array.isArray(data) ? data : [];
      setBanks(list);
      setBalance(list.reduce((acc, b) => acc + (Number(b.saldo) || 0), 0));
    } catch (err: any) {
      if (err.message?.includes('Autenticação')) setIsAuthorized(false);
      else showNotification(err.message || 'Erro ao carregar bancos.', 'error');
    }
  }, [showNotification]);

  // --------------------------------------------------------------
  // Add/Update/Delete Transaction (with Suppliers Cache Sync)
  // --------------------------------------------------------------
  const addTransaction = useCallback(async (tx: Partial<Transaction>) => {
    const data = await api.createTransaction(tx as any);
    setTransactions((prev) => [data, ...prev]);
    clearCache(`suppliers_${apiAuth.getUid()}`);
    // Em paralelo; e o saldo bancário só muda quando o lançamento já entra pago.
    await Promise.all([
      fetchSuppliers(true),
      tx.status === 'PAGO' ? fetchBanks(true) : Promise.resolve(),
    ]);
    showNotification('Lançamento criado com sucesso!', 'success');
  }, [fetchSuppliers, fetchBanks, showNotification]);

  const updateTransaction = useCallback(async (id: string, data: Partial<Transaction>) => {
    const updated = await api.updateTransaction(id, data);
    setTransactions((prev) => prev.map((t) => (String(t.id) === String(id) ? { ...t, ...updated } : t)));
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await Promise.all([fetchSuppliers(true), fetchBanks(true)]);
    showNotification('Lançamento atualizado!', 'success');
  }, [fetchSuppliers, fetchBanks, showNotification]);

  const deleteTransaction = useCallback(async (id: string) => {
    await api.deleteTransaction(id);
    setTransactions((prev) => prev.filter((t) => String(t.id) !== id));
    clearCache(`suppliers_${apiAuth.getUid()}`);
    await Promise.all([fetchSuppliers(true), fetchBanks(true)]);
    showNotification('Lançamento excluído!', 'success');
  }, [fetchSuppliers, fetchBanks, showNotification]);

  const addBank = useCallback(async (bank: Omit<Bank, 'id'>) => {
    await api.createBank(bank);
    clearCache(`banks_${apiAuth.getUid()}`);
    await fetchBanks(true);
    showNotification('Banco criado!', 'success');
  }, [fetchBanks, showNotification]);

  const updateBank = useCallback(async (id: string, data: Partial<Bank>) => {
    await api.updateBank(id, data);
    clearCache(`banks_${apiAuth.getUid()}`);
    await fetchBanks(true);
    showNotification('Banco atualizado!', 'success');
  }, [fetchBanks, showNotification]);

  const deleteBank = useCallback(async (id: string) => {
    await api.deleteBank(id);
    clearCache(`banks_${apiAuth.getUid()}`);
    await fetchBanks(true);
    showNotification('Banco excluído!', 'success');
  }, [fetchBanks, showNotification]);

  // --------------------------------------------------------------
  // Fetch Contas Contábeis
  // --------------------------------------------------------------
  const fetchContasContabeis = useCallback(async () => {
    if (!apiAuth.isAuthenticated()) return;
    try {
      const data = await api.getContasContabeis();
      setContasContabeis(Array.isArray(data) ? data : []);
    } catch (err: any) {
      if (err.message?.includes('Autenticação')) setIsAuthorized(false);
      else showNotification(err.message || 'Erro ao carregar contas contábeis.', 'error');
    }
  }, [showNotification]);

  const fetchCentrosCusto = useCallback(async () => {
    if (!apiAuth.isAuthenticated()) return;
    try {
      const data = await api.getCentrosCusto();
      setCentrosCusto(Array.isArray(data) ? data : []);
    } catch (err: any) {
      if (err.message?.includes('Autenticação')) setIsAuthorized(false);
      else console.error('[fetchCentrosCusto]', err.message);
    }
  }, []);

  const fetchBoletoPatterns = useCallback(async (_force = false) => {
    if (!apiAuth.isAuthenticated()) return;
    try {
      const data = await api.getBoletoPatterns();
      setBoletoPatterns(Array.isArray(data) ? data : []);
    } catch (err: any) {
      console.error('[fetchBoletoPatterns]', err.message);
      setBoletoPatterns([]);
    }
  }, []);

  const saveBoletoPattern = useCallback(async (data: Record<string, any>) => {
    await api.saveBoletoPattern(data as any);
    await fetchBoletoPatterns(true);
  }, [fetchBoletoPatterns]);

  const deleteBoletoPattern = useCallback(async (id: number) => {
    await api.deleteBoletoPattern(id);
    await fetchBoletoPatterns(true);
  }, [fetchBoletoPatterns]);

  // --------------------------------------------------------------
  // Fetch Stats
  // --------------------------------------------------------------
  const fetchStats = useCallback(async (
    year?: string,
    period?: string,
    empresa?: string,
    tipo?: string,
    status?: string,
    search?: string,
    startDate?: string,
    endDate?: string,
    dateField?: 'vencimento' | 'pagamento'
  ) => {
    if (!apiAuth.isAuthenticated()) return;
    try {
      const data = await api.getStats(year, period, empresa, tipo, status, search, startDate, endDate, dateField);
      setGlobalStats(data);
    } catch (err: any) {
      if (err.message?.includes('Autenticação')) setIsAuthorized(false);
      else console.error('Erro ao buscar stats:', err.message);
    }
  }, []);

  // --------------------------------------------------------------
  // Setup Tables / Export Backup
  // --------------------------------------------------------------
  const setupTables = useCallback(async () => {
    await api.setupTables();
    showNotification('Tabelas criadas com sucesso!', 'success');
  }, [showNotification]);

  const exportBackup = useCallback(async () => {
    const blob = await api.exportBackup();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `backup-cn-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showNotification('Backup exportado!', 'success');
  }, [showNotification]);

  // --------------------------------------------------------------
  // Boleto / OFX
  // --------------------------------------------------------------
  const extractBoleto = useCallback(async (text?: string, fileName?: string) => {
    const data = await api.extractBoleto(text, fileName);
    return data;
  }, []);
  const undoUnifyBatch = useCallback(async (id: string) => {
    const result = await api.undoUnifyBatch(id);
    const restored = Array.isArray(result?.restoredTransactions) ? result.restoredTransactions : [];
    setTransactions((prev) => [
      ...restored,
      ...prev.filter((t) => String(t.id) !== String(id))
    ]);
    showNotification(result?.message || 'Unificação desfeita com sucesso!', 'success');
  }, [showNotification]);

  const importOFX = useCallback(async (ofxData: any[]) => {
    if (!apiAuth.isAuthenticated()) {
      showNotification('Faça login para importar.', 'error');
      return;
    }
    if (!ofxData.length) return;
    try {
      const txList = ofxData.map((row) => ({
        uid: apiAuth.getUid() || 'guest',
        fornecedor: row.fornecedor,
        descricao: `${row.descricao} [OFX:${row.fitid}]`,
        empresa: row.empresa,
        vencimento: row.vencimento,
        pagamento: row.status === 'PAGO' ? row.vencimento : (null as any),
        valor: Math.abs(row.trnamt),
        status: row.status,
        banco: row.banco || (null as any),
        tipo: row.tipo,
      }));

      if (txList.length === 1) {
        await api.createTransaction(txList[0]);
      } else {
        await api.createTransactionsBatch(txList as any);
      }

      clearCache(`suppliers_${apiAuth.getUid()}`);
      await fetchSuppliers(true);
      await fetchTransactions();
      showNotification(`${txList.length} lançamento(s) importado(s) com sucesso!`, 'success');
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
    }
  }, [fetchSuppliers, fetchTransactions, showNotification]);

  const importBoletoOFX = useCallback(async (ofxData: any[]) => {
    await importOFX(ofxData);
  }, [importOFX]);

  useEffect(() => {
    if (!isAuthorized) return;
    setIsLoading(true);
    // stats não entra aqui: o Dashboard busca ao montar (e a cada retorno de
    // aba), evitando a busca duplicada no boot e mantendo os KPIs frescos
    // após mutações (o provider não invalida stats).
    Promise.all([
      fetchSuppliers(),
      fetchBanks(),
      fetchContasContabeis(),
      fetchCentrosCusto(),
      fetchBoletoPatterns(),
      fetchTransactions(),
    ])
      .finally(() => setIsLoading(false));
  }, [isAuthorized, fetchBanks, fetchBoletoPatterns, fetchCentrosCusto, fetchContasContabeis, fetchSuppliers, fetchTransactions]);

  // --------------------------------------------------------------
  // Provider - optimized with useMemo to prevent unnecessary re-renders
  // --------------------------------------------------------------
  const stateValue = useMemo(() => ({
    transactions, transactionPage, hasMoreTransactions,
    loadingTransactions, suppliers, banks, contasContabeis, centrosCusto, boletoPatterns, globalStats,
    activeFilters, isAuthorized, userEmail, displayName, balance,
    companyOptions, notification, isLoading, isLoadingMore,
  }), [
    transactions, transactionPage, hasMoreTransactions,
    loadingTransactions, suppliers, banks, contasContabeis, centrosCusto, boletoPatterns, globalStats,
    activeFilters, isAuthorized, userEmail, displayName, balance,
    companyOptions, notification, isLoading, isLoadingMore,
  ]);

  const actions = useMemo(() => ({
    login,
    logout,
    fetchTransactions,
    setTransactions,
    addTransaction,
    updateTransaction,
    deleteTransaction,
    loadMoreTransactions,
    markAsPaid,
    markAsPaidBatch,
    undoUnifyBatch,
    importOFX,
    fixReceitasTipo,
    dedupeMovimentos,
    searchTransactions,
    fetchSuppliers,
    addSupplier,
    updateSupplier,
    deleteSupplier,
    mergeSuppliers,
    mergeSuppliersAuto,
    syncSuppliers,
    fetchBanks,
    addBank,
    updateBank,
    deleteBank,
    fetchContasContabeis,
    fetchCentrosCusto,
    fetchBoletoPatterns,
    saveBoletoPattern,
    deleteBoletoPattern,
    fetchStats,
    setupTables,
    exportBackup,
    addCompanyOption,
    removeCompanyOption,
    updateCompanyOption,
    showNotification,
    extractBoleto,
    importBoletoOFX,
  }), [
    login, logout, fetchTransactions, setTransactions, addTransaction, updateTransaction,
    deleteTransaction, loadMoreTransactions, markAsPaid, markAsPaidBatch, undoUnifyBatch,
    importOFX, fixReceitasTipo, dedupeMovimentos, searchTransactions,
    fetchSuppliers, addSupplier, updateSupplier, deleteSupplier,
    mergeSuppliers, mergeSuppliersAuto, syncSuppliers,
    fetchBanks, addBank, updateBank, deleteBank,
    fetchContasContabeis, fetchCentrosCusto, fetchBoletoPatterns, saveBoletoPattern,
    deleteBoletoPattern, fetchStats, setupTables, exportBackup,
    addCompanyOption, removeCompanyOption, updateCompanyOption,
    showNotification, extractBoleto, importBoletoOFX,
  ]);

  const contextValue = useMemo(() => ({ state: stateValue, actions }), [stateValue, actions]);

  // Sub-contexts for optimized subscriptions
  const dataSubValue = useMemo(() => ({
    transactions, suppliers, banks, contasContabeis, centrosCusto, boletoPatterns, globalStats,
    loadingTransactions, isLoadingMore, hasMoreTransactions,
  }), [
    transactions, suppliers, banks, contasContabeis, centrosCusto, boletoPatterns, globalStats,
    loadingTransactions, isLoadingMore, hasMoreTransactions,
  ]);

  const uiSubValue = useMemo(() => ({
    isAuthorized, userEmail, displayName, companyOptions, notification, isLoading,
    balance, activeFilters,
  }), [
    isAuthorized, userEmail, displayName, companyOptions, notification, isLoading,
    balance, activeFilters,
  ]);

  return (
    <AppDataContext.Provider value={contextValue}>
      <DataSubContext.Provider value={dataSubValue}>
        <UISubContext.Provider value={uiSubValue}>
          {children}
        </UISubContext.Provider>
      </DataSubContext.Provider>
    </AppDataContext.Provider>
  );
};

export const useAppData = () => {
  const ctx = useContext(AppDataContext);
  if (!ctx) throw new Error('useAppData must be used within an AppDataProvider');
  return { ...ctx.state, ...ctx.actions };
};

export const fetchWithSecurity = async (url: string, options: RequestInit = {}) => {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>) || {},
  };
  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin' // Habilita o envio automático de cookies HttpOnly
  });
  // Mesmo tratamento de 401 da camada de API: sem isso, um token expirado
  // falhava silenciosamente nas rotinas de manutenção.
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('cn-unauthorized'));
  }
  return res;
};
