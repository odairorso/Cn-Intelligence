import type { Transaction, Supplier, Bank, ContaContabil, CentroCusto, Recorrencia, AuditLogEntry } from './types';

// O backend no Vercel usa api/index.js com roteamento por ?route=
const API_BASE = '/api';

// --------------------------------------------------------------
// Helpers de autenticação - Usuário salvo localmente (metadados públicos)
// O Token JWT em si fica seguro no cookie HttpOnly gerenciado pelo navegador.
// --------------------------------------------------------------
interface LocalUser {
  uid: string;
  email: string | null;
  display_name?: string | null;
  name?: string;
  role?: string;
}

const getUser = (): LocalUser | null => {
  try {
    const raw = localStorage.getItem('cn_user');
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const setUser = (user: LocalUser) => {
  try {
    localStorage.setItem('cn_user', JSON.stringify(user));
  } catch { /* ignore */ }
};

const removeUser = () => {
  try {
    localStorage.removeItem('cn_user');
  } catch { /* ignore */ }
};

export const decodeJwtPayload = (token: string): any => {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) {
      base64 += '=';
    }
    return JSON.parse(atob(base64));
  } catch {
    return null;
  }
};

const getUid = (): string | null => {
  const user = getUser();
  return user ? user.uid : null;
};

// Mantido apenas para compatibilidade de tipos no frontend
const getToken = (): string | null => null;

const buildHttpError = async (res: Response, fallback: string) => {
  const contentType = res.headers.get('content-type') || '';
  let err: Error;
  try {
    if (contentType.includes('application/json')) {
      const data = await res.json().catch(() => null);
      const message =
        (data && typeof data === 'object' && 'message' in data && typeof (data as any).message === 'string' && (data as any).message) ||
        (data && typeof data === 'object' && 'error' in data && typeof (data as any).error === 'string' && (data as any).error) ||
        null;
      err = new Error(message ? `${fallback}: ${message}` : `${fallback} (HTTP ${res.status})`);
    } else {
      const text = await res.text().catch(() => '');
      const compact = String(text || '').trim().slice(0, 400);
      err = new Error(compact ? `${fallback}: ${compact}` : `${fallback} (HTTP ${res.status})`);
    }
  } catch {
    err = new Error(`${fallback} (HTTP ${res.status})`);
  }
  (err as any).status = res.status;
  return err;
};

// --------------------------------------------------------------
// fetchWithSecurity — envia credenciais de mesma origem para carregar cookies HttpOnly
// --------------------------------------------------------------
export const fetchWithSecurity = (url: string, options: RequestInit = {}) => {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>) || {},
  };
  return fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin' // Habilita o envio automático de cookies HttpOnly
  }).then((response) => {
    const isAuthRoute = url.includes('route=auth-login') ||
                        url.includes('route=login') ||
                        url.includes('route=auth-google') ||
                        url.includes('route=auth-register') ||
                        url.includes('route=auth-google-register');

    if (response.status === 401 && !isAuthRoute) {
      try {
        localStorage.removeItem('cn_user');
      } catch { /* ignore */ }
      window.dispatchEvent(new CustomEvent('cn-unauthorized'));
    }
    return response;
  });
};

// --------------------------------------------------------------
// API Auth
// --------------------------------------------------------------
export const apiAuth = {
  async login(email: string, password: string): Promise<{ user: LocalUser }> {
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      const error = await buildHttpError(res, 'Falha no login');
      throw error;
    }
    const data = await res.json();
    if (data.user) setUser(data.user);
    // Token já salvo em cookie HttpOnly pelo servidor — não duplicar em localStorage
    return data;
  },

  async logout(): Promise<void> {
    try {
      await fetchWithSecurity(`${API_BASE}?route=auth-logout`, { method: 'POST' });
    } catch { /* ignore */ }
    removeUser();
  },

  async checkSession(): Promise<LocalUser> {
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-session`);
    if (!res.ok) {
      removeUser();
      throw new Error('Sessão expirada');
    }
    const data = await res.json();
    if (data.user) {
      setUser(data.user);
    }
    return data.user;
  },

  async register(name: string, email: string, password: string, companyPassword: string): Promise<boolean> {
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, email, password, companyPassword }),
    });
    if (!res.ok) {
      const error = await buildHttpError(res, 'Erro no cadastro');
      throw error;
    }
    return true;
  },

  async googleLogin(credential: string): Promise<{ success: boolean; registrationRequired?: boolean; email?: string; name?: string; user?: any }> {
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    if (!res.ok && res.status !== 400) {
      const error = await buildHttpError(res, 'Falha no login com Google');
      throw error;
    }
    const data = await res.json();
    if (data.user) setUser(data.user);
    // Token já salvo em cookie HttpOnly pelo servidor
    return data;
  },

  async googleRegister(email: string, name: string, companyPassword: string, credential: string): Promise<boolean> {
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-google-register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name, companyPassword, credential }),
    });
    if (!res.ok) {
      const error = await buildHttpError(res, 'Erro no cadastro com Google');
      throw error;
    }
    const data = await res.json();
    if (data.user) setUser(data.user);
    // Token já salvo em cookie HttpOnly pelo servidor
    return true;
  },

  getUid,
  getUser,
  isAuthenticated: (): boolean => {
    return getUser() !== null;
  },
  isAdmin: (): boolean => {
    const user = getUser();
    return user ? user.role === 'admin' : false;
  },
  getRole: (): string => {
    const user = getUser();
    return user?.role || 'financeiro';
  },
  canWrite: (): boolean => {
    const user = getUser();
    return Boolean(user && user.role !== 'consulta');
  },
};

// --------------------------------------------------------------
// API Endpoints
// --------------------------------------------------------------
export const api = {
  // ─── Transactions ──────────────────────────────────────────────────────────
  async getTransactions(
    limit?: number,
    offset?: number,
    year?: string,
    month?: string,
    search?: string,
    tipo?: string,
    empresa?: string,
    status?: string,
    conta_contabil_id?: number,
    startDate?: string,
    endDate?: string,
    dateField?: 'vencimento' | 'pagamento',
    signal?: AbortSignal,
    centro_custo_id?: number
  ): Promise<Transaction[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const params = new URLSearchParams();
    params.append('route', 'transactions');
    // UID extraído automaticamente pelo backend via JWT — não enviar no query
    if (limit) params.append('limit', String(limit));
    if (offset) params.append('offset', String(offset));
    if (year) params.append('year', year);
    if (month) params.append('month', month);
    if (search) params.append('search', search);
    if (tipo) params.append('tipo', tipo);
    if (empresa) params.append('empresa', empresa);
    if (status) params.append('status', status);
    if (typeof conta_contabil_id === 'number') params.append('conta_contabil_id', String(conta_contabil_id));
    if (typeof centro_custo_id === 'number') params.append('centro_custo_id', String(centro_custo_id));
    if (startDate) params.append('startDate', startDate);
    if (endDate) params.append('endDate', endDate);
    if (dateField) params.append('dateField', dateField);

    const res = await fetchWithSecurity(`${API_BASE}?${params.toString()}`, { signal });
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch transactions');
    return res.json();
  },

  async getStats(
    year?: string,
    period?: string,
    empresa?: string,
    tipo?: string,
    status?: string,
    search?: string,
    startDate?: string,
    endDate?: string,
    dateField?: 'vencimento' | 'pagamento'
  ): Promise<{
    kpis: {
      total_receitas: number;
      total_despesas: number;
      count_pagos: number;
      count_pendentes: number;
      count_vencidos: number;
      total_count: number;
    };
    monthlyFlux: Array<{
      month_num: number;
      receitas: number;
      despesas: number;
    }>;
    topSuppliers: Array<{
      name: string;
      value: number;
    }>;
  }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const params = new URLSearchParams();
    params.append('route', 'stats');
    if (year) params.append('year', year);
    if (period) params.append('period', period);
    if (empresa) params.append('empresa', empresa);
    if (tipo) params.append('tipo', tipo);
    if (status) params.append('status', status);
    if (search) params.append('search', search);
    if (startDate) params.append('startDate', startDate);
    if (endDate) params.append('endDate', endDate);
    if (dateField) params.append('dateField', dateField);

    const res = await fetchWithSecurity(`${API_BASE}?${params.toString()}`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch stats');
    return res.json();
  },

  async createTransaction(data: Omit<Transaction, 'id'>): Promise<Transaction> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=transactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) {
      if (res.status === 409) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || 'Boleto já lançado');
      }
      throw await buildHttpError(res, 'Falha ao criar lançamento');
    }
    return res.json();
  },

  async createTransactionsBatch(
    data: Omit<Transaction, 'id'>[]
  ): Promise<{ count?: number; blocked?: number; errors?: unknown[] }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=transactions-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to create transactions batch');
    // Devolve as contagens reais do servidor (201/207) para a UI relatar
    // count/blocked em vez de contar linhas apenas mapeadas.
    return res.json().catch(() => ({}));
  },

  async updateTransactionsBatch(
    itemsOrIds: (string | { id: string; juros?: number })[],
    banco: string,
    dataPagamento?: string,
    options?: { unificar?: boolean; agruparExtrato?: boolean; descricao?: string; empresa?: string }
  ): Promise<{
    message?: string;
    unificado?: boolean;
    agrupadoExtrato?: boolean;
    lote_pagamento_id?: string;
    lote_pagamento_descricao?: string;
    unifiedTransaction?: Transaction;
    unifiedIds?: string[];
  }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const items = itemsOrIds.map(item => (typeof item === 'string' ? { id: item } : item));
    const ids = items.map(i => i.id);
    // Só envia juros de quem realmente informou valor: enviar 0 para todos
    // apagava descontos/acréscimos já gravados no título.
    const jurosMap = Object.fromEntries(
      items
        .filter(i => i.juros !== undefined && i.juros !== null)
        .map(i => [i.id, Number(i.juros) || 0])
    );

    const res = await fetchWithSecurity(`${API_BASE}?route=transactions-batch-update`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids,
        items,
        jurosMap,
        banco,
        dataPagamento,
        unificar: options?.unificar,
        agruparExtrato: options?.agruparExtrato,
        descricaoUnificada: options?.descricao,
        empresa: options?.empresa,
      }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to update transactions batch');
    return await res.json();
  },

  async updateLotePagamento(
    lote_pagamento_id: string,
    data: { pagamento?: string; banco?: string; descricao?: string; desagrupar?: boolean }
  ): Promise<{ ok: boolean; updated: number; pagamento?: string; banco?: string; lote_pagamento_descricao?: string }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=transactions-lote-update`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lote_pagamento_id, ...data }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Falha ao atualizar lote de pagamento');
    return await res.json();
  },

  async undoUnifyBatch(id: string): Promise<{
    message?: string;
    removedUnifiedId: string;
    restoredTransactions: Transaction[];
  }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=transactions-unify-undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Falha ao desfazer unificação');
    return await res.json();
  },

  async updateTransaction(id: string, data: Partial<Transaction>): Promise<Transaction> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=transactions&id=${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to update transaction');
    return res.json();
  },

  async deleteTransaction(id: string): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=transactions&id=${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to delete transaction');
  },

  // ─── Suppliers ─────────────────────────────────────────────────────────────
  async getSuppliers(fresh?: boolean): Promise<Supplier[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const params = new URLSearchParams();
    params.append('route', 'suppliers');
    if (fresh) params.append('fresh', '1');
    const res = await fetchWithSecurity(`${API_BASE}?${params.toString()}`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch suppliers');
    return res.json();
  },

  async createSupplier(data: Omit<Supplier, 'id'>): Promise<Supplier> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=suppliers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to create supplier');
    return res.json();
  },

  async createSuppliersBatch(data: Omit<Supplier, 'id'>[]): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=suppliers-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to create suppliers batch');
  },

  async updateSupplier(id: string, data: Partial<Supplier>): Promise<Supplier> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=suppliers&id=${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to update supplier');
    return res.json();
  },

  async deleteSupplier(id: string): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=suppliers&id=${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to delete supplier');
  },

  async mergeSuppliers(target: string, aliases: string[]): Promise<{ updated: number; removed: number }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=suppliers-merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, aliases }),
    });
    if (!res.ok) throw new Error('Failed to merge suppliers');
    return res.json();
  },

  async mergeSuppliersAuto(): Promise<{ updated: number; removed: number }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=suppliers-merge-auto`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to auto-merge suppliers');
    return res.json();
  },

  // ─── Banks ─────────────────────────────────────────────────────────────────
  async getBanks(fresh?: boolean): Promise<Bank[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const params = new URLSearchParams();
    params.append('route', 'banks');
    if (fresh) params.append('fresh', '1');
    const res = await fetchWithSecurity(`${API_BASE}?${params.toString()}`, fresh ? { cache: 'no-store' } : {});
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch banks');
    return res.json();
  },

  async createBank(data: Omit<Bank, 'id'>): Promise<Bank> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=banks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to create bank');
    return res.json();
  },

  async updateBank(id: string, data: Partial<Bank>): Promise<Bank> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=banks&id=${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to update bank');
    return res.json();
  },

  async deleteBank(id: string): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=banks&id=${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to delete bank');
  },

  // ─── Contas Contábeis ──────────────────────────────────────────────────────
  async getContasContabeis(): Promise<ContaContabil[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=contas-contabeis`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch contas contabeis');
    return res.json();
  },

  async createContaContabil(data: { codigo: string; nome: string; tipo: 'RECEITA' | 'DESPESA' }): Promise<ContaContabil> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=contas-contabeis`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to create conta contábil');
    return res.json();
  },

  async updateContaContabil(id: number, data: Partial<ContaContabil>): Promise<ContaContabil> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=contas-contabeis&id=${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('Failed to update conta contábil');
    return res.json();
  },

  // ─── Centros de Custo ──────────────────────────────────────────────────────
  async getCentrosCusto(): Promise<CentroCusto[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=centros-custo`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch centros de custo');
    return res.json();
  },

  async createCentroCusto(data: { codigo: string; nome: string }): Promise<CentroCusto> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=centros-custo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to create centro de custo');
    return res.json();
  },

  async updateCentroCusto(id: number, data: Partial<CentroCusto>): Promise<CentroCusto> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=centros-custo&id=${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to update centro de custo');
    return res.json();
  },

  async deleteCentroCusto(id: number): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=centros-custo&id=${id}`, { method: 'DELETE' });
    if (!res.ok) throw await buildHttpError(res, 'Failed to delete centro de custo');
  },

  // ─── Recorrências ──────────────────────────────────────────────────────────
  async getRecorrencias(): Promise<Recorrencia[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=recorrencias`);
    if (!res.ok) throw await buildHttpError(res, 'Erro ao carregar recorrências');
    return res.json();
  },

  async createRecorrencia(data: Omit<Recorrencia, 'id' | 'uid' | 'ultima_geracao' | 'created_at'>): Promise<Recorrencia> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=recorrencias`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao criar recorrência');
    return res.json();
  },

  async updateRecorrencia(id: string, data: Partial<Recorrencia>): Promise<Recorrencia> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=recorrencias&id=${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao atualizar recorrência');
    return res.json();
  },

  async deleteRecorrencia(id: string): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=recorrencias&id=${id}`, { method: 'DELETE' });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao excluir recorrência');
  },

  async gerarRecorrencias(competencia: string, recorrencia_id?: string): Promise<{ competencia: string; created: number; skipped: number }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=recorrencias-gerar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ competencia, recorrencia_id }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao gerar lançamentos recorrentes');
    return res.json();
  },

  // ─── Auditoria & RBAC ──────────────────────────────────────────────────────
  async updateUserRole(id: string, role: string): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-users&id=${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao atualizar perfil do usuário');
    return res.json();
  },

  async getAuditLogs(params?: { action?: string; search?: string; limit?: number }): Promise<AuditLogEntry[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const qs = new URLSearchParams({ route: 'audit-logs' });
    if (params?.action && params.action !== 'TODOS') qs.append('action', params.action);
    if (params?.search) qs.append('search', params.search);
    if (params?.limit) qs.append('limit', String(params.limit));
    const res = await fetchWithSecurity(`${API_BASE}?${qs.toString()}`);
    if (!res.ok) throw await buildHttpError(res, 'Erro ao carregar log de auditoria');
    return res.json();
  },

  // ─── Assistente Financeiro IA ──────────────────────────────────────────────
  async askAiAssistant(
    question: string,
    history?: Array<{ role: 'user' | 'assistant'; text: string }>
  ): Promise<{
    answer: string;
    model: string;
    snapshotMeta?: { referencia: string; vencidos: number };
    pdfAttachment?: { filename: string; base64: string };
  }> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=ai-assistant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, history }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao consultar Assistente IA');
    return res.json();
  },

  // ─── Utilities ─────────────────────────────────────────────────────────────
  async setupTables(): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=setup-tables`, { method: 'POST' });
    if (!res.ok) throw await buildHttpError(res, 'Failed to setup tables');
  },

  async extractBoleto(text?: string, fileName?: string, pdfBase64?: string): Promise<Record<string, unknown>> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    // Server has 12s AI budget; client waits a bit more for network overhead.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetchWithSecurity(`${API_BASE}?route=extract-boleto`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, fileName, pdfBase64 }),
        signal: controller.signal,
      });
      if (!res.ok) throw await buildHttpError(res, 'Falha ao extrair boleto');
      return await res.json();
    } catch (err: any) {
      if (err.name === 'AbortError') {
        throw new Error('Tempo limite excedido na IA (20s)');
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  },

  async saveBoletoPattern(data: {
    cnpj?: string;
    nome_beneficiario?: string;
    fornecedor: string;
    descricao?: string;
    empresa?: string;
    tipo?: string;
    conta_contabil_id?: number;
  }): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    try {
      await fetchWithSecurity(`${API_BASE}?route=save-boleto-pattern`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
    } catch { /* silencioso — não bloqueia o fluxo */ }
  },

  async getBoletoPatterns(): Promise<Array<{
    id: number;
    cnpj: string;
    nome_normalizado: string;
    fornecedor: string;
    descricao: string;
    empresa: string;
    tipo: string;
    confirmacoes: number;
  }>> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=boleto-patterns`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch patterns');
    return res.json();
  },

  async deleteBoletoPattern(id: number): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=boleto-patterns&id=${id}`, { method: 'DELETE' });
    if (!res.ok) throw new Error('Failed to delete pattern');
  },

  async exportBackup(): Promise<Blob> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    // Protegido por JWT de admin via cookie HttpOnly — sem token separado no frontend.
    const res = await fetchWithSecurity(`${API_BASE}?route=export-backup`);
    if (!res.ok) throw new Error('Failed to export backup');
    return res.blob();
  },

  // ─── Folha de Pagamento ────────────────────────────────────────────────────
  async extractFolha(
    fileBase64: string,
    mimeType: 'application/pdf' | 'image/jpeg' | 'image/png' | 'image/webp',
    fileName?: string
  ): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=extract-folha`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileBase64, mimeType, fileName }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Falha ao ler arquivo da folha com IA');
    return res.json();
  },

  async getFolhaSegmentos(): Promise<any[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-segmentos`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch folha segmentos');
    return res.json();
  },

  async createFolhaSegmento(data: any): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-segmentos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to create folha segmento');
    return res.json();
  },

  async updateFolhaSegmento(data: any): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-segmentos`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to update folha segmento');
    return res.json();
  },

  async getFolhaProfessores(): Promise<any[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-professores`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch folha professores');
    return res.json();
  },

  async createFolhaProfessor(data: any): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-professores`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to create folha professor');
    return res.json();
  },

  async updateFolhaProfessor(data: any): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-professores`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to update folha professor');
    return res.json();
  },

  async deleteFolhaProfessor(id: string): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-professores`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to delete folha professor');
  },

  async getFolhaLancamentos(competencia: string): Promise<any[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-lancamentos&competencia=${competencia}`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch folha lancamentos');
    return res.json();
  },

  async getFolhaFechamentos(): Promise<any[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-fechamentos`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch folha fechamentos');
    return res.json();
  },

  async createFolhaFechamento(data: any): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-fechamentos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to create folha fechamento');
    return res.json();
  },

  async getFolhaCargos(): Promise<any[]> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-cargos`);
    if (!res.ok) throw await buildHttpError(res, 'Failed to fetch folha cargos');
    return res.json();
  },

  async createFolhaCargo(nome: string): Promise<any> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-cargos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to create folha cargo');
    return res.json();
  },

  async deleteFolhaCargo(id: string): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=folha-cargos`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw await buildHttpError(res, 'Failed to delete folha cargo');
  },

  // ─── Gerenciamento de Usuários (Portal) ────────────────────────────────────
  async getUsers(): Promise<Array<{ id: string; email: string; name: string; role: string; created_at: string }>> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-users`);
    if (!res.ok) throw await buildHttpError(res, 'Erro ao carregar usuários');
    return res.json();
  },

  async createUser(data: Record<string, string>): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao cadastrar usuário');
  },

  async deleteUser(id: string): Promise<void> {
    if (!apiAuth.isAuthenticated()) throw new Error('Autenticação necessária');
    const res = await fetchWithSecurity(`${API_BASE}?route=auth-users&id=${id}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw await buildHttpError(res, 'Erro ao excluir usuário');
  },
};