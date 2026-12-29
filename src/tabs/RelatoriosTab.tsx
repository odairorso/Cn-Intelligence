import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Transaction, TransactionStatus, ContaContabil, CentroCusto } from '../types';
import { cn, isRevenueTransaction, normalizeCompanyKey, dateSortKey, formatBRL, stripAccents, matchesAccountType, escapeHtml } from '../lib/utils';
import { calcularTotaisRelatorio } from '../lib/relatorioTotais';
import { DEFAULT_COMPANIES } from '../lib/constants';
import { api } from '../api';
import { Printer, Search, ChevronDown, FileText, Calculator, CalendarClock } from 'lucide-react';
import { DreGerencialPanel } from '../components/DreGerencialPanel';
import { AgingReportPanel } from '../components/AgingReportPanel';

const API_BASE = '/api';

// Item 3 da auditoria: o backend limita a resposta; o relatório pede o máximo
// e avisa na UI quando o corte é atingido (totais/PDF podem ficar incompletos).
const RELATORIO_LIMITE_REGISTROS = 5000;

interface RelatoriosTabProps {
  transactions: Transaction[];
  fetchTransactions: (
    append?: boolean,
    year?: string,
    month?: string,
    search?: string,
    tipo?: string,
    options?: { limit?: number; empresa?: string; status?: string; conta_contabil_id?: number; startDate?: string; endDate?: string }
  ) => void;
  globalStats: any;
  fetchStats: (
    year?: string,
    period?: string,
    empresa?: string,
    tipo?: string,
    status?: string,
    search?: string,
    startDate?: string,
    endDate?: string,
    dateField?: 'vencimento' | 'pagamento'
  ) => Promise<void>;
  contasContabeis: ContaContabil[];
  centrosCusto?: CentroCusto[];
  companyOptions?: string[];
}

const RelatoriosTab = ({ globalStats, fetchStats, contasContabeis, centrosCusto = [], companyOptions = [] }: Omit<RelatoriosTabProps, 'transactions' | 'fetchTransactions'>) => {
  const [activeSubTab, setActiveSubTab] = useState<'EXTRATO' | 'DRE' | 'AGING'>('EXTRATO');
  const [selectedCentroCusto, setSelectedCentroCusto] = useState<string>('TODOS');
  const [reportTransactions, setReportTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [dateField, setDateField] = useState<'vencimento' | 'pagamento'>('vencimento');

  const years = useMemo(() => {
    const y = reportTransactions.map(tx => {
      const d = dateField === 'pagamento' ? (tx.pagamento || tx.vencimento) : tx.vencimento;
      if (!d) return null;
      const dateParts = d.includes('-') ? d.split('-') : d.split('/');
      return d.includes('-') ? dateParts[0] : dateParts[2];
    });
    const set = new Set<string>(y.filter(Boolean) as string[]);
    const currentYear = new Date().getFullYear();
    for (let yr = currentYear; yr >= 2020; yr -= 1) set.add(String(yr));
    return Array.from(set).sort().reverse();
  }, [reportTransactions, dateField]);

  const [displayLimit, setDisplayLimit] = useState<number>(100);
  const currentYearStr = String(new Date().getFullYear());
  const currentMonthStr = String(new Date().getMonth() + 1).padStart(2, '0');

  const [selectedYear, setSelectedYear] = useState<string>(() => {
    try { return sessionStorage.getItem('cn_relatorios_selectedYear') || currentYearStr; } catch { return currentYearStr; }
  });

  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    try { return sessionStorage.getItem('cn_relatorios_selectedMonth') || currentMonthStr; } catch { return currentMonthStr; }
  });

  const [selectedCompany, setSelectedCompany] = useState<string>(() => {
    try { return sessionStorage.getItem('cn_relatorios_selectedCompany') || 'TODOS'; } catch { return 'TODOS'; }
  });

  const [selectedTipo, setSelectedTipo] = useState<string>(() => {
    try { return sessionStorage.getItem('cn_relatorios_selectedTipo') || 'TODOS'; } catch { return 'TODOS'; }
  });

  const [selectedStatus, setSelectedStatus] = useState<string>(() => {
    try { return sessionStorage.getItem('cn_relatorios_selectedStatus') || 'TODOS'; } catch { return 'TODOS'; }
  });

  const [selectedContaContabil, setSelectedContaContabil] = useState<string>(() => {
    try { return sessionStorage.getItem('cn_relatorios_selectedConta') || 'TODOS'; } catch { return 'TODOS'; }
  });

  const [showContaDropdown, setShowContaDropdown] = useState(false);
  const [searchConta, setSearchConta] = useState('');
  const [searchTerm, setSearchTerm] = useState<string>('');

  const [filterType, setFilterType] = useState<'MES' | 'PERIODO'>(() => {
    try { return (sessionStorage.getItem('cn_relatorios_filterType') as 'MES' | 'PERIODO') || 'MES'; } catch { return 'MES'; }
  });

  const [startDate, setStartDate] = useState<string>(() => {
    try {
      const saved = sessionStorage.getItem('cn_relatorios_startDate');
      if (saved) return saved;
    } catch {}
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  });

  const [endDate, setEndDate] = useState<string>(() => {
    try {
      const saved = sessionStorage.getItem('cn_relatorios_endDate');
      if (saved) return saved;
    } catch {}
    const now = new Date();
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  });

  // Salvar filtros no sessionStorage para persistir navegação entre abas
  useEffect(() => {
    try {
      sessionStorage.setItem('cn_relatorios_dateField', dateField);
      sessionStorage.setItem('cn_relatorios_selectedYear', selectedYear);
      sessionStorage.setItem('cn_relatorios_selectedMonth', selectedMonth);
      sessionStorage.setItem('cn_relatorios_selectedCompany', selectedCompany);
      sessionStorage.setItem('cn_relatorios_selectedTipo', selectedTipo);
      sessionStorage.setItem('cn_relatorios_selectedStatus', selectedStatus);
      sessionStorage.setItem('cn_relatorios_selectedConta', selectedContaContabil);
      sessionStorage.setItem('cn_relatorios_filterType', filterType);
      sessionStorage.setItem('cn_relatorios_startDate', startDate);
      sessionStorage.setItem('cn_relatorios_endDate', endDate);
    } catch { /* ignore */ }
  }, [dateField, selectedYear, selectedMonth, selectedCompany, selectedTipo, selectedStatus, selectedContaContabil, filterType, startDate, endDate]);

  // Reset do limite visual ao trocar qualquer filtro
  useEffect(() => {
    setDisplayLimit(100);
  }, [filterType, startDate, endDate, selectedYear, selectedMonth, selectedCompany, selectedTipo, selectedStatus, selectedContaContabil, searchTerm, dateField]);

  const todayKey = useMemo(() => {
    const d = new Date();
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return new Date(`${yyyy}-${mm}-${dd}`).getTime();
  }, []);

  const effectiveStatus = (tx: Transaction): TransactionStatus => {
    if (tx.pagamento) return 'PAGO';
    if (tx.status === 'VENCIDO') return 'VENCIDO';
    const dueKey = dateSortKey(tx.vencimento);
    if (dueKey && dueKey < todayKey) return 'VENCIDO';
    return 'PENDENTE';
  };

  useEffect(() => {
    const contaId = selectedContaContabil === 'TODOS' ? undefined : Number(selectedContaContabil);
    const centroCustoId = selectedCentroCusto === 'TODOS' ? undefined : Number(selectedCentroCusto);
    const apiStatus =
      selectedStatus === 'TODOS'
        ? undefined
        : selectedStatus === 'PENDENTE'
          ? 'NAO_PAGO'
          : selectedStatus;
          
    const queryYear = filterType === 'MES' && selectedYear !== 'TODOS' ? selectedYear : undefined;
    const queryMonth = filterType === 'MES' && selectedMonth !== 'TODOS' ? selectedMonth : undefined;
    const queryStartDate = filterType === 'PERIODO' ? (startDate || undefined) : undefined;
    const queryEndDate = filterType === 'PERIODO' ? (endDate || undefined) : undefined;

    const controller = new AbortController();
    let cancelled = false;

    const loadData = async () => {
      setLoading(true);
      try {
        const data = await api.getTransactions(
          RELATORIO_LIMITE_REGISTROS,
          0,
          queryYear,
          queryMonth,
          undefined,
          selectedTipo === 'TODOS' ? undefined : selectedTipo,
          selectedCompany === 'TODOS' ? undefined : selectedCompany,
          apiStatus,
          Number.isFinite(contaId as any) ? (contaId as number) : undefined,
          queryStartDate,
          queryEndDate,
          dateField,
          controller.signal,
          Number.isFinite(centroCustoId as any) ? (centroCustoId as number) : undefined
        );
        // Evita que uma resposta antiga sobrescreva a mais recente.
        if (!cancelled) setReportTransactions(Array.isArray(data) ? data : []);
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          console.error('Erro ao carregar transações do relatório:', err);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    // 250 ms de espera: trocar de filtro rápido não dispara uma requisição por clique.
    const timer = setTimeout(loadData, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    filterType,
    startDate,
    endDate,
    selectedYear,
    selectedMonth,
    selectedCompany,
    selectedTipo,
    selectedStatus,
    selectedContaContabil,
    selectedCentroCusto,
    dateField
  ]);

  // Reset conta contabil filter if it doesn't match the new selectedTipo
  useEffect(() => {
    if (selectedContaContabil === 'TODOS') return;
    const conta = contasContabeis.find(c => String(c.id) === selectedContaContabil);
    if (!conta) return;
    if (selectedTipo !== 'TODOS' && !matchesAccountType(conta, selectedTipo as 'RECEITA' | 'DESPESA')) {
      setSelectedContaContabil('TODOS');
    }
  }, [selectedTipo, contasContabeis, selectedContaContabil]);

  const companies = useMemo(() => {
    const map = new Map<string, string>();
    const baseList = Array.isArray(companyOptions) && companyOptions.length > 0 ? companyOptions : DEFAULT_COMPANIES;
    for (const comp of baseList) {
      const raw = String(comp || '').trim();
      if (!raw) continue;
      const key = normalizeCompanyKey(raw);
      if (!map.has(key)) map.set(key, raw);
    }
    for (const tx of reportTransactions) {
      const raw = String(tx.empresa || '').trim();
      if (!raw) continue;
      const companyKey = normalizeCompanyKey(raw);
      if (!map.has(companyKey)) map.set(companyKey, raw);
    }
    return Array.from(map.entries())
      .map(([, raw]) => ({ value: raw, label: raw }))
      .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
  }, [companyOptions, reportTransactions]);

  const filteredData = useMemo(() => {
    const removeAccents = (str: string) => 
      str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const searchNormalized = removeAccents(searchTerm);
    const filtered = reportTransactions.filter(tx => {
      let matchesDateRange = true;
      const targetDate = dateField === 'pagamento' ? tx.pagamento : tx.vencimento;

      if (dateField === 'pagamento' && !tx.pagamento) {
        matchesDateRange = false;
      } else if (filterType === 'PERIODO') {
        let txDateStr = '';
        if (targetDate) {
          const parts = targetDate.includes('/') ? targetDate.split('/') : targetDate.split('-');
          if (targetDate.includes('/')) {
            // DD/MM/YYYY -> YYYY-MM-DD
            txDateStr = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
          } else {
            // YYYY-MM-DD
            txDateStr = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
          }
        }
        if (startDate && txDateStr < startDate) matchesDateRange = false;
        if (endDate && txDateStr > endDate) matchesDateRange = false;
      } else {
        if (!targetDate) {
          matchesDateRange = false;
        } else {
          const parts = targetDate.includes('/') ? targetDate.split('/') : targetDate.split('-');
          const year = targetDate.includes('/') ? parts[2] : parts[0];
          const month = targetDate.includes('/') ? parts[1].padStart(2, '0') : parts[1].padStart(2, '0');
          const matchesYear = selectedYear === 'TODOS' || year === selectedYear;
          const matchesMonth = selectedMonth === 'TODOS' || month === selectedMonth;
          matchesDateRange = matchesYear && matchesMonth;
        }
      }

      const matchesCompany = selectedCompany === 'TODOS' || normalizeCompanyKey(tx.empresa) === normalizeCompanyKey(selectedCompany);
      const txTipo = tx.tipo || (isRevenueTransaction(tx) ? 'RECEITA' : 'DESPESA');
      const matchesTipo = selectedTipo === 'TODOS' || txTipo === selectedTipo;
      const currentStatus = effectiveStatus(tx);
      const matchesStatus = selectedStatus === 'TODOS' 
        || (selectedStatus === 'NAO_PAGO' ? (currentStatus === 'PENDENTE' || currentStatus === 'VENCIDO') : selectedStatus === 'PENDENTE' ? (currentStatus === 'PENDENTE' || currentStatus === 'VENCIDO') : currentStatus === selectedStatus);
      const contaId = selectedContaContabil === 'TODOS' ? null : Number(selectedContaContabil);
      const matchesConta = selectedContaContabil === 'TODOS' || (Number.isFinite(contaId as any) && Number(tx.conta_contabil_id) === contaId);
      
      const matchesSearch = !searchNormalized || 
        (tx.fornecedor && removeAccents(tx.fornecedor).includes(searchNormalized)) ||
        (tx.descricao && removeAccents(tx.descricao).includes(searchNormalized));

      return matchesDateRange && matchesCompany && matchesTipo && matchesStatus && matchesConta && matchesSearch;
    });

    // Pré-calcula as chaves de ordenação uma vez por item.
    // Antes, cada comparação do sort chamava dateSortKey (2 parses de data),
    // o que vira ~N·logN chamadas em listas grandes.
    return filtered
      .map((tx) => ({
        tx,
        key: dateSortKey(dateField === 'pagamento' ? (tx.pagamento || tx.vencimento) : tx.vencimento),
        forn: String(tx.fornecedor || '').toLowerCase(),
      }))
      .sort((a, b) => (a.key !== b.key ? a.key - b.key : a.forn.localeCompare(b.forn, 'pt-BR')))
      .map((item) => item.tx);
  }, [reportTransactions, filterType, startDate, endDate, selectedYear, selectedMonth, selectedCompany, selectedTipo, selectedStatus, selectedContaContabil, todayKey, searchTerm, dateField]);

  const displayedRows = useMemo(() => {
    return filteredData.slice(0, displayLimit);
  }, [filteredData, displayLimit]);

  // Item 2: totais do período em lib pura (transferências fora dos somatórios).
  const periodTotals = useMemo(
    () => calcularTotaisRelatorio(filteredData, todayKey),
    [filteredData, todayKey],
  );

  const monthLabel = useMemo(() => {
    const months: Record<string, string> = { '01': 'Janeiro', '02': 'Fevereiro', '03': 'Março', '04': 'Abril', '05': 'Maio', '06': 'Junho', '07': 'Julho', '08': 'Agosto', '09': 'Setembro', '10': 'Outubro', '11': 'Novembro', '12': 'Dezembro' };
    return selectedMonth === 'TODOS' ? 'Todos os Meses' : months[selectedMonth] || selectedMonth;
  }, [selectedMonth]);

  const handlePrint = async () => {
    try {
      const tipoLabel = selectedTipo === 'TODOS' ? 'Fluxo de Caixa' : selectedTipo === 'RECEITA' ? 'Relatório de Receitas' : 'Relatório de Despesas';

      const qs = new URLSearchParams({ route: 'relatorio-pdf' });
      if (selectedCompany && selectedCompany !== 'TODOS') qs.append('empresa', selectedCompany);
      if (selectedStatus && selectedStatus !== 'TODOS') qs.append('status', selectedStatus);
      if (selectedTipo && selectedTipo !== 'TODOS') qs.append('tipo', selectedTipo);
      if (filterType === 'PERIODO' && startDate) qs.append('vencimento_inicio', startDate);
      if (filterType === 'PERIODO' && endDate) qs.append('vencimento_fim', endDate);
      qs.append('limit', '500');

      const res = await fetch(`${API_BASE}?${qs.toString()}`, {
        credentials: 'same-origin',
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(errText || `Erro ${res.status} ao gerar relatório`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${tipoLabel.replace(/\s+/g, '_').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      alert('Relatório PDF gerado com sucesso.');
    } catch (error) {
      console.error('Erro ao imprimir:', error);
      alert('Erro ao gerar o relatório. Verifique os dados e tente novamente.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Navegação de Sub-Relatórios (Fase 1) */}
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-variant pb-3">
        <button
          type="button"
          onClick={() => setActiveSubTab('EXTRATO')}
          className={cn(
            'inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition',
            activeSubTab === 'EXTRATO'
              ? 'bg-primary text-background shadow'
              : 'bg-surface-variant/20 text-on-surface-variant hover:text-on-surface'
          )}
        >
          <FileText size={15} /> Extrato Analítico
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('DRE')}
          className={cn(
            'inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition',
            activeSubTab === 'DRE'
              ? 'bg-primary text-background shadow'
              : 'bg-surface-variant/20 text-on-surface-variant hover:text-on-surface'
          )}
        >
          <Calculator size={15} /> DRE Gerencial
        </button>
        <button
          type="button"
          onClick={() => setActiveSubTab('AGING')}
          className={cn(
            'inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition',
            activeSubTab === 'AGING'
              ? 'bg-primary text-background shadow'
              : 'bg-surface-variant/20 text-on-surface-variant hover:text-on-surface'
          )}
        >
          <CalendarClock size={15} /> Vencimentos (Aging)
        </button>
      </div>

      {activeSubTab === 'DRE' && (
        <DreGerencialPanel
          contasContabeis={contasContabeis}
          centrosCusto={centrosCusto}
          companyOptions={companies.map((c) => c.value)}
        />
      )}

      {activeSubTab === 'AGING' && (
        <AgingReportPanel
          centrosCusto={centrosCusto}
          companyOptions={companies.map((c) => c.value)}
        />
      )}

      {activeSubTab === 'EXTRATO' && (
      <div className="space-y-8">
      <div className="glass-card p-6 flex flex-wrap gap-4 items-end">
        {centrosCusto.length > 0 && (
          <div className="space-y-1">
            <label className="text-[10px] font-bold text-on-surface-variant uppercase">Centro de Custo</label>
            <select
              className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
              style={{ backgroundColor: '#1e1e2e' }}
              value={selectedCentroCusto}
              onChange={e => setSelectedCentroCusto(e.target.value)}
            >
              <option value="TODOS" className="bg-surface text-on-surface">Todos</option>
              {centrosCusto.filter(c => c.ativo !== false).map(cc => (
                <option key={cc.id} value={String(cc.id)} className="bg-surface text-on-surface">
                  {cc.codigo} - {cc.nome}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-on-surface-variant uppercase">Filtro por</label>
          <select
            className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
            style={{ backgroundColor: '#1e1e2e' }}
            value={filterType}
            onChange={e => setFilterType(e.target.value as 'MES' | 'PERIODO')}
          >
            <option value="MES" className="bg-surface text-on-surface">Ano / Mês</option>
            <option value="PERIODO" className="bg-surface text-on-surface">Período Customizado</option>
          </select>
        </div>

        {filterType === 'MES' ? (
          <>
            <div className="space-y-1">
              <label className="text-[10px] font-bold text-on-surface-variant uppercase">Ano</label>
              <select
                className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
                style={{ backgroundColor: '#1e1e2e' }}
                value={selectedYear}
                onChange={e => setSelectedYear(e.target.value)}
              >
                <option value="TODOS" className="bg-surface text-on-surface">Todos</option>
                {years.map(y => <option key={y} value={y} className="bg-surface text-on-surface">{y}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-bold text-on-surface-variant uppercase">Mês</label>
              <select
                className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
                style={{ backgroundColor: '#1e1e2e' }}
                value={selectedMonth}
                onChange={e => setSelectedMonth(e.target.value)}
              >
                <option value="TODOS" className="bg-surface text-on-surface">Todos</option>
                <option value="01" className="bg-surface text-on-surface">Janeiro</option>
                <option value="02" className="bg-surface text-on-surface">Fevereiro</option>
                <option value="03" className="bg-surface text-on-surface">Março</option>
                <option value="04" className="bg-surface text-on-surface">Abril</option>
                <option value="05" className="bg-surface text-on-surface">Maio</option>
                <option value="06" className="bg-surface text-on-surface">Junho</option>
                <option value="07" className="bg-surface text-on-surface">Julho</option>
                <option value="08" className="bg-surface text-on-surface">Agosto</option>
                <option value="09" className="bg-surface text-on-surface">Setembro</option>
                <option value="10" className="bg-surface text-on-surface">Outubro</option>
                <option value="11" className="bg-surface text-on-surface">Novembro</option>
                <option value="12" className="bg-surface text-on-surface">Dezembro</option>
              </select>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1">
              <label className="text-[10px] font-bold text-on-surface-variant uppercase">Data de Início</label>
              <input
                type="date"
                className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
                style={{ backgroundColor: '#1e1e2e' }}
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] font-bold text-on-surface-variant uppercase">Data Final</label>
              <input
                type="date"
                className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
                style={{ backgroundColor: '#1e1e2e' }}
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
              />
            </div>
          </>
        )}

        <div className="space-y-1">
          <label className="text-[10px] font-bold text-on-surface-variant uppercase">Tipo</label>
          <select
            className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
            style={{ backgroundColor: '#1e1e2e' }}
            value={selectedTipo}
            onChange={e => setSelectedTipo(e.target.value)}
          >
            <option value="TODOS" className="bg-surface text-on-surface">Todos</option>
            <option value="RECEITA" className="bg-surface text-on-surface">Receitas</option>
            <option value="DESPESA" className="bg-surface text-on-surface">Despesas</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-on-surface-variant uppercase">Empresa</label>
          <select
            className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
            value={selectedCompany}
            onChange={e => setSelectedCompany(e.target.value)}
          >
            <option value="TODOS" className="bg-surface text-on-surface">Todas</option>
            {companies.map(c => <option key={c.value} value={c.value} className="bg-surface text-on-surface">{c.label}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-on-surface-variant uppercase">Filtrar Data por</label>
          <select
            className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
            style={{ backgroundColor: '#1e1e2e' }}
            value={dateField}
            onChange={e => setDateField(e.target.value as 'vencimento' | 'pagamento')}
          >
            <option value="vencimento" className="bg-surface text-on-surface">Data de Vencimento</option>
            <option value="pagamento" className="bg-surface text-on-surface">Data de Pagamento</option>
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-on-surface-variant uppercase">Status</label>
          <select
            className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2 text-sm outline-none focus:border-primary text-on-surface"
            style={{ backgroundColor: '#1e1e2e' }}
            value={selectedStatus}
            onChange={e => {
              const newStatus = e.target.value;
              setSelectedStatus(newStatus);
              if (newStatus === 'PAGO') {
                setDateField('pagamento');
              } else if (newStatus === 'PENDENTE' || newStatus === 'VENCIDO' || newStatus === 'NAO_PAGO') {
                setDateField('vencimento');
              }
            }}
          >
            <option value="TODOS" className="bg-surface text-on-surface">Todos</option>
            <option value="PENDENTE" className="bg-surface text-on-surface">Em Aberto (Pendentes + Vencidos)</option>
            <option value="VENCIDO" className="bg-surface text-on-surface">Vencidos</option>
            <option value="PAGO" className="bg-surface text-on-surface">Pagos</option>
            <option value="NAO_PAGO" className="bg-surface text-on-surface">Não Pagos (Pendentes + Vencidos)</option>
          </select>
        </div>
        <div className="space-y-1 min-w-[240px] relative">
          <label className="text-[10px] font-bold text-on-surface-variant uppercase">Conta Contábil</label>
          <div
            className="w-full bg-surface border border-white/10 rounded-lg px-4 py-2.5 text-sm outline-none focus:border-primary text-on-surface flex justify-between items-center cursor-pointer select-none"
            style={{ backgroundColor: '#1e1e2e' }}
            onClick={() => setShowContaDropdown(!showContaDropdown)}
          >
            <span>
              {selectedContaContabil === 'TODOS'
                ? 'Todas'
                : contasContabeis.find(c => String(c.id) === selectedContaContabil)?.nome || `${selectedContaContabil} - Conta`}
            </span>
            <ChevronDown size={14} className="text-on-surface-variant" />
          </div>
          {showContaDropdown && (
            <div className="absolute z-50 w-full mt-1 bg-[#1e1e2e] border border-white/10 rounded-lg shadow-xl max-h-60 overflow-hidden">
              <div className="p-2 border-b border-white/10">
                <div className="relative flex items-center">
                  <Search className="absolute left-2 text-on-surface-variant/60" size={14} />
                  <input
                    type="text"
                    placeholder="Buscar conta..."
                    value={searchConta}
                    onChange={(e) => setSearchConta(e.target.value)}
                    className="w-full bg-surface-variant/20 border border-white/10 rounded pl-8 pr-3 py-1.5 text-sm outline-none focus:border-primary text-on-surface"
                    autoFocus
                  />
                </div>
              </div>
              <div className="max-h-44 overflow-y-auto">
                <div
                  className="px-3 py-2 text-sm text-on-surface-variant hover:bg-white/5 cursor-pointer"
                  onClick={() => {
                    setSelectedContaContabil('TODOS');
                    setShowContaDropdown(false);
                    setSearchConta('');
                  }}
                >
                  Todas
                </div>
                {contasContabeis
                  .filter((c) => c.ativo !== false)
                  .filter((c) => {
                    if (selectedTipo === 'TODOS') return true;
                    return matchesAccountType(c, selectedTipo as 'RECEITA' | 'DESPESA');
                  })
                  .filter((c) => {
                    const q = stripAccents(searchConta).toLowerCase();
                    if (!q) return true;
                    return stripAccents(c.codigo).toLowerCase().includes(q) || stripAccents(c.nome).toLowerCase().includes(q);
                  })
                  .sort((a, b) => String(a.codigo || '').localeCompare(String(b.codigo || ''), 'pt-BR'))
                  .map((c) => (
                    <div
                      key={c.id}
                      className="px-3 py-2 text-sm hover:bg-white/5 cursor-pointer flex items-center gap-2 text-on-surface"
                      style={{ backgroundColor: selectedContaContabil === String(c.id) ? 'rgba(59, 130, 246, 0.2)' : 'transparent' }}
                      onClick={() => {
                        setSelectedContaContabil(String(c.id));
                        setShowContaDropdown(false);
                        setSearchConta('');
                      }}
                    >
                      <span className="text-xs font-bold text-primary bg-primary/10 px-2 py-0.5 rounded">{c.codigo}</span>
                      <span>{c.nome}</span>
                    </div>
                  ))}
              </div>
            </div>
          )}
        </div>
        <div className="flex-grow">
          <div className="bg-surface-variant/20 flex items-center px-4 py-2 rounded-lg border border-white/10 focus-within:border-primary transition">
            <Search size={16} className="text-on-surface-variant" />
            <input
              type="text"
              placeholder="Buscar fornecedor ou descrição..."
              className="bg-transparent border-none text-sm text-on-surface placeholder:text-on-surface-variant/40 focus:ring-0 p-0 outline-none w-full ml-2"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
            />
          </div>
        </div>
        <button
          onClick={handlePrint}
          className="bg-primary text-background px-5 py-2.5 rounded-lg text-sm font-bold flex items-center gap-2 hover:bg-primary-dark transition whitespace-nowrap"
        >
          <Printer size={16} /> Imprimir / PDF
        </button>
        <div className="flex gap-6 text-right">
          <div className="flex flex-col">
            <p className="text-[10px] font-bold text-on-surface-variant uppercase">Resultado Realizado no Período</p>
            <p className={cn("text-lg font-bold", periodTotals.realizadoTotal >= 0 ? "text-primary" : "text-tertiary")}>
              {periodTotals.realizadoTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
          </div>
          <div className="flex flex-col">
            <p className="text-[10px] font-bold text-on-surface-variant uppercase">Resultado Previsto no Período</p>
            <p className={cn(
              "text-lg font-bold",
              periodTotals.naoPagoCount > 0 ? "text-secondary" : (periodTotals.total >= 0 ? "text-primary" : "text-tertiary")
            )}>
              {periodTotals.total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </p>
            <p className="text-[11px] text-on-surface-variant font-medium">{periodTotals.count} lançamentos</p>
          </div>
        </div>
      </div>

      <div className="glass-card overflow-hidden">
        <div className="px-6 py-4 md:px-8 md:py-6 border-b border-white/5 flex justify-between items-center">
          <h4 className="text-base md:text-lg font-bold font-headline">
            {selectedTipo === 'RECEITA' ? 'Receitas' : selectedTipo === 'DESPESA' ? 'Despesas' : 'Lançamentos'} no Período
          </h4>
          <span className="text-xs text-on-surface-variant font-bold uppercase tracking-widest">
            {filteredData.length} registros
          </span>
        </div>

        {reportTransactions.length >= RELATORIO_LIMITE_REGISTROS && (
          <div className="px-6 py-3 bg-amber-500/10 border-b border-amber-500/30 text-amber-200 text-xs font-bold">
            Limite de {RELATORIO_LIMITE_REGISTROS.toLocaleString('pt-BR')} registros atingido: o período pode conter mais lançamentos; totais, contagens e o PDF podem estar incompletos.
          </div>
        )}

        {/* Mobile: cards */}
        <div className="divide-y divide-white/5 md:hidden">
          {displayedRows.length === 0 ? (
            <p className="px-6 py-10 text-center text-on-surface-variant italic text-sm">
              Nenhum lançamento encontrado.
            </p>
          ) : (
            displayedRows.map((tx) => {
              const status = effectiveStatus(tx);
              const isNaoPago = status !== 'PAGO';
              return (
                <div key={tx.id} className="px-4 py-3 flex flex-col gap-1">
                  <div className="flex justify-between items-start gap-2">
                    <span className="font-semibold text-sm flex-1 leading-tight">{tx.fornecedor}</span>
                    <span className={cn(
                      "font-bold text-sm whitespace-nowrap",
                      isNaoPago && "text-secondary"
                    )}>
                      {(Number(tx.valor) + Number(tx.juros || 0)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-on-surface-variant">
                    <span>{tx.descricao}</span>
                    <span>Empresa: {tx.empresa || '-'}</span>
                    <span>Venc: {tx.vencimento}</span>
                    <span className={cn(
                      "font-bold",
                      status === 'PAGO' && "text-primary",
                      status === 'PENDENTE' && "text-secondary",
                      status === 'VENCIDO' && "text-tertiary"
                    )}>{status}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop: table */}
        <div className="overflow-x-auto hidden md:block w-full custom-scrollbar pb-2" style={{ WebkitOverflowScrolling: 'touch' }}>
          <table className="w-full text-left border-collapse" style={{ minWidth: '1800px', tableLayout: 'fixed' }}>
            <thead>
              <tr className="text-[11px] font-bold uppercase tracking-widest text-on-surface-variant border-b border-white/5">
                <th className="px-3 py-4 whitespace-nowrap" style={{ width: '50px' }}>#</th>
                <th className="px-3 py-4 whitespace-nowrap" style={{ width: '90px' }}>Tipo</th>
                <th className="px-3 py-4" style={{ width: '250px' }}>Fornecedor</th>
                <th className="px-3 py-4" style={{ width: '350px' }}>Descrição</th>
                <th className="px-3 py-4" style={{ width: '130px' }}>Empresa</th>
                <th className="px-3 py-4" style={{ width: '120px' }}>Vencimento</th>
                <th className="px-3 py-4" style={{ width: '120px' }}>Pagamento</th>
                <th className="px-3 py-4 text-right whitespace-nowrap" style={{ width: '140px' }}>Valor</th>
                <th className="px-3 py-4 text-right whitespace-nowrap" style={{ width: '100px' }}>Juros</th>
                <th className="px-3 py-4 text-right whitespace-nowrap" style={{ width: '150px' }}>Total</th>
                <th className="px-3 py-4 whitespace-nowrap" style={{ width: '130px' }}>Status</th>
              </tr>
            </thead>
            <tbody className="text-xs divide-y divide-white/5">
              {displayedRows.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-12 text-center text-on-surface-variant italic">
                    Nenhum lançamento encontrado para os filtros selecionados.
                  </td>
                </tr>
              ) : (
                displayedRows.map((tx, i) => {
                  const isRev = tx.tipo === 'RECEITA' || (tx.tipo !== 'DESPESA' && isRevenueTransaction(tx));
                  const status = effectiveStatus(tx);
                  const isNaoPago = status !== 'PAGO';
                  return (
                    <tr key={tx.id} className={cn(
                      "hover:bg-white/5 transition-colors",
                      status === 'PENDENTE' && "bg-[#f59e0b]/5",
                      status === 'VENCIDO' && "bg-[#ef4444]/5"
                    )}>
                      <td className="px-3 py-4 text-on-surface-variant text-xs">{i + 1}</td>
                      <td className="px-3 py-4">
                        <span className={cn(
                          "text-[11px] font-black px-2 py-0.5 rounded border uppercase tracking-widest",
                          isRev ? "bg-success/20 text-success border-success/30" : "bg-primary/20 text-primary border-primary/30"
                        )}>
                          {isRev ? 'Receita' : 'Despesa'}
                        </span>
                      </td>
                      <td className={cn("px-3 py-4 font-semibold truncate max-w-[200px]", isNaoPago && "text-[#f59e0b]")} title={tx.fornecedor}>{tx.fornecedor}</td>
                      <td className="px-3 py-4 text-on-surface-variant truncate max-w-[250px]" title={tx.descricao}>{tx.descricao}</td>
                      <td className="px-3 py-4 whitespace-nowrap">{tx.empresa}</td>
                      <td className="px-3 py-4 whitespace-nowrap">{tx.vencimento}</td>
                      <td className="px-3 py-4 text-on-surface-variant whitespace-nowrap">{tx.pagamento || '-'}</td>
                      <td className={cn(
                        "px-3 py-4 text-right whitespace-nowrap",
                        isNaoPago ? "text-[#f59e0b] font-black" : "font-medium"
                      )}>
                        {Number(tx.valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className={cn(
                        "px-3 py-4 text-right text-xs whitespace-nowrap",
                        isNaoPago ? "text-[#f59e0b] font-black" : "text-tertiary"
                      )}>
                        {Number(tx.juros || 0) > 0 ? Number(tx.juros).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}
                      </td>
                    <td className={cn(
                      "px-3 py-4 text-right font-black text-sm whitespace-nowrap",
                      isNaoPago ? "text-[#f59e0b]" : (isRev ? "text-success" : "text-primary")
                    )}>
                        {(isRev ? '' : '-')}{(Number(tx.valor) + Number(tx.juros || 0)).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className="px-3 py-4 whitespace-nowrap">
                        <span className={cn(
                          "text-[10px] font-black px-3 py-1 rounded-full border",
                          status === 'PAGO' && "bg-primary/20 text-primary border-primary/30",
                          status === 'PENDENTE' && "bg-[#f59e0b]/20 text-[#f59e0b] border-[#f59e0b]/30",
                          status === 'VENCIDO' && "bg-tertiary/20 text-tertiary border-tertiary/30"
                        )}>
                          {status}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Visual pagination button to prevent browser freezes when viewing thousands of items */}
        {filteredData.length > displayLimit && (
          <div className="p-4 border-t border-white/5 flex flex-col sm:flex-row items-center justify-between gap-3 bg-white/[0.01]">
            <span className="text-xs text-on-surface-variant">
              Mostrando <b>{displayedRows.length}</b> de <b>{filteredData.length}</b> registros na tela. O relatório impresso (PDF) conterá todos os {filteredData.length} registros.
            </span>
            <button
              type="button"
              onClick={() => setDisplayLimit(prev => prev + 100)}
              className="px-4 py-1.5 text-xs font-bold bg-surface border border-white/10 hover:border-primary text-primary rounded-lg transition"
            >
              Carregar mais 100 registros
            </button>
          </div>
        )}

        {/* Responsive Summary Card (No longer inside the scrolling table to prevent cut off!) */}
        {filteredData.length > 0 && (
          <div className="border-t border-white/5 bg-white/[0.01] p-4 md:p-6">
            <div className="flex flex-col lg:flex-row justify-between items-stretch gap-6">
              
              {/* Left Column: Title and Caixa/Pendente */}
              <div className="flex-grow flex flex-col justify-between gap-4">
                <div>
                  <span className="text-[10px] text-on-surface-variant uppercase tracking-widest font-black">
                    Resumo Financeiro Detalhado
                  </span>
                </div>
                <div className="flex flex-wrap gap-6 md:gap-10">
                  <div>
                    <p className="text-[10px] uppercase text-on-surface-variant mb-1 font-bold">Saldo Atual em Caixa</p>
                    <p className={cn("text-xl md:text-2xl font-black", periodTotals.realizadoTotal >= 0 ? "text-primary" : "text-tertiary")}>
                      {periodTotals.realizadoTotal.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                    </p>
                  </div>
                  {periodTotals.naoPagoDespesas > 0 && (
                    <div className="border-l border-white/10 pl-6 md:pl-10">
                      <p className="text-[10px] uppercase text-on-surface-variant mb-1 font-bold">Total a Pagar (Pendências)</p>
                      <p className="text-xl md:text-2xl font-black text-[#f59e0b]">
                        - {periodTotals.naoPagoDespesas.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Middle Column: Details of Pendências */}
              {periodTotals.naoPagoCount > 0 && (
                <div className="w-full lg:w-80 bg-black/20 p-4 rounded-lg border border-white/5 flex flex-col justify-center gap-1.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-on-surface-variant font-bold uppercase">A Receber:</span>
                    <span className="text-primary font-black">{periodTotals.naoPagoReceitas.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</span>
                  </div>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-on-surface-variant font-bold uppercase">A Pagar:</span>
                    <span className="text-[#f59e0b] font-black">{periodTotals.naoPagoDespesas.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</span>
                  </div>
                  <div className="h-px bg-white/10 my-1"></div>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-on-surface-variant font-bold uppercase">Saldo de Pendências:</span>
                    <span className={cn("font-black", periodTotals.naoPagoSaldo >= 0 ? "text-primary" : "text-tertiary")}>
                      {periodTotals.naoPagoSaldo.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                    </span>
                  </div>
                </div>
              )}

              {/* Right Column: Resultado Líquido do Período (Previsto) and count */}
              <div className="flex items-center justify-between lg:justify-end gap-6 border-t lg:border-t-0 lg:border-l border-white/10 pt-4 lg:pt-0 lg:pl-6 bg-white/[0.02] lg:bg-transparent p-4 lg:p-0 rounded-lg lg:rounded-none">
                <div className="text-left lg:text-right">
                  <p className="text-[10px] uppercase text-on-surface-variant mb-1 font-bold">Resultado Líquido do Período (Previsto)</p>
                  <div className={cn(
                    "text-2xl md:text-3xl font-black tracking-tighter",
                    periodTotals.total >= 0 ? "text-primary" : "text-tertiary"
                  )}>
                    {periodTotals.total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                  </div>
                </div>
                <div className="text-center border-l border-white/10 pl-6 text-xs text-on-surface-variant font-black leading-tight">
                  <span className="text-xl block">{periodTotals.count}</span>
                  REGISTROS
                </div>
              </div>

            </div>
          </div>
        )}
      </div>
      </div>
      )}
    </div>
  );
};

export default React.memo(RelatoriosTab);
