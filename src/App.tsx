// v1.2.0 - Performance: lazy loading tabs + extracted components
import React, { useState, useRef, useEffect, useMemo, useCallback, Suspense, lazy } from 'react';
import {
  LayoutDashboard, FileText, Building2, Settings, Bell, Wallet,
  HelpCircle, TrendingUp, TrendingDown, CheckCircle, Calendar,
  Upload, ChevronDown, Download, Plus, Trash2, Check, Search,
  BarChart3, PieChart as PieChartIcon, UserPlus, FileSpreadsheet,
  X, Edit, RefreshCw, CreditCard, FileUp, Loader2, Printer, Merge, Palette,
  ShieldCheck,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { Transaction, KPI, Supplier, TransactionStatus, Bank, ContaContabil } from './types';
import { api, apiAuth } from './api';
import { OFXImportTab } from './OFXImport';
import { useAppData } from './hooks/useAppData';
import {
  cn, toInputDate, toDisplayDate, dateSortKey,
  normalizeSupplierName, normalizeCompanyKey,
  isSupplierMatch, isRevenueTransaction, matchesAccountType, formatBRL, todayInputDate, parseMoneyToNumber,
} from './lib/utils';
import { DEFAULT_COMPANIES } from './lib/constants';
import { COLUNAS_OPERACAO, inferirTipoLinha, montarMensagemImportacao } from './lib/importTx';
import { GlobalSearch } from './components/GlobalSearch';
import { AuthGuard } from './components/AuthGuard';
import { RecorrenciasPanel } from './components/RecorrenciasPanel';
import { AuditLogsPanel } from './components/AuditLogsPanel';
import { AiAssistantWidget } from './components/AiAssistantWidget';
import {
  normalizeBoletoNumber,
  extractLocalBoletoNumber,
  parseLinhaDigitavel,
  shouldRejectSupplierName,
  resolveSupplierName,
  supplierFromFileName,
  extractBoletoData,
  type PdfImportDraft
} from './lib/boletoParser';
import {
  reconstructPdfLinesFromItems,
  parseFolhaLiquidosText,
  parseFolhaSpreadsheetMatrix,
  type FolhaPdfParsed
} from './lib/folhaPdfParser';
import {
  compressImageFileToJpegBase64,
  renderPdfPageToJpegBase64
} from './lib/folhaMediaPrep';

// pdf.js (~1 MB) e read-excel-file só são usados ao importar arquivos.
// Carregados sob demanda para não pesar no boot do sistema.
let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;
// Sem workerSrc o pdf.js não sobe no navegador em produção e a leitura do PDF
// volta vazia — era por isso que boleto importado vinha sem vencimento/valor.
const loadPdfJs = () => (pdfjsPromise ??= (async () => {
  const lib = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  lib.GlobalWorkerOptions.workerSrc = worker.default;
  return lib;
})());

// Última empresa/conta usadas na importação de boleto. Viram o padrão da
// próxima importação ("deixa sempre o último lançado").
const LAST_BOLETO_KEY = 'cn:lastBoletoDefaults';
type BoletoDefaults = { empresa?: string; conta_contabil_id?: number; tipo?: 'RECEITA' | 'DESPESA' };
const readBoletoDefaults = (): BoletoDefaults => {
  try {
    return JSON.parse(localStorage.getItem(LAST_BOLETO_KEY) || '{}') || {};
  } catch {
    return {};
  }
};
const saveBoletoDefaults = (defaults: BoletoDefaults) => {
  try {
    localStorage.setItem(LAST_BOLETO_KEY, JSON.stringify(defaults));
  } catch { /* navegador em modo privado */ }
};

const loadReadXlsxFile = async () => {
  const mod = await import('read-excel-file/browser');
  return mod.default;
};

// Lazy-loaded tabs
const DashboardTab = lazy(() => import('./tabs/DashboardTab'));
const LancamentosTab = lazy(() => import('./tabs/LancamentosTab'));
const FornecedoresTab = lazy(() => import('./tabs/FornecedoresTab'));
const RelatoriosTab = lazy(() => import('./tabs/RelatoriosTab'));
const ReceitasTab = lazy(() => import('./tabs/ReceitasTab'));
const BancosTab = lazy(() => import('./tabs/BancosTab'));
const FolhaTab = lazy(() => import('./tabs/FolhaTab'));
const ControleTab = lazy(() => import('./tabs/ControleTab'));

// Lazy-loaded modals
const NewTxModal = lazy(() => import('./modals/NewTxModal'));
const EditTxModal = lazy(() => import('./modals/EditTxModal'));
const SelectBankModal = lazy(() => import('./modals/SelectBankModal'));
const BatchPayModal = lazy(() => import('./modals/BatchPayModal'));
const NewBankModal = lazy(() => import('./modals/NewBankModal'));
const EditBankModal = lazy(() => import('./modals/EditBankModal'));
const TransferModal = lazy(() => import('./modals/TransferModal'));
const SupplierDetailModal = lazy(() => import('./modals/SupplierDetailModal'));
const BoletoImportModal = lazy(() => import('./modals/BoletoImportModal'));
const FolhaPdfImportModal = lazy(() => import('./modals/FolhaPdfImportModal'));
const NewSupplierModal = lazy(() => import('./modals/NewSupplierModal'));
const EditSupplierModal = lazy(() => import('./modals/EditSupplierModal'));

const TabFallback = () => (
  <div className="flex items-center justify-center py-32">
    <Loader2 size={32} className="text-primary animate-spin" />
  </div>
);

const ModalFallback = () => (
  <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/80 backdrop-blur-sm">
    <Loader2 size={32} className="text-primary animate-spin" />
  </div>
);

const defaultBrandLogo = new URL('../Logo Cn/WhatsApp Image 2021-02-10 at 10.34.53.jpeg', import.meta.url).href;

// --- Types ---
type Tab = 'dashboard' | 'lancamentos' | 'recorrentes' | 'fornecedores' | 'relatorios' | 'receitas' | 'bancos' | 'extrato' | 'configuracoes' | 'folha' | 'controle' | 'auditoria';

// --- All tab & modal components extracted to tabs/ and modals/ ---
// --- Main App ---

export default function App() {
  const {
    transactions, globalStats, suppliers, banks, contasContabeis, centrosCusto, companyOptions, notification, isLoading, isLoadingMore, hasMoreTransactions, boletoPatterns, isAuthorized,
    fetchTransactions, fetchSuppliers, fetchBanks, fetchContasContabeis, fetchCentrosCusto, fetchBoletoPatterns, fetchStats,
    showNotification, login, logout, markAsPaid, markAsPaidBatch, undoUnifyBatch, updateTransaction, deleteTransaction, setTransactions,
    deleteSupplier, syncSuppliers, mergeSuppliers, mergeSuppliersAuto, updateSupplier,
    deleteBank,
    addCompanyOption, removeCompanyOption, updateCompanyOption,
    deleteBoletoPattern,
  } = useAppData();
  const safeCompanyOptions = Array.isArray(companyOptions) ? companyOptions : [];
  const safeContasContabeis = Array.isArray(contasContabeis) ? contasContabeis : [];
  const safeCentrosCusto = Array.isArray(centrosCusto) ? centrosCusto : [];
  const safeBoletoPatterns = Array.isArray(boletoPatterns) ? boletoPatterns : [];
  const safeSuppliers = Array.isArray(suppliers) ? suppliers : [];
  const safeBanks = Array.isArray(banks) ? banks : [];
  const safeTransactions = Array.isArray(transactions) ? transactions : [];
  const [activeTab, setActiveTab] = useState<Tab>('dashboard');
  const [newCompanyName, setNewCompanyName] = useState('');
  const [editingCompany, setEditingCompany] = useState<string | null>(null);
  const [editingCompanyName, setEditingCompanyName] = useState('');
  const [newContaContabil, setNewContaContabil] = useState({ codigo: '', nome: '', tipo: 'DESPESA' });
  const [newCentroCusto, setNewCentroCusto] = useState({ codigo: '', nome: '' });
  const [searchContaContabil, setSearchContaContabil] = useState('');
  const [brandLogo, setBrandLogo] = useState<string>(() => {
    try { return localStorage.getItem('cn_brand_logo') || ''; } catch { return ''; }
  });

  const [theme, setTheme] = useState<'dark' | 'light' | 'navy'>(() => {
    try {
      return (localStorage.getItem('cn_app_theme') as 'dark' | 'light' | 'navy') || 'dark';
    } catch {
      return 'dark';
    }
  });
  const [showThemeDropdown, setShowThemeDropdown] = useState(false);

  // Estados para Gerenciamento de Usuários (Portal)
  const [portalUsers, setPortalUsers] = useState<any[]>([]);
  const [loadingPortalUsers, setLoadingPortalUsers] = useState(false);
  const [newPortalUserName, setNewPortalUserName] = useState('');
  const [newPortalUserEmail, setNewPortalUserEmail] = useState('');
  const [newPortalUserPassword, setNewPortalUserPassword] = useState('');
  const [newPortalUserRole, setNewPortalUserRole] = useState('financeiro');
  const [creatingPortalUser, setCreatingPortalUser] = useState(false);

  const fetchPortalUsers = async () => {
    if (!apiAuth.isAuthenticated() || !apiAuth.isAdmin()) return;
    setLoadingPortalUsers(true);
    try {
      const data = await api.getUsers();
      setPortalUsers(data);
    } catch (err: any) {
      showNotification(err.message || 'Erro ao buscar gestores.', 'error');
    } finally {
      setLoadingPortalUsers(false);
    }
  };

  const handleCreatePortalUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPortalUserName || !newPortalUserEmail || !newPortalUserPassword) {
      showNotification('Preencha todos os campos obrigatórios.', 'error');
      return;
    }
    setCreatingPortalUser(true);
    try {
      await api.createUser({
        name: newPortalUserName,
        email: newPortalUserEmail,
        password: newPortalUserPassword,
        role: newPortalUserRole
      });
      showNotification('Gestor cadastrado com sucesso!', 'success');
      setNewPortalUserName('');
      setNewPortalUserEmail('');
      setNewPortalUserPassword('');
      setNewPortalUserRole('financeiro');
      fetchPortalUsers();
    } catch (err: any) {
      showNotification(err.message || 'Erro ao cadastrar gestor.', 'error');
    } finally {
      setCreatingPortalUser(false);
    }
  };

  const handleDeletePortalUser = async (id: string) => {
    if (!window.confirm('Tem certeza de que deseja excluir este gestor? O acesso dele será revogado imediatamente.')) return;
    try {
      await api.deleteUser(id);
      showNotification('Gestor excluído com sucesso.', 'success');
      fetchPortalUsers();
    } catch (err: any) {
      showNotification(err.message || 'Erro ao excluir gestor.', 'error');
    }
  };

  useEffect(() => {
    if (activeTab === 'configuracoes' && apiAuth.isAuthenticated() && apiAuth.isAdmin()) {
      fetchPortalUsers();
    }
  }, [activeTab]);

  // Aplica o tema na tag HTML
  useEffect(() => {
    try {
      localStorage.setItem('cn_app_theme', theme);
      const root = document.documentElement;
      root.classList.remove('theme-dark', 'theme-light', 'theme-navy');
      root.classList.add(`theme-${theme}`);
    } catch (e) {
      console.error(e);
    }
  }, [theme]);

  const [showNewTxModal, setShowNewTxModal] = useState(false);
  const [newTxInitialTipo, setNewTxInitialTipo] = useState<'DESPESA' | 'RECEITA'>('DESPESA');
  const [newTxInitialFornecedor, setNewTxInitialFornecedor] = useState<string>('');
  const [showNewSupplierModal, setShowNewSupplierModal] = useState(false);
  const [showNewBankModal, setShowNewBankModal] = useState(false);
  const [editingBank, setEditingBank] = useState<Bank | null>(null);
  const [detailSupplier, setDetailSupplier] = useState<Supplier | null>(null);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [showPayModal, setShowPayModal] = useState<{ id: string; valor: number; vencimento?: string; transaction?: Transaction } | null>(null);
  const [showPayBatchModal, setShowPayBatchModal] = useState<Transaction[] | null>(null);
  const [showPdfImportModal, setShowPdfImportModal] = useState(false);
  const [pdfExtractedRows, setPdfExtractedRows] = useState<PdfImportDraft[]>([]);
  const [isProcessingPdf, setIsProcessingPdf] = useState(false);
  const [isSavingPdfImport, setIsSavingPdfImport] = useState(false);
  const [folhaPdfData, setFolhaPdfData] = useState<{ fileName: string; parsed: FolhaPdfParsed } | null>(null);
  const [isProcessingFolhaPdf, setIsProcessingFolhaPdf] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const folhaPdfInputRef = useRef<HTMLInputElement>(null);

  const currentBrandLogo = brandLogo || defaultBrandLogo;

  useEffect(() => {
    if (!isAuthorized) return;
    if (!showNewTxModal) return;
    if (banks.length > 0) return;
    fetchBanks(true);
  }, [showNewTxModal, isAuthorized, banks.length, fetchBanks]);

  useEffect(() => {
    if (activeTab === 'dashboard' && isAuthorized) {
      try {
        sessionStorage.setItem('cn_lancamentos_filter', '');
        sessionStorage.setItem('cn_lancamentos_statusFilter', 'TODOS');
        sessionStorage.setItem('cn_lancamentos_specialFilter', 'TODOS');
      } catch (e) {
        // ignore
      }
    }
  }, [activeTab, isAuthorized]);

  useEffect(() => {
    if (activeTab === 'bancos' && isAuthorized) {
      fetchBanks(true);
    }
  }, [activeTab, isAuthorized, fetchBanks]);


  const addContaContabil = async () => {
    if (!newContaContabil.codigo || !newContaContabil.nome) {
      showNotification('Informe o código e o nome da conta.', 'error');
      return;
    }
    try {
      await api.createContaContabil({
        codigo: newContaContabil.codigo,
        nome: newContaContabil.nome,
        tipo: newContaContabil.tipo as 'RECEITA' | 'DESPESA',
      });
      showNotification('Conta contábil adicionada!', 'success');
      setNewContaContabil({ codigo: '', nome: '', tipo: 'DESPESA' });
      fetchContasContabeis();
    } catch {
      showNotification('Erro ao adicionar conta contábil.', 'error');
    }
  };

  const deleteContaContabil = async (id: number) => {
    if (!window.confirm('Tem certeza que deseja excluir esta conta?')) return;
    try {
      await api.updateContaContabil(id, { ativo: false });
      showNotification('Conta contábil excluída!', 'success');
      fetchContasContabeis();
    } catch {
      showNotification('Erro ao excluir conta contábil.', 'error');
    }
  };

  const startEditCompany = (name: string) => {
    setEditingCompany(name);
    setEditingCompanyName(name);
  };

  const saveEditCompany = (originalName: string) => {
    const ok = updateCompanyOption(originalName, editingCompanyName);
    if (ok) {
      setEditingCompany(null);
      setEditingCompanyName('');
    }
  };

  const handleLogoUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showNotification('Selecione um arquivo de imagem válido.', 'error');
      return;
    }
    // Compress image before storing to localStorage to avoid large base64 payloads
    const compressAndStore = (file: File, maxDim = 200, quality = 0.7) => new Promise<void>((resolve, reject) => {
      const imgReader = new FileReader();
      imgReader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let { width, height } = img;
          if (width > height) {
            if (width > maxDim) {
              height *= maxDim / width;
              width = maxDim;
            }
          } else {
            if (height > maxDim) {
              width *= maxDim / height;
              height = maxDim;
            }
          }
          canvas.width = Math.round(width);
          canvas.height = Math.round(height);
          const ctx = canvas.getContext('2d');
          if (!ctx) return reject(new Error('Canvas not supported'));
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          // Export as JPEG to save space
          canvas.toBlob((blob) => {
            if (!blob) return reject(new Error('Failed to compress image'));
            const fr = new FileReader();
            fr.onload = () => {
              const compressedDataUrl = String(fr.result || '');
              try { localStorage.setItem('cn_brand_logo', compressedDataUrl); } catch { /* ignore */ }
              setBrandLogo(compressedDataUrl);
              resolve();
            };
            fr.onerror = reject;
            fr.readAsDataURL(blob);
          }, 'image/jpeg', quality);
        };
        img.onerror = reject;
        img.src = String(imgReader.result || '');
      };
      imgReader.onerror = reject;
      imgReader.readAsDataURL(file);
    });

    compressAndStore(file).then(() => showNotification('Logo atualizada com sucesso!', 'success')).catch(() => {
      // Fallback to original if compression fails
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || '');
        setBrandLogo(dataUrl);
        try { localStorage.setItem('cn_brand_logo', dataUrl); } catch { /* ignore */ }
        showNotification('Logo atualizada com sucesso!', 'success');
      };
      reader.readAsDataURL(file);
    });
  };

  const clearLogo = () => {
    setBrandLogo('');
    try {
      localStorage.removeItem('cn_brand_logo');
    } catch {
    }
    showNotification('Logo removida.', 'info');
  };

  const handleExportBackup = async () => {
    try {
      showNotification('Gerando backup... Aguarde.', 'info');
      const blob = await api.exportBackup();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('T')[0];
      a.download = `backup-cn-intelligence-${timestamp}.json`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      showNotification('Backup exportado com sucesso!', 'success');
    } catch (error) {
      console.error('Erro ao exportar backup:', error);
      showNotification('Erro ao exportar backup. Tente novamente.', 'error');
    }
  };

  const handleTransferSubmit = async (data: { originBank: string, destBank: string, originCompany: string, destCompany: string, value: number, date: string, description: string }) => {
    try {
      const isoDate = toInputDate(data.date);
      
      const batch = [
        {
          uid: apiAuth.getUid() || 'guest',
          fornecedor: `TRANSF: ${data.destBank} (${data.destCompany})`,
          descricao: data.description,
          empresa: data.originCompany,
          vencimento: isoDate,
          pagamento: isoDate,
          valor: -data.value, // Origem/Saída de dinheiro: valor negativo
          status: 'PAGO' as TransactionStatus,
          banco: data.originBank,
          tipo: 'TRANSFERENCIA' as any
        },
        {
          uid: apiAuth.getUid() || 'guest',
          fornecedor: `TRANSF: ${data.originBank} (${data.originCompany})`,
          descricao: data.description,
          empresa: data.destCompany,
          vencimento: isoDate,
          pagamento: isoDate,
          valor: data.value, // Destino/Entrada de dinheiro: valor positivo
          status: 'PAGO' as TransactionStatus,
          banco: data.destBank,
          tipo: 'TRANSFERENCIA' as any
        }
      ];

      await api.createTransactionsBatch(batch as any);
      setShowTransferModal(false);
      showNotification('Transferência realizada com sucesso!', 'success');
      fetchTransactions();
      fetchBanks();
      fetchStats();
    } catch (error) {
      console.error('Erro na transferência:', error);
      showNotification('Erro ao realizar transferência.', 'error');
    }
  };

  // --- Handlers ---



  const boletoDuplicateKey = (fornecedor: string, vencimento: string, valor: number, numeroBoleto?: string, descricao?: string, empresa?: string) => {
    const normalizedNumber = normalizeBoletoNumber(numeroBoleto);
    if (normalizedNumber) return `BOLETO:${normalizeSupplierName(fornecedor)}|${normalizedNumber}`;
    const desc = normalizeSupplierName(descricao || '');
    const emp = normalizeSupplierName(empresa || '');
    return `BASE:${normalizeSupplierName(fornecedor)}|${vencimento}|${(Math.round(Number(valor || 0) * 100) / 100).toFixed(2)}|${desc}|${emp}`;
  };

  const getExistingBoletoKeys = () =>
    new Set(
      transactions
        .map((tx) => boletoDuplicateKey(tx.fornecedor, tx.vencimento, tx.valor, tx.numero_boleto, tx.descricao, tx.empresa))
        .filter((key): key is string => Boolean(key))
    );

  const applyDuplicateFlags = (rows: PdfImportDraft[]) => {
    const existingKeys = getExistingBoletoKeys();
    const batchKeys = new Set<string>();
    return rows.map((row) => {
      // Usa numero normalizado só para verificar duplicata — NÃO sobrescreve o valor original
      const numeroNorm = normalizeBoletoNumber(row.numero_boleto);
      const key = boletoDuplicateKey(row.fornecedor, row.vencimento, row.valor, numeroNorm, row.descricao, row.empresa);
      const duplicate = existingKeys.has(key) || batchKeys.has(key);
      batchKeys.add(key);
      return { ...row, duplicate };
    });
  };

  const updatePdfRow = (index: number, patch: Partial<PdfImportDraft>) => {
    setPdfExtractedRows((prev) =>
      applyDuplicateFlags(prev.map((item, i) => (i === index ? { ...item, ...patch } : item)))
    );
  };


  const extractBoletoWithGemini = async (text: string, fileName: string, pdfBase64?: string): Promise<PdfImportDraft> => {
    const sanitizeBoletoValor = (v: any) => {
      const n = typeof v === 'number' ? v : Number(v);
      return Number.isFinite(n) && n > 0 && n <= 500000 ? n : 0;
    };

    try {
      const local = extractBoletoData(text, fileName, safeSuppliers);

      // Sempre envia o PDF em base64 para o Gemini (visão computacional é muito mais precisa)
      const payload = { text, fileName, pdfBase64 };

      const data = await api.extractBoleto(payload.text, payload.fileName, (payload as any).pdfBase64);
      const dataAny = data as any;

      const beneficiario = String(dataAny.beneficiario || dataAny.cedente || '').trim().replace(/\s+/g, ' ');
      const fornecedorCandidate = (!shouldRejectSupplierName(beneficiario) && beneficiario)
        ? beneficiario
        : dataAny.fornecedor;

      const pagadorCandidate = String(dataAny.pagador || '').trim().replace(/\s+/g, ' ');
      const hasValidPagador = pagadorCandidate.length >= 5 && /[A-Z\u00C0-\u017E]/i.test(pagadorCandidate);

      const hasValidData =
        fornecedorCandidate &&
        fornecedorCandidate !== 'Fornecedor não identificado' &&
        (sanitizeBoletoValor(dataAny.valor) > 0 || Boolean(dataAny.vencimento));

      if (hasValidData) {
        const fallbackNumero = extractLocalBoletoNumber(text);
        const numero = (dataAny.numero_boleto || '').toString().trim() || fallbackNumero || '';
        const fallbackDesc = supplierFromFileName(fileName) || fileName.replace(/\.pdf$/i, '').trim();
        const descricao = hasValidPagador ? pagadorCandidate : ((dataAny.descricao && dataAny.descricao !== '-') ? dataAny.descricao : fallbackDesc);
        const linhaInfo = parseLinhaDigitavel(text);
        const geminiValor = sanitizeBoletoValor(dataAny.valor);
        const valor = (linhaInfo?.valor && (!geminiValor || geminiValor > 20000))
          ? sanitizeBoletoValor(linhaInfo.valor)
          : geminiValor;
        return {
          fileName,
          fornecedor: (fornecedorCandidate && fornecedorCandidate !== 'Fornecedor não identificado') ? fornecedorCandidate : (local.fornecedor !== 'Fornecedor não identificado' ? local.fornecedor : 'Fornecedor não identificado'),
          vencimento: String(dataAny.vencimento || local.vencimento || ''),
          valor,
          descricao: (descricao && descricao !== 'Fornecedor não identificado') ? descricao : local.descricao,
          empresa: String(dataAny.empresa || ''),
          cnpj: String(dataAny.cnpj || ''),
          numero_boleto: numero,
          conta_contabil_id: dataAny.conta_contabil_id ? Number(dataAny.conta_contabil_id) : undefined,
          tipo: 'DESPESA',
          rawText: text.slice(0, 500),
          duplicate: false,
        };
      }

      console.log('[boleto] Gemini returned empty data, using local fallback');
      const fallback = extractBoletoData(text, fileName, safeSuppliers);
      // Se nem o fallback local extraiu dados, usa o nome do arquivo como fornecedor
      if (fallback.fornecedor === 'Fornecedor não identificado') {
        const nameFromFile = supplierFromFileName(fileName) || fileName.replace(/\.pdf$/i, '').trim();
        fallback.fornecedor = nameFromFile || 'Fornecedor não identificado';
      }
      return {
        ...fallback,
        valor: sanitizeBoletoValor((fallback as any).valor),
        empresa: String((dataAny as any)?.empresa || ''),
        cnpj: String((dataAny as any)?.cnpj || ''),
        numero_boleto: String((dataAny as any)?.numero_boleto || fallback.numero_boleto || ''),
        conta_contabil_id: dataAny.conta_contabil_id ? Number(dataAny.conta_contabil_id) : undefined,
        tipo: 'DESPESA'
      };
    } catch (err) {
      console.error('[boleto] API error, using local fallback:', err);
      const fallback = extractBoletoData(text, fileName, safeSuppliers);
      const errorMsg = String((err as any)?.message || err || 'Erro desconhecido na API');
      
      // Notifica o usuário sobre a falha da IA
      console.warn(`[boleto] IA indisponível ou timeout (${errorMsg}). Usando dados extraídos localmente.`);
      
      return { ...fallback, valor: sanitizeBoletoValor((fallback as any).valor), empresa: '', cnpj: '', numero_boleto: '', tipo: 'DESPESA', ai_error: errorMsg };
    }
  };

  const handlePdfUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = event.target.files ? Array.from(event.target.files) : [];
    if (!files.length) return;
    const pdfFiles = files.filter((file) => file.type === 'application/pdf');
    if (!pdfFiles.length) {
      showNotification('Selecione pelo menos um arquivo PDF válido.', 'error');
      return;
    }

    setIsProcessingPdf(true);
    showNotification(`Processando ${pdfFiles.length} boleto(s)...`, 'info');

    try {
      let processedCount = 0;
      const processOnePdf = async (file: File): Promise<PdfImportDraft> => {
          const arrayBuffer = await file.arrayBuffer();

          // Extract text with PDF.js (2s timeout — boletos are small, 1 page)
          let fullText = '';
          try {
            const pdfjsLib = await loadPdfJs();
            const getPdf = async () => {
              try {
                return await pdfjsLib.getDocument({ data: arrayBuffer.slice(0) } as any).promise;
              } catch {
                return await pdfjsLib.getDocument({ data: arrayBuffer } as any).promise;
              }
            };
            const timeoutPromise = new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('PDF.js timeout')), 2000)
            );
            const pdf: any = await Promise.race([getPdf(), timeoutPromise]);
            const maxPages = Math.min(2, pdf.numPages || 0);
            for (let i = 1; i <= maxPages; i++) {
              const page = await pdf.getPage(i);
              const textContent = await page.getTextContent();
              fullText += textContent.items.map((item: any) => item.str).join(' ') + '\n';
            }
          } catch (pdfErr) {
            console.log(`[boleto] PDF.js failed or timed out for ${file.name}:`, pdfErr);
          }

          const hasGoodText = fullText.trim().length > 80;

          const local = extractBoletoData(fullText, file.name, safeSuppliers);
          local.fornecedor = resolveSupplierName(local.fornecedor, fullText, safeSuppliers);

          // Fast path: if local extraction got all 3 essential fields, skip Gemini (~instant)
          const localComplete =
            local.fornecedor !== 'Fornecedor não identificado' &&
            !shouldRejectSupplierName(local.fornecedor) &&
            local.vencimento &&
            local.valor > 0;

          if (localComplete && hasGoodText) {
            console.log(`[boleto] ⚡ Fast path: local extraction complete for ${file.name}`);
            processedCount++;
            if (pdfFiles.length > 1) {
              showNotification(`Processando ${processedCount}/${pdfFiles.length} boleto(s)...`, 'info');
            }
            return {
              ...local,
              numero_boleto: local.numero_boleto || extractLocalBoletoNumber(fullText),
              tipo: 'DESPESA',
            };
          }

          // Slow path: need Gemini AI for missing data or unreadable PDF
          let pdfBase64: string | undefined = undefined;
          if (!hasGoodText && file.size <= 3.0 * 1024 * 1024) {
            try {
              pdfBase64 = await new Promise<string>((resolve) => {
                const reader = new FileReader();
                reader.onload = () => {
                  const result = reader.result as string;
                  resolve(result.split(',')[1] || '');
                };
                reader.onerror = () => resolve('');
                reader.readAsDataURL(file);
              });
            } catch {
              pdfBase64 = undefined;
            }
          }

          const ai = await extractBoletoWithGemini(fullText, file.name, pdfBase64);
          ai.fornecedor = resolveSupplierName(ai.fornecedor, fullText, safeSuppliers);

          const fornecedor = (!shouldRejectSupplierName(ai.fornecedor) && ai.fornecedor) ? ai.fornecedor : local.fornecedor;
          const vencimento = ai.vencimento || local.vencimento;
          const valor = ai.valor > 0 ? ai.valor : local.valor;
          const numero_boleto = (ai.numero_boleto || local.numero_boleto || '').toString().trim();
          const descricao = ai.descricao || local.descricao;

          processedCount++;
          if (pdfFiles.length > 1) {
            showNotification(`Processando ${processedCount}/${pdfFiles.length} boleto(s)...`, 'info');
          }

          return {
            ...ai,
            fornecedor,
            vencimento,
            valor,
            numero_boleto,
            descricao,
          };
      };

      // Higher concurrency: local extraction is instant, only Gemini calls are slow
      const concurrency = Math.min(4, pdfFiles.length);
      const extractedRows: PdfImportDraft[] = Array.from({ length: pdfFiles.length });
      let nextIndex = 0;
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (true) {
          const idx = nextIndex++;
          if (idx >= pdfFiles.length) return;
          extractedRows[idx] = await processOnePdf(pdfFiles[idx]);
        }
      }));

      const validExtracted = extractedRows.filter(Boolean) as PdfImportDraft[];
      if (!validExtracted.length) {
        showNotification('Nenhum dado foi extraído dos PDFs.', 'error');
        return;
      }

      // Aplica a última empresa/conta usadas quando o boleto não trouxe nada.
      const lastDefaults = readBoletoDefaults();
      const withDefaults = validExtracted.map((row) => ({
        ...row,
        empresa: row.empresa || lastDefaults.empresa || '',
        conta_contabil_id: row.conta_contabil_id ?? (row.tipo === lastDefaults.tipo ? lastDefaults.conta_contabil_id : undefined),
      }));
      setPdfExtractedRows(applyDuplicateFlags(withDefaults));
      setShowPdfImportModal(true);
      const firstAiError = validExtracted.find((r) => (r as any).ai_error)?.ai_error;
      if (firstAiError) {
        showNotification(`Falha ao ler boleto por IA (usando nome do arquivo). Motivo: ${String(firstAiError).slice(0, 120)}`, 'error');
      }
      showNotification('Boletos lidos. Revise e confirme.', 'success');
    } catch (error) {
      console.error('Error processing PDF:', error);
      showNotification('Erro ao processar PDF. Tente novamente.', 'error');
    } finally {
      setIsProcessingPdf(false);
      if (event.target) event.target.value = '';
    }
  };

  const handleConfirmPdfImport = async (paymentOpts?: { status: 'PENDENTE' | 'PAGO'; banco?: string; pagamento?: string }) => {
    // Guarda contra duplo clique: sem isso, dois cliques criavam duas
    // importações financeiras duplicadas.
    if (isSavingPdfImport) return;
    setIsSavingPdfImport(true);
    try {
      const validRows = pdfExtractedRows
        .filter((row) => row.fornecedor && row.vencimento && row.valor > 0)
        .map((row) => ({ ...row, numero_boleto: (row.numero_boleto || '').toString().trim() }));

      if (validRows.length === 0) {
        showNotification('Preencha Fornecedor, Vencimento e Valor para confirmar a importação.', 'error');
        return;
      }

      const recheckedRows = applyDuplicateFlags(validRows as PdfImportDraft[]);
      const nonDuplicateRows = recheckedRows.filter((row) => !row.duplicate);
      const blockedCount = recheckedRows.length - nonDuplicateRows.length;

      if (!nonDuplicateRows.length) {
        showNotification('Todos os boletos já foram lançados e foram bloqueados.', 'info');
        return;
      }

      const canonicalRows = nonDuplicateRows.map((row) => ({
        ...row,
        fornecedor: resolveSupplierName(row.fornecedor, row.rawText, safeSuppliers),
        tipo: row.tipo || 'DESPESA',
      }));

      const txList = canonicalRows.map((row) => {
        const dateVal = toInputDate(row.vencimento);
        if (!dateVal) {
          throw new Error(`Data de vencimento inválida: "${row.vencimento}"`);
        }

        const isPaidImport = paymentOpts?.status === 'PAGO' && Boolean(paymentOpts.banco);
        return {
          uid: apiAuth.getUid() || 'guest',
          fornecedor: row.fornecedor,
          descricao: row.descricao || `Importado de boleto PDF (${row.fileName})`,
          empresa: row.empresa || 'CN',
          vencimento: dateVal,
          pagamento: isPaidImport ? (paymentOpts?.pagamento || todayInputDate()) : (null as any),
          valor: row.valor,
          status: (isPaidImport ? 'PAGO' : 'PENDENTE') as TransactionStatus,
          banco: isPaidImport ? (paymentOpts?.banco || null) : (null as any),
          numero_boleto: row.numero_boleto,
          conta_contabil_id: row.conta_contabil_id,
          tipo: row.tipo || 'DESPESA',
        };
      });

      if (txList.length === 1) {
        await api.createTransaction(txList[0]);
      } else {
        await api.createTransactionsBatch(txList as any);
      }

      // Guarda a combinação usada para pré-preencher a próxima importação.
      const lastRow = canonicalRows[canonicalRows.length - 1];
      if (lastRow) {
        saveBoletoDefaults({
          empresa: lastRow.empresa || '',
          conta_contabil_id: lastRow.conta_contabil_id,
          tipo: lastRow.tipo || 'DESPESA',
        });
      }

      const newSuppliers = canonicalRows
        .filter((row) => row.fornecedor !== 'Fornecedor não identificado')
        .filter((row) => !suppliers.some((s) => isSupplierMatch(row.fornecedor, s.nome)))
        .map((row) => ({
          uid: apiAuth.getUid() || 'guest',
          nome: row.fornecedor,
          email: '',
          telefone: '',
          cnpj: row.cnpj || '',
        }));

      if (newSuppliers.length) {
        await api.createSuppliersBatch(newSuppliers as any);
      }

      // Salva padrões aprendidos para cada boleto confirmado, em lotes de 5.
      // allSettled evita que uma falha derrube a importação já concluída.
      for (let i = 0; i < canonicalRows.length; i += 5) {
        await Promise.allSettled(canonicalRows.slice(i, i + 5).map((row) => {
          if (!row.fornecedor || row.fornecedor === 'Fornecedor não identificado') return Promise.resolve();
          return api.saveBoletoPattern({
            cnpj: row.cnpj,
            nome_beneficiario: row.fornecedor,
            fornecedor: row.fornecedor,
            descricao: row.descricao,
            empresa: row.empresa,
            tipo: row.tipo || 'DESPESA',
            conta_contabil_id: row.conta_contabil_id,
          });
        }));
      }

      setShowPdfImportModal(false);
      setPdfExtractedRows([]);
      await fetchTransactions();
      await fetchSuppliers(true);
      showNotification(`${nonDuplicateRows.length} boleto(s) importado(s). ${blockedCount} bloqueado(s) por duplicidade.`, 'success');
    } catch (error: any) {
      console.error('Error creating transaction from PDF:', error);
      const isDuplicate = error.message && (
        error.message.includes('Boleto já lançado') ||
        error.message.includes('Lançamento duplicado')
      );
      const msg = isDuplicate 
        ? 'Este boleto já foi lançado no sistema.'
        : 'Erro ao salvar lançamentos de boleto.';
      showNotification(msg, isDuplicate ? 'info' : 'error');
    } finally {
      setIsSavingPdfImport(false);
    }
  };

  const handleFolhaPdfUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []) as File[];
    if (files.length === 0) return;

    setIsProcessingFolhaPdf(true);
    try {
      showNotification(
        files.length > 1
          ? `Lendo ${files.length} arquivos da folha/férias...`
          : 'Lendo arquivo da folha de pagamento...',
        'info'
      );

      await Promise.all([
        safeSuppliers.length ? Promise.resolve() : fetchSuppliers(true),
        safeBanks.length ? Promise.resolve() : fetchBanks(true),
        safeContasContabeis.length ? Promise.resolve() : fetchContasContabeis(true),
        safeCentrosCusto.length ? Promise.resolve() : fetchCentrosCusto(true),
      ]);

      const parseSingleFile = async (file: File): Promise<FolhaPdfParsed | null> => {
        const lowerName = file.name.toLowerCase();
        const isXlsx = lowerName.endsWith('.xlsx');
        const isCsv = lowerName.endsWith('.csv');
        const isImage = /\.(png|jpe?g|webp)$/i.test(lowerName) || file.type.startsWith('image/');
        const isPdf = lowerName.endsWith('.pdf') || file.type === 'application/pdf';

        if (lowerName.endsWith('.xls') && !isXlsx) {
          throw new Error('Formato .xls antigo não é suportado. Salve como .xlsx, .pdf ou print/imagem.');
        }

        if (isXlsx) {
          const readXlsxFile = await loadReadXlsxFile();
          const sheets = await readXlsxFile(file);
          let bestParsed: FolhaPdfParsed | null = null;
          for (const s of sheets) {
            const candidate = parseFolhaSpreadsheetMatrix(s.data as unknown[][]);
            if (candidate.itens.length > (bestParsed?.itens.length || 0)) {
              bestParsed = candidate;
            }
          }
          return bestParsed;
        }
        if (isCsv) {
          const text = await file.text();
          const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.trim());
          const sep = (rawLines[0] || '').includes(';') ? ';' : ',';
          const matrix = rawLines.map((line) => line.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
          return parseFolhaSpreadsheetMatrix(matrix);
        }
        if (isImage) {
          const compressed = await compressImageFileToJpegBase64(file);
          return await api.extractFolha(compressed.base64, compressed.mimeType, file.name);
        }
        if (isPdf) {
          const pdfjsLib = await loadPdfJs();
          const buffer = await file.arrayBuffer();
          const doc = await pdfjsLib.getDocument({ data: buffer }).promise;

          const page1 = await doc.getPage(1);
          const content1 = await page1.getTextContent();
          const lines1 = reconstructPdfLinesFromItems(content1.items as any[]);
          let localParsed = parseFolhaLiquidosText(lines1.join('\n'));

          if (doc.numPages > 1 && !(localParsed.itens.length > 0 && localParsed.totalInformado !== null && localParsed.confereTotal)) {
            const allLines = [...lines1];
            const maxPages = Math.min(doc.numPages, 10);
            for (let p = 2; p <= maxPages; p++) {
              const page = await doc.getPage(p);
              const content = await page.getTextContent();
              allLines.push(...reconstructPdfLinesFromItems(content.items as any[]));
            }
            const multiParsed = parseFolhaLiquidosText(allLines.join('\n'));
            if (multiParsed.itens.length > localParsed.itens.length) {
              localParsed = multiParsed;
            }
          }

          if (localParsed.itens.length > 0) return localParsed;

          showNotification('Lendo tabela da página 1 com IA...', 'info');
          const rendered = await renderPdfPageToJpegBase64(page1);
          return await api.extractFolha(rendered.base64, rendered.mimeType, file.name);
        }

        throw new Error('Formato não suportado. Envie PDF, Excel (.xlsx), CSV ou Imagem (JPG/PNG).');
      };

      const results: FolhaPdfParsed[] = [];
      for (const f of files) {
        const res = await parseSingleFile(f);
        if (res && Array.isArray(res.itens) && res.itens.length > 0) {
          results.push(res);
        }
      }

      if (results.length === 0) {
        showNotification(
          'Não foram encontrados funcionários com valores líquidos neste(s) arquivo(s). Verifique se o texto ou tabela está legível.',
          'error'
        );
        return;
      }

      let merged: FolhaPdfParsed;
      if (results.length === 1) {
        merged = results[0];
      } else {
        const allItens = results.flatMap((r) => r.itens).map((it, idx) => ({
          ...it,
          codigo: it.codigo || String(idx + 1),
        }));
        const somaCentavos = allItens.reduce((acc, it) => acc + Math.round(it.valor * 100), 0);
        const somaItens = somaCentavos / 100;
        const first = results[0];
        merged = {
          empresaPdf: first.empresaPdf,
          cnpj: first.cnpj,
          calculo: first.calculo,
          competencia: first.competencia,
          vencimentoSugerido: first.vencimentoSugerido,
          totalInformado: somaItens,
          somaItens,
          confereTotal: true,
          itens: allItens,
        };
      }

      const displayName = files.length === 1 ? files[0].name : `${files.length} arquivos selecionados`;
      setFolhaPdfData({ fileName: displayName, parsed: merged });
    } catch (error: any) {
      console.error('Error reading folha file:', error);
      showNotification(error?.message || 'Erro ao ler o arquivo da folha de pagamento.', 'error');
    } finally {
      setIsProcessingFolhaPdf(false);
      if (folhaPdfInputRef.current) folhaPdfInputRef.current.value = '';
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        showNotification('Processando arquivo... Por favor, aguarde.', 'info');
        const arrayBuffer = e.target?.result as ArrayBuffer;
        const fileName = file.name.toLowerCase();
        if (fileName.endsWith('.xls') && !fileName.endsWith('.xlsx')) {
          showNotification('Formato .xls antigo nao e suportado por seguranca. Salve como .xlsx ou .csv e tente novamente.', 'error');
          return;
        }

        let allDataMatrix: any[] = [];
        let sheetEntries: Array<{ sheetName: string; sheetMatrix: any[][] }> = [];

        const parseCsv = (text: string): any[][] => {
          const rows: string[][] = [];
          let row: string[] = [];
          let cell = '';
          let inQuotes = false;

          for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            const next = text[i + 1];
            if (ch === '"' && inQuotes && next === '"') {
              cell += '"';
              i++;
            } else if (ch === '"') {
              inQuotes = !inQuotes;
            } else if (ch === ',' && !inQuotes) {
              row.push(cell);
              cell = '';
            } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
              if (ch === '\r' && next === '\n') i++;
              row.push(cell);
              if (row.some((v) => String(v || '').trim() !== '')) rows.push(row);
              row = [];
              cell = '';
            } else {
              cell += ch;
            }
          }

          row.push(cell);
          if (row.some((v) => String(v || '').trim() !== '')) rows.push(row);
          return rows;
        };

        if (fileName.endsWith('.csv')) {
          const text = new TextDecoder('utf-8').decode(arrayBuffer);
          sheetEntries = [{ sheetName: file.name.replace(/\.csv$/i, ''), sheetMatrix: parseCsv(text) }];
        } else {
          const readXlsxFile = await loadReadXlsxFile();
          const sheets = await readXlsxFile(file);
          sheetEntries = sheets.map(({ sheet, data }) => ({
            sheetName: sheet,
            sheetMatrix: data.map((row) => row.map((value) => value ?? '')),
          }));
        }

        // Colunas consideradas "cabeçalho padrão"
        const KNOWN_COLS = ['FORNECEDOR', 'FORNECEDORES', 'NOME', 'FAVORECIDO', 'CLIENTE', 'VALOR', 'VENCIMENTO', 'DATA', 'PAGAMENTO', 'SITUAÇÃO', 'SITUACAO'];

        // Heurística de mapeamento posicional para abas/CSVs sem cabeçalho
        const isDateSerial = (v: any) => typeof v === 'number' && v > 40000 && v < 70000;
        const isYmdDate = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(v).trim());
        const hasValue = (v: any) => v !== undefined && v !== null && String(v).trim() !== '';
        const buildPositionalRow = (row: any[], sheetName: string): any => {
          const r: any = { _aba_origem: sheetName };

          // MOVBANCO.csv (Odair) - sem cabeçalho:
          // CODCONTA,CODMOV,CODTIPMOV,DATA,VALOR,OBS,DOCUMENTO,CODFORNEC,...
          if (isYmdDate(row?.[3]) && hasValue(row?.[4])) {
            r['CODCONTA'] = row?.[0];
            r['CODMOV'] = row?.[1];
            r['CODTIPMOV'] = row?.[2];
            r['DATA'] = row?.[3];
            r['VALOR'] = row?.[4];
            r['OBS'] = row?.[5];
            r['DOCUMENTO'] = row?.[6];
            r['CODFORNEC'] = row?.[7];
            return r;
          }

          // MOVCAIXA.csv (Odair) - sem cabeçalho:
          // CODCAIXA,IDCODMOVCAIXA,DATA,OBS,OPERACAO,CREDITO,DEBITO,...
          if (isYmdDate(row?.[2]) && (hasValue(row?.[5]) || hasValue(row?.[6]))) {
            r['CODCAIXA'] = row?.[0];
            r['IDCODMOVCAIXA'] = row?.[1];
            r['DATA'] = row?.[2];
            r['OBS'] = row?.[3];
            r['OPERACAO'] = row?.[4];
            r['CREDITO'] = row?.[5];
            r['DEBITO'] = row?.[6];
            return r;
          }

          const strings = row.map((v, i) => ({ v, i })).filter(x => typeof x.v === 'string' && String(x.v).trim() !== '');
          const dates = row.map((v, i) => ({ v, i })).filter(x => isDateSerial(x.v));
          const nums = row.map((v, i) => ({ v, i })).filter(x => typeof x.v === 'number' && !isDateSerial(x.v) && x.v > 0);
          if (strings[0]) r['FORNECEDOR'] = strings[0].v;
          if (strings[1]) r['DESCRIÇÃO'] = strings[1].v;
          if (dates[0]) r['VENCIMENTO'] = dates[0].v;
          if (dates[1]) r['DATA PAGAMENTO'] = dates[1].v;
          if (nums[0]) r['VALOR'] = nums[0].v;
          if (strings[2]) r['EMPRESA'] = strings[2].v;
          const last = strings[strings.length - 1];
          if (last && last !== strings[0] && last !== strings[1] && last !== strings[2]) r['SITUAÇÃO'] = last.v;
          return r;
        };

        // Iterar sobre todas as abas do Excel
        for (const { sheetName, sheetMatrix } of sheetEntries) {
          // Ignora abas de sumário que não são lançamentos
          if (['CASHFLOW'].includes(sheetName.trim().toUpperCase())) continue;

          if (sheetMatrix.length < 1) continue; // Pula abas vazias

          // Verifica se a primeira linha contém colunas padrão
          const firstRowUpper = sheetMatrix[0].map(h => String(h || '').trim().toUpperCase());
          const hasMovementHeader =
            firstRowUpper.includes('CODCONTA') ||
            firstRowUpper.includes('CODCAIXA') ||
            firstRowUpper.includes('CODMOV') ||
            firstRowUpper.includes('IDCODMOVCAIXA') ||
            firstRowUpper.includes('CREDITO') ||
            firstRowUpper.includes('DEBITO');
          const hasStandardHeader = firstRowUpper.some(h => KNOWN_COLS.includes(h)) || hasMovementHeader;

          if (hasStandardHeader) {
            // Fluxo normal: primeira linha = cabeçalho
            const headers = firstRowUpper;
            for (let i = 1; i < sheetMatrix.length; i++) {
              const row = sheetMatrix[i];
              if (!row || row.length === 0) continue;
              const rowData: any = { _aba_origem: sheetName };
              headers.forEach((header, index) => {
                if (header && row[index] !== undefined && row[index] !== null && row[index] !== '') {
                  rowData[header] = row[index];
                }
              });
              allDataMatrix.push(rowData);
            }
          } else {
            // Aba sem cabeçalho padrão (ex: ABRIL, Manutençao): mapeia todas as linhas por posição
            for (let i = 0; i < sheetMatrix.length; i++) {
              const row = sheetMatrix[i];
              if (!row || row.length === 0) continue;
              const rowData = buildPositionalRow(row, sheetName);
              if (rowData['FORNECEDOR']) allDataMatrix.push(rowData);
            }
          }
        }

        console.log(`Planilha lida. Total de linhas: ${allDataMatrix.length}`);

        if (allDataMatrix.length === 0) {
          showNotification('A planilha parece estar vazia em todas as abas.', 'error');
          return;
        }

        const colsPresent = new Set<string>();
        for (const r of allDataMatrix.slice(0, 5)) {
          Object.keys(r || {}).forEach((k) => colsPresent.add(String(k || '').toUpperCase()));
        }

        const readJsonStorage = (key: string) => {
          try {
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            return JSON.parse(raw);
          } catch {
            return null;
          }
        };

        const writeJsonStorage = (key: string, value: any) => {
          try {
            localStorage.setItem(key, JSON.stringify(value));
          } catch {
            return;
          }
        };

        const isOdairSupplierFile =
          colsPresent.has('CODFORNEC') &&
          colsPresent.has('NOME') &&
          !colsPresent.has('VENCIMENTO') &&
          !colsPresent.has('VALOR') &&
          !colsPresent.has('PAGAMENTO');

        const isOdairEmpresaFile =
          colsPresent.has('CODEMP') &&
          colsPresent.has('NOME') &&
          colsPresent.has('CGC') &&
          !colsPresent.has('VENCIMENTO') &&
          !colsPresent.has('VALOR');

        if (isOdairEmpresaFile) {
          const first = allDataMatrix.find((r) => String(r?.NOME || '').trim());
          const nomeEmpresa = String(first?.FANTASIA || first?.RAZAOSOCIAL || first?.NOME || '').trim();
          if (nomeEmpresa) writeJsonStorage('cn_odair_default_empresa', { empresa: nomeEmpresa });
          showNotification(nomeEmpresa ? `Empresa padrão salva: ${nomeEmpresa}` : 'Arquivo de empresa lido.', 'success');
          return;
        }

        if (isOdairSupplierFile) {
          const existingMap = (readJsonStorage('cn_odair_fornecedor_map') || {}) as Record<string, string>;
          const codeMap: Record<string, string> = { ...existingMap };

          let supBatch: Omit<Supplier, 'id'>[] = [];
          let imported = 0;

          for (const row of allDataMatrix) {
            const nome = String(row?.NOME || row?.RAZAOSOCIAL || '').trim();
            if (!nome) continue;
            const already = suppliers.some((s) => isSupplierMatch(nome, s.nome));
            const cod = String(row?.CODFORNEC ?? '').trim();
            if (cod) codeMap[cod] = nome;
            if (already) continue;

            supBatch.push({
              uid: apiAuth.getUid() || 'guest',
              nome,
              email: String(row?.EMAIL || '').trim(),
              telefone: String(row?.FONE || row?.CELULAR || '').trim(),
              cnpj: String(row?.CGC || row?.CNPJ_NFAVULSA || '').trim(),
            });
            imported++;

            if (supBatch.length >= 250) {
              try {
                await api.createSuppliersBatch(supBatch);
              } catch (err) {
                console.error('Erro no lote de fornecedores', err);
              } finally {
                supBatch = [];
              }
            }
          }

          if (supBatch.length) {
            try {
              await api.createSuppliersBatch(supBatch);
            } catch (err) {
              console.error('Erro no lote final de fornecedores', err);
            }
          }

          writeJsonStorage('cn_odair_fornecedor_map', codeMap);
          await fetchSuppliers(true);
          showNotification(`${imported} fornecedores importados.`, 'success');
          return;
        }

        const getRowValue = (row: any, keys: string[]) => {
          for (const key of keys) {
            const foundKey = Object.keys(row).find(rk => rk === key.toUpperCase());
            if (foundKey && row[foundKey] !== undefined && row[foundKey] !== null && row[foundKey] !== '') {
              return row[foundKey];
            }
          }
          // Partial match apenas para descrição e observações
          if (keys.includes('DESCRIÇÃO') || keys.includes('OBSERVACAO')) {
            for (const key of keys) {
              const foundKey = Object.keys(row).find(rk => rk.toUpperCase().includes(key.toUpperCase()));
              if (foundKey && row[foundKey] !== undefined && row[foundKey] !== null && row[foundKey] !== '') {
                return row[foundKey];
              }
            }
          }
          return undefined;
        };

        const parseValor = (val: any): number => {
          if (typeof val === 'number') return val;
          if (!val) return 0;
          const str = String(val).replace(/[R$\s]/g, '').trim();
          if (str === '' || str.toUpperCase() === 'TOTAL') return 0;

          // Trata formatos como 1.500,00 ou 1500,00 ou 1500.00
          if (str.includes(',') && str.includes('.')) {
            // Ex: 1.500,00 -> remove ponto, troca virgula por ponto
            return Number(str.replace(/\./g, '').replace(',', '.'));
          } else if (str.includes(',')) {
            // Ex: 1500,00
            return Number(str.replace(',', '.'));
          } else if ((str.match(/\./g) || []).length > 1) {
            // Ex: 1.500.000 -> remove todos os pontos
            return Number(str.replace(/\./g, ''));
          }

          const n = Number(str);
          return isNaN(n) ? 0 : n;
        };

        const localSuppliers = new Set(suppliers.map(s => s.nome));
        const fileIsMovimento =
          colsPresent.has('CODCONTA') ||
          colsPresent.has('CODCAIXA') ||
          colsPresent.has('CONC_OPERACAO') ||
          colsPresent.has('CREDITO') ||
          colsPresent.has('DEBITO');
        const txBatchSize = fileIsMovimento && allDataMatrix.length > 2000 ? 50 : 250;
        const supBatchSize = 250;

        let txBatch: Omit<Transaction, 'id'>[] = [];
        let supBatch: Omit<Supplier, 'id'>[] = [];
        let totalImported = 0;
        let totalFinanceiro = 0;
        // Contagens REAIS: o que o servidor criou (count/blocked), o que falhou
        // no envio e o que foi classificado pelo padrão por falta de coluna de
        // tipo — a mensagem final nunca pode contar linhas só mapeadas.
        let totalServidor = 0;
        let totalBloqueado = 0;
        let totalFalha = 0;
        let totalTipoPadrao = 0;

        for (const row of allDataMatrix) {
          const fornecedorFromCode = (() => {
            const cod = String(getRowValue(row, ['CODFORNEC', 'CODFOR']) ?? '').trim();
            if (!cod) return '';
            const map = (readJsonStorage('cn_odair_fornecedor_map') || {}) as Record<string, string>;
            return String(map[cod] || '').trim();
          })();

          const rawFornecedor = getRowValue(row, ['FORNECEDOR', 'FORNECEDORES', 'FORNECEDOR_NOME', 'NOME', 'FAVORECIDO', 'CLIENTE']);
          const fornecedorNome = String(rawFornecedor || '').trim();

          if (!fornecedorNome && !fornecedorFromCode && !fileIsMovimento) continue;
          if (fornecedorNome && fornecedorNome.toUpperCase().includes('TOTAL')) continue;
          if (fornecedorNome && (fornecedorNome.toUpperCase() === 'FORNECEDOR' || fornecedorNome.toUpperCase() === 'CLIENTE') && !fornecedorFromCode) continue;

          const rawValor = getRowValue(row, ['VALOR', 'VALOROPERACAO', 'VALOR TOTAL', 'TOTAL', 'VALOR_TOTAL', 'QUANTIA', 'PREÇO', 'PRECO', 'SAIDA', 'SAÍDA', 'PAGAMENTO']);
          const sanitizedValor = parseValor(rawValor);

          const creditoRaw = getRowValue(row, ['CREDITO']);
          const debitoRaw = getRowValue(row, ['DEBITO']);
          const creditoVal = typeof creditoRaw === 'number' ? creditoRaw : parseValor(creditoRaw);
          const debitoVal = typeof debitoRaw === 'number' ? debitoRaw : parseValor(debitoRaw);

          if (!fileIsMovimento && sanitizedValor === 0 && !rawValor) continue;
          if (fileIsMovimento && sanitizedValor === 0 && !rawValor && !(creditoVal > 0 || debitoVal > 0)) continue;

          const formatDate = (val: any) => {
            if (!val) return undefined;

            if (val instanceof Date) {
              const dt = new Date(val);
              let day = dt.getUTCDate();
              let month = dt.getUTCMonth() + 1;
              let year = dt.getUTCFullYear();
              if (!Number.isFinite(year) || year < 1990 || year > 2035) return undefined;
              return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
            }

            if (typeof val === 'number') {
              const excelEpoch = Date.UTC(1899, 11, 30);
              const dt = new Date(excelEpoch + val * 24 * 60 * 60 * 1000);
              const y = dt.getUTCFullYear();
              const m = dt.getUTCMonth() + 1;
              const d = dt.getUTCDate();
              if (!Number.isFinite(y) || y < 1990 || y > 2035) return undefined;
              return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
            }

            const str = String(val).trim();
          if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
            const [y, m, d] = str.split('-');
            const year = Number(y);
            if (!Number.isFinite(year) || year < 1990 || year > 2035) return undefined;
            return `${String(Number(d)).padStart(2, '0')}/${String(Number(m)).padStart(2, '0')}/${y}`;
          }
            if (str.includes('/')) {
              const parts = str.split('/');
              if (parts.length === 3) {
                let p0 = Number(parts[0]);
                let p1 = Number(parts[1]);
                let p2 = parts[2];
                if (p2.length === 2) p2 = '20' + p2;
                const y = Number(p2);
                if (!Number.isFinite(y) || y < 1990 || y > 2035) return undefined;
                return `${String(p0).padStart(2, '0')}/${String(p1).padStart(2, '0')}/${p2}`;
              }
            }
            return undefined;
          };

          const rawVencimento =
            getRowValue(row, ['VENCIMENTO', 'DATA VENCIMENTO', 'VENC']) ??
            getRowValue(row, ['DATA', 'EMISSAO', 'DATAEMISSAO', 'DATANOTA', 'CONC_DATA']);
          const rawPagamento = getRowValue(row, ['DATA PAGAMENTO', 'PAGAMENTO', 'DATA PAGO', 'PAGO EM']);

          const vencimentoDate = formatDate(rawVencimento);
          const pagamentoDateRaw = rawPagamento ? formatDate(rawPagamento) : undefined;
          if (!vencimentoDate) continue;

          const pagamentoDate = pagamentoDateRaw || (fileIsMovimento ? vencimentoDate : undefined);

          // Nunca envia `tipo` indefinido: o enum do lote rejeitava a linha e
          // derrubava o lote inteiro (400), descartado em silêncio pelo catch.
          // Regras (coluna → sinal → padrão DESPESA) em src/lib/importTx.ts.
          const inferred = inferirTipoLinha({
            valor: sanitizedValor,
            credito: creditoVal,
            debito: debitoVal,
            operacao: getRowValue(row, [...COLUNAS_OPERACAO]),
          });
          const tipo = inferred.tipo;
          const finalValor = inferred.valor;
          if (inferred.semSinal) totalTipoPadrao++;

          const rawStatus = String(getRowValue(row, ['STATUS', 'SITUAÇÃO', 'SITUACAO', 'PAGO', 'SIT 2']) || '').toUpperCase();
          let status: TransactionStatus = 'PENDENTE';

          if (pagamentoDate || rawStatus.includes('PAGO')) {
            status = 'PAGO';
          } else if (rawStatus.includes('VENCIDO')) {
            status = 'VENCIDO';
          }

          const rawDescricao = getRowValue(row, ['DESCRIÇÃO', 'DESCRICAO', 'OBSERVACAO', 'OBSERVAÇÃO', 'OBS 1', 'OBS 2', 'OBS', 'DETALHE']);
          const rawEmpresa = getRowValue(row, ['EMPRESA', 'UNIDADE', 'LOJA', 'OBS 2', 'GRUPO']);

          const rawBanco = getRowValue(row, ['BANCO', 'CONTA', 'INSTITUIÇÃO', 'INSTITUICAO']);

          const fornecedorNomeFinal = String(
            String(rawFornecedor || '').trim() ||
            fornecedorFromCode ||
            'Diversos'
          ).trim();

          const defaultEmpresa = (() => {
            const stored = readJsonStorage('cn_odair_default_empresa') as any;
            return String(stored?.empresa || '').trim();
          })();

          const bancoFinal =
            (rawBanco ? String(rawBanco) : '') ||
            (colsPresent.has('CODCONTA') ? `Conta ${String(getRowValue(row, ['CODCONTA']) || '').trim()}` : '');

          txBatch.push({
            uid: apiAuth.getUid() || 'guest',
            fornecedor: fornecedorNomeFinal,
            descricao: String(rawDescricao || getRowValue(row, ['OBS']) || '-'),
            empresa: String(rawEmpresa || defaultEmpresa || 'Geral'),
            vencimento: vencimentoDate,
            pagamento: pagamentoDate || undefined,
            valor: finalValor,
            status: status,
            banco: bancoFinal ? String(bancoFinal) : undefined,
            tipo
          });

          totalImported++;
          totalFinanceiro += finalValor;

          // Handle supplier
          if (!localSuppliers.has(fornecedorNomeFinal) && fornecedorNomeFinal !== 'Desconhecido') {
            supBatch.push({
              uid: apiAuth.getUid() || 'guest',
              nome: fornecedorNomeFinal,


              email: '',
              telefone: '',
              cnpj: ''
            });
            localSuppliers.add(fornecedorNomeFinal);
          }

          // Lotes menores e usar await com try-catch individual por lote para evitar queda
          if (txBatch.length >= txBatchSize) {
            const loteSize = txBatch.length;
            try {
              console.log(`Enviando lote de ${loteSize} transações...`);
              const r = await api.createTransactionsBatch(txBatch);
              totalServidor += r?.count ?? loteSize;
              totalBloqueado += r?.blocked ?? 0;
              txBatch = [];
            } catch (err) {
              console.error('Erro no lote de transações', err);
              totalFalha += loteSize;
              txBatch = [];
            }
          }
          if (supBatch.length >= supBatchSize) {
            try {
              await api.createSuppliersBatch(supBatch);
              supBatch = [];
            } catch (err) {
              console.error('Erro no lote de fornecedores', err);
              supBatch = [];
            }
          }
        }

        console.log(`Total mapeado para envio: ${totalImported} linhas. Financeiro: R$ ${totalFinanceiro}`);

        // Lotes finais
        if (txBatch.length > 0) {
          const loteSize = txBatch.length;
          try {
            console.log(`Enviando lote final de ${loteSize} transações...`);
            const r = await api.createTransactionsBatch(txBatch);
            totalServidor += r?.count ?? loteSize;
            totalBloqueado += r?.blocked ?? 0;
          } catch (err) {
            console.error(err);
            totalFalha += loteSize;
          }
        }
        if (supBatch.length > 0) {
          try {
            await api.createSuppliersBatch(supBatch);
          } catch (err) { console.error(err); }
        }

        const msgImport = montarMensagemImportacao({
          importados: totalServidor,
          bloqueados: totalBloqueado,
          falha: totalFalha,
          tipoPadrao: totalTipoPadrao,
        });
        showNotification(msgImport.mensagem, msgImport.nivel);
        fetchTransactions();
        fetchSuppliers(true);
      } catch (err) {
        console.error('Erro ao processar arquivo:', err);
        showNotification('Erro ao processar o arquivo. Verifique o formato.', 'error');
      } finally {
        if (event.target) event.target.value = '';
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleMarkAsPaidClick = useCallback(async (tx: Transaction) => {
    setShowPayModal({
      id: tx.id,
      valor: tx.valor,
      vencimento: tx.vencimento,
      transaction: tx,
    });
  }, []);

  const handleMarkAsPaidBatchClick = useCallback(async (txs: Transaction[]) => {
    if (txs.length === 0) return;
    if (banks.some(b => b.ativo)) {
      setShowPayBatchModal(txs);
    } else {
      try {
        // Só os IDs: o backend preserva juros/descontos já gravados.
        await markAsPaidBatch(txs.map(t => String(t.id)), '');
      } catch (err: any) {
        showNotification(err?.message || 'Erro ao marcar como pago.', 'error');
      }
    }
  }, [banks, markAsPaidBatch, showNotification]);

  const handleOpenLancamentos = useCallback((filters?: { status?: string; search?: string; special?: string }) => {
    if (filters) {
      // Mês/ano e página ficam salvos de visitas anteriores: sem resetar, a
      // lista abria filtrada por um período antigo (ou vazia) ao vir do painel.
      sessionStorage.setItem('cn_lancamentos_monthFilter', 'TODOS');
      sessionStorage.setItem('cn_lancamentos_yearFilter', 'TODOS');
      sessionStorage.setItem('cn_lancamentos_page', '0');
      if (filters.status) {
        sessionStorage.setItem('cn_lancamentos_statusFilter', filters.status);
      } else {
        sessionStorage.setItem('cn_lancamentos_statusFilter', 'TODOS');
      }
      if (filters.search) {
        sessionStorage.setItem('cn_lancamentos_filter', filters.search);
      } else {
        sessionStorage.setItem('cn_lancamentos_filter', '');
      }
      if (filters.special) {
        sessionStorage.setItem('cn_lancamentos_specialFilter', filters.special);
      } else {
        sessionStorage.setItem('cn_lancamentos_specialFilter', 'TODOS');
      }
    }
    setActiveTab('lancamentos');
  }, []);

  // --- Computed Stats ---
  const stats = useMemo(() => {
    let total = 0;
    let pagos = 0;
    let pendentes = 0;
    let vencidos = 0;
    const empresasSet = new Set<string>();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (const tx of transactions) {
      const baseValor = Number(tx.valor) || 0;
      const juros = Number((tx as any).juros) || 0;
      total += baseValor + juros;
      if (tx.status === 'PAGO') {
        pagos++;
      } else if (tx.status === 'VENCIDO') {
        vencidos++;
      } else {
        // Auto-detect: PENDENTE with past vencimento = VENCIDO
        const parts = tx.vencimento?.split('/');
        if (parts?.length === 3) {
          const vDate = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
          if (vDate < today) vencidos++;
          else pendentes++;
        } else {
          pendentes++;
        }
      }
      empresasSet.add(tx.empresa);
    }
    const kpis: KPI[] = [
      { label: 'VALOR TOTAL', value: total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 }), color: '#3b82f6' },
      { label: 'REGISTROS', value: transactions.length.toString(), description: 'Volume operacional', color: '#3b82f6' },
      { label: 'EMPRESAS', value: empresasSet.size.toString(), description: 'Unidades ativas', color: '#3b82f6' },
      { label: 'PENDENTES', value: pendentes.toString(), description: 'Aguardando conciliação', color: '#f59e0b' },
      { label: 'PAGOS', value: pagos.toString(), description: 'Liquidados', color: '#3b82f6' },
      { label: 'VENCIDOS', value: vencidos.toString(), description: 'Ação imediata necessária', color: '#ef4444' },
    ];
    return { total, pagos, pendentes, vencidos, kpis };
  }, [transactions]);

  // Contagem de períodos memoizada: evita varrer todas as transações a cada render.
  const periodCount = useMemo(
    () => new Set(transactions.map((t) => t.vencimento?.substring(0, 7))).size,
    [transactions],
  );

  // Skeleton de carregamento inicial
  if (isLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-6 bg-background">
        <div className="flex items-center gap-3">
          <img src={currentBrandLogo} alt="Logo" className="h-10 w-10 object-contain rounded-sm border border-surface-variant bg-surface-variant/40 p-1" />
          <h1 className="text-2xl font-black tracking-tighter premium-gradient-text font-headline">Fluxo Caixa CN</h1>
        </div>
        <div className="flex flex-col items-center gap-3">
          <div className="w-48 hover:bg-surface-variant/60 rounded-full overflow-hidden">
            <div className="h-full bg-primary rounded-full animate-[loading_1.2s_ease-in-out_infinite]" style={{ width: '60%', animation: 'pulse 1.2s ease-in-out infinite' }} />
          </div>
          <p className="text-xs text-on-surface-variant/60 font-medium">Carregando dados...</p>
        </div>
        {/* Skeleton cards */}
        <div className="grid grid-cols-3 gap-4 w-full max-w-2xl px-8 mt-4">
          {[1, 2, 3].map(i => (
            <div key={i} className="glass-card p-5 animate-pulse">
              <div className="h-2 bg-white/10 rounded w-2/3 mb-3" />
              <div className="h-6 bg-white/10 rounded w-1/2" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <AuthGuard isAuthorized={isAuthorized} onLogin={login}>
      <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="bg-surface/80 backdrop-blur-xl border-b flex justify-between items-center w-full px-4 md:px-8 py-3 fixed top-0 z-50" style={{ borderBottomColor: 'var(--hairline-strong)', boxShadow: '0 1px 0 var(--hairline), 0 12px 32px -28px rgba(0,0,0,0.9)' }}>
        <div className="flex items-center gap-4 md:gap-8">
          <div className="flex items-center gap-3">
            <img
              src={currentBrandLogo}
              alt="Logo Fluxo Caixa CN"
              className="h-9 w-9 md:h-10 md:w-10 object-contain rounded-sm border border-surface-variant bg-surface-variant/40 p-1"
            />
            <h1 className="text-xl md:text-2xl font-black tracking-tighter premium-gradient-text font-headline">Fluxo Caixa CN</h1>
          </div>

          <nav className="hidden lg:flex items-center gap-1">
            <button
              onClick={() => setActiveTab('dashboard')}
              className={cn("transition-colors duration-150 font-semibold text-sm px-3.5 py-2 rounded-lg", activeTab === 'dashboard' ? "text-primary bg-primary/15" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Dashboard
            </button>
            <button
              onClick={() => setActiveTab('lancamentos')}
              className={cn("inline-flex items-center gap-2 transition-colors duration-150 font-semibold text-sm px-3.5 py-2 rounded-lg", activeTab === 'lancamentos' ? "text-primary bg-primary/15" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              <span>Lançamentos</span>
              {stats.vencidos > 0 && (
                <span className="bg-tertiary text-white text-[11px] font-bold px-1.5 py-0.5 rounded-full leading-none">
                  {stats.vencidos}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab('fornecedores')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'fornecedores' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Fornecedores
            </button>
            <button
              onClick={() => setActiveTab('relatorios')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'relatorios' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Relatórios
            </button>
            <button
              onClick={() => setActiveTab('receitas')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'receitas' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Receitas
            </button>
            <button
              onClick={() => setActiveTab('bancos')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'bancos' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Bancos
            </button>
            <button
              onClick={() => setActiveTab('extrato')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'extrato' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Extrato OFX
            </button>
            <button
              onClick={() => setActiveTab('recorrentes')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'recorrentes' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Recorrentes
            </button>
            <button
              onClick={() => setActiveTab('configuracoes')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'configuracoes' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Configurações
            </button>
            <button
              onClick={() => setActiveTab('folha')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'folha' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Folha
            </button>
            <button
              onClick={() => setActiveTab('controle')}
              className={cn("transition duration-200 font-medium text-sm px-3 py-2 rounded-sm", activeTab === 'controle' ? "text-primary bg-primary/10" : "text-on-surface-variant hover:text-on-surface hover:bg-surface-variant/35")}
            >
              Controle
            </button>
          </nav>
        </div>
        <div className="flex items-center gap-2 md:gap-4">
          <GlobalSearch
            transactions={transactions}
            suppliers={suppliers}
            banks={banks}
            onNavigate={setActiveTab}
          />
          
          {/* Seletor de Tema Premium */}
          <div className="relative">
            <button
              onClick={() => setShowThemeDropdown(!showThemeDropdown)}
              className="p-2 text-on-surface-variant hover:bg-surface-variant/40 rounded-full transition-colors flex items-center justify-center"
              title="Escolher Tema"
            >
              <Palette size={20} />
            </button>
            {showThemeDropdown && (
              <>
                <div 
                  className="fixed inset-0 z-40" 
                  onClick={() => setShowThemeDropdown(false)} 
                />
                <div className="absolute right-0 mt-2 w-48 bg-surface border border-surface-variant rounded-lg shadow-xl py-1 z-50">
                  <div className="px-3 py-1.5 text-xs font-semibold text-on-surface-variant border-b border-surface-variant">
                    Selecione o Tema
                  </div>
                  <button
                    onClick={() => { setTheme('dark'); setShowThemeDropdown(false); }}
                    className={cn(
                      "w-full text-left px-4 py-2 text-sm transition-colors hover:bg-surface-variant/50 flex items-center justify-between",
                      theme === 'dark' ? "text-primary font-medium" : "text-on-surface"
                    )}
                  >
                    <span>Escuro (Padrão)</span>
                    {theme === 'dark' && <Check size={14} />}
                  </button>
                  <button
                    onClick={() => { setTheme('light'); setShowThemeDropdown(false); }}
                    className={cn(
                      "w-full text-left px-4 py-2 text-sm transition-colors hover:bg-surface-variant/50 flex items-center justify-between",
                      theme === 'light' ? "text-primary font-medium" : "text-on-surface"
                    )}
                  >
                    <span>Claro (Branco)</span>
                    {theme === 'light' && <Check size={14} />}
                  </button>
                  <button
                    onClick={() => { setTheme('navy'); setShowThemeDropdown(false); }}
                    className={cn(
                      "w-full text-left px-4 py-2 text-sm transition-colors hover:bg-surface-variant/50 flex items-center justify-between",
                      theme === 'navy' ? "text-primary font-medium" : "text-on-surface"
                    )}
                  >
                    <span>Neon Premium (Exemplo)</span>
                    {theme === 'navy' && <Check size={14} />}
                  </button>
                </div>
              </>
            )}
          </div>

          <button 
            onClick={logout}
            className="p-2 text-on-surface-variant hover:bg-tertiary/10 hover:text-tertiary rounded-full transition-colors hidden sm:block"
            title="Sair do Sistema"
          >
            <X size={20} />
          </button>
          <button aria-label="Notificações" className="p-2 text-on-surface-variant hover:bg-surface-variant/40 rounded-full transition-colors hidden sm:block">
            <Bell size={20} />
          </button>
        </div>
      </header>

      {/* Mobile Navigation (Bottom Bar) */}
      <nav className="lg:hidden fixed bottom-6 left-6 right-6 bg-surface/90 backdrop-blur-xl border z-50 flex justify-around items-center py-4 px-4 rounded-2xl" style={{ borderColor: 'var(--hairline-strong)', boxShadow: 'inset 0 1px 0 var(--hairline), var(--shadow-float)' }}>
        <button
          onClick={() => setActiveTab('dashboard')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'dashboard' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <LayoutDashboard size={22} strokeWidth={activeTab === 'dashboard' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Dash</span>
        </button>
        <button
          onClick={() => setActiveTab('lancamentos')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'lancamentos' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <FileText size={22} strokeWidth={activeTab === 'lancamentos' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Lanç</span>
        </button>
        <button
          onClick={() => setActiveTab('fornecedores')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'fornecedores' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <Building2 size={22} strokeWidth={activeTab === 'fornecedores' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Forn</span>
        </button>
        <button
          onClick={() => setActiveTab('relatorios')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'relatorios' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <BarChart3 size={22} strokeWidth={activeTab === 'relatorios' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Relat</span>
        </button>
        <button
          onClick={() => setActiveTab('receitas')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'receitas' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <Wallet size={22} strokeWidth={activeTab === 'receitas' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Rec</span>
        </button>
        <button
          onClick={() => setActiveTab('bancos')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'bancos' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <CreditCard size={22} strokeWidth={activeTab === 'bancos' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Bancos</span>
        </button>
        <button
          onClick={() => setActiveTab('extrato')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'extrato' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <Download size={22} strokeWidth={activeTab === 'extrato' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">OFX</span>
        </button>
        <button
          onClick={() => setActiveTab('configuracoes')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'configuracoes' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <Settings size={22} strokeWidth={activeTab === 'configuracoes' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Config</span>
        </button>
        <button
          onClick={() => setActiveTab('auditoria')}
          className={cn("flex flex-col items-center gap-1 transition", activeTab === 'auditoria' ? "text-primary scale-110" : "text-on-surface-variant opacity-60")}
        >
          <ShieldCheck size={22} strokeWidth={activeTab === 'auditoria' ? 3 : 2} />
          <span className="text-[11px] font-black uppercase tracking-tighter">Auditoria</span>
        </button>
      </nav>


      <main className="flex-grow pt-20 pb-24 lg:pb-10 px-4 md:px-8 max-w-[1920px] mx-auto w-full">
        {/* Dashboard Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between mb-6 gap-4">
          <div>
            <h2 className="text-2xl md:text-3xl font-extrabold font-headline text-on-surface mb-2 tracking-tight">
              {activeTab === 'dashboard' && '💰 Dashboard Fluxo de Caixa'}
              {activeTab === 'lancamentos' && '📋 Gestão de Lançamentos'}
              {activeTab === 'recorrentes' && '🔁 Lançamentos Recorrentes'}
              {activeTab === 'fornecedores' && '🏢 Fornecedores'}
              {activeTab === 'relatorios' && '📈 Relatórios Financeiros'}
              {activeTab === 'receitas' && '💸 Receitas'}
              {activeTab === 'bancos' && '🏦 Bancos'}
              {activeTab === 'extrato' && '📄 Importar Extrato OFX'}
              {activeTab === 'folha' && '📝 Folha de Pagamento'}
              {activeTab === 'controle' && '🛡️ Controle, Fechamento & Gestão IA'}
              {activeTab === 'configuracoes' && '⚙️ Configurações'}
              {activeTab === 'auditoria' && '📋 Log de Auditoria'}
            </h2>
            <p className="text-xs text-on-surface-variant flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="font-semibold text-primary">Grupo CN</span>
              <span aria-hidden="true">·</span>
              <span>{transactions.length.toLocaleString('pt-BR')} registros</span>
              <span aria-hidden="true">·</span>
              <span>{periodCount} períodos</span>
              <span aria-hidden="true">·</span>
              <span className="text-on-surface-variant/60">Build {(__BUILD_SHA__ || __BUILD_TIME__).slice(0, 7)}</span>
            </p>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap gap-3">
            {(activeTab === 'lancamentos' || activeTab === 'folha') && (
              <>
                <button
                  onClick={() => folhaPdfInputRef.current?.click()}
                  disabled={isProcessingFolhaPdf}
                  title="Importar Folha em PDF, Excel (.xlsx), CSV ou Print/Foto (JPG/PNG)"
                  className="bg-emerald-500/15 text-emerald-400 px-4 py-2 rounded-sm text-sm font-bold flex items-center gap-2 hover:bg-emerald-500/25 transition border border-emerald-500/30 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isProcessingFolhaPdf ? <Loader2 size={18} className="animate-spin" /> : <FileUp size={18} />}
                  Importar Folha
                </button>
                <input
                  type="file"
                  ref={folhaPdfInputRef}
                  onChange={handleFolhaPdfUpload}
                  accept=".pdf,.xlsx,.csv,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
                  multiple
                  className="hidden"
                />
              </>
            )}
            {activeTab === 'lancamentos' && (
              <>
                <button
                  onClick={() => pdfInputRef.current?.click()}
                  disabled={isProcessingPdf}
                  className="bg-primary/15 text-primary px-4 py-2 rounded-sm text-sm font-bold flex items-center gap-2 hover:bg-primary/25 transition border border-primary/25 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isProcessingPdf ? <Loader2 size={18} className="animate-spin" /> : <FileUp size={18} />}
                  Importar Boletos PDF
                </button>
                <input
                  type="file"
                  ref={pdfInputRef}
                  onChange={handlePdfUpload}
                  accept="application/pdf"
                  multiple
                  className="hidden"
                />
              </>
            )}
            <button
              onClick={() => setShowTransferModal(true)}
              className="bg-secondary/15 text-secondary px-4 py-2 rounded-sm text-sm font-bold flex items-center gap-2 hover:bg-secondary/25 transition border border-secondary/25"
            >
              <Merge size={18} /> Transferência
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              className="bg-surface-variant/20 text-on-surface px-4 py-2 rounded-sm text-sm font-bold flex items-center gap-2 hover:bg-surface-variant/40 transition border border-surface-variant"
            >
              <FileSpreadsheet size={18} className="text-primary" /> Importar CSV
            </button>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileUpload}
              accept=".xlsx, .csv"
              className="hidden"
            />
          </div>
        </div>

        {/* Tab Content */}
        <Suspense fallback={<TabFallback />}>
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, x: 10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -10 }}
            transition={{ duration: 0.2 }}
          >
            {activeTab === 'dashboard' && (
              <DashboardTab
                transactions={transactions}
                onMarkAsPaid={handleMarkAsPaidClick}
                onOpenLancamentos={handleOpenLancamentos}
                globalStats={globalStats}
                fetchStats={fetchStats}
              />
            )}
            {activeTab === 'lancamentos' && (
              <LancamentosTab
                transactions={transactions}
                contasContabeis={safeContasContabeis}
                companyOptions={safeCompanyOptions}
                onMarkAsPaid={handleMarkAsPaidClick}
                onMarkAsPaidBatch={handleMarkAsPaidBatchClick}
                deleteTransaction={deleteTransaction}
                setShowNewTxModal={(show) => {
                  if (!show) setNewTxInitialFornecedor('');
                  setShowNewTxModal(show);
                }}
                onQuickCreateSupplier={async (nome) => {
                  const clean = nome.trim();
                  if (!clean) return;
                  const exists = safeSuppliers.some(
                    (s) => normalizeSupplierName(s.nome) === normalizeSupplierName(clean)
                  );
                  if (exists) {
                    showNotification(`Fornecedor "${clean}" já está cadastrado.`, 'info');
                    return;
                  }
                  await api.createSupplier({ uid: apiAuth.getUid() || 'guest', nome: clean });
                  await fetchSuppliers(true);
                  showNotification(`Fornecedor "${clean}" cadastrado com sucesso!`, 'success');
                }}
                onOpenNewTxWithSupplier={(nome) => {
                  setNewTxInitialTipo('DESPESA');
                  setNewTxInitialFornecedor(nome.trim());
                  setShowNewTxModal(true);
                }}
                setEditingTx={setEditingTx}
                onLoadMore={(append, year, month, search, status, contaContabilId, empresa) =>
                  fetchTransactions(append, year, month, search, undefined, {
                    status,
                    conta_contabil_id: contaContabilId,
                    empresa,
                  })
                }
                isLoadingMore={isLoadingMore}
                hasMoreTransactions={hasMoreTransactions}
              />
            )}
            {activeTab === 'fornecedores' && (
              <FornecedoresTab
                suppliers={suppliers}
                transactions={transactions}
                deleteSupplier={deleteSupplier}
                setShowNewSupplierModal={setShowNewSupplierModal}
                syncSuppliers={syncSuppliers}
                mergeSuppliers={mergeSuppliers}
                mergeSuppliersAuto={mergeSuppliersAuto}
                onSelectSupplier={setDetailSupplier}
                onEditSupplier={setEditingSupplier}
              />
            )}

            {activeTab === 'relatorios' && (
                <RelatoriosTab
                  globalStats={globalStats}
                  fetchStats={fetchStats}
                  contasContabeis={contasContabeis}
                  centrosCusto={safeCentrosCusto}
                  companyOptions={safeCompanyOptions}
                />
              )}
            {activeTab === 'receitas' && <ReceitasTab transactions={transactions} onNewRevenue={() => { setNewTxInitialTipo('RECEITA'); setShowNewTxModal(true); }} />}
            {activeTab === 'bancos' && (
              <BancosTab
                banks={banks}
                transactions={transactions}
                setShowNewBankModal={setShowNewBankModal}
                setEditingBank={setEditingBank}
                deleteBank={deleteBank}
                onEditTransaction={setEditingTx}
              />
            )}
            {activeTab === 'extrato' && (
              <OFXImportTab
                transactions={transactions}
                suppliers={suppliers}
                banks={banks}
                onSuccess={() => { fetchTransactions(false, 'TODOS'); }}
                showNotification={showNotification}
                fetchTransactions={fetchTransactions}
              />
            )}
            {activeTab === 'recorrentes' && (
              <RecorrenciasPanel
                contasContabeis={safeContasContabeis}
                centrosCusto={safeCentrosCusto}
                companyOptions={safeCompanyOptions}
                banks={safeBanks}
                showNotification={showNotification}
                onGenerated={() => { fetchTransactions(); }}
              />
            )}
            {activeTab === 'folha' && (
              <Suspense fallback={<ModalFallback />}>
                <FolhaTab />
              </Suspense>
            )}
            {activeTab === 'controle' && (
              <Suspense fallback={<ModalFallback />}>
                <ControleTab
                  banks={safeBanks}
                  companyOptions={safeCompanyOptions}
                  contasContabeis={safeContasContabeis}
                  showNotification={showNotification}
                />
              </Suspense>
            )}
            {activeTab === 'auditoria' && <AuditLogsPanel />}
            {activeTab === 'configuracoes' && (
              <div className="glass-card p-10 text-center space-y-6">
                <Settings size={48} className="mx-auto text-on-surface-variant opacity-20" />
                <div className="space-y-2">
                  <h3 className="text-xl font-bold">Configurações do Sistema</h3>
                  <p className="text-on-surface-variant max-w-md mx-auto">
                    Cadastre os gestores com acesso ao sistema e gerencie as permissões de cada um.
                  </p>
                </div>

                {apiAuth.isAdmin() && (
                  <div className="pt-8 border-t border-surface-variant text-left">
                    <h4 className="text-sm font-bold text-primary mb-4 uppercase tracking-widest text-center">👥 Gerenciamento de Gestores</h4>
                    
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-5xl mx-auto">
                      {/* Formulário de Cadastro */}
                      <div className="glass-card p-6 space-y-4">
                        <h5 className="text-xs font-bold uppercase tracking-widest text-on-surface">Novo Gestor</h5>
                        <form onSubmit={handleCreatePortalUser} className="space-y-4">
                          <div>
                            <label className="block text-[10px] uppercase font-bold text-on-surface-variant mb-1">Nome Completo</label>
                            <input
                              type="text"
                              className="w-full bg-surface-variant/40 border border-surface-variant rounded-xl px-4 py-2.5 text-xs text-white outline-none focus:border-primary/50"
                              placeholder="Ex: João Silva"
                              value={newPortalUserName}
                              onChange={(e) => setNewPortalUserName(e.target.value)}
                              required
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] uppercase font-bold text-on-surface-variant mb-1">E-mail de Acesso</label>
                            <input
                              type="email"
                              className="w-full bg-surface-variant/40 border border-surface-variant rounded-xl px-4 py-2.5 text-xs text-white outline-none focus:border-primary/50"
                              placeholder="Ex: joao@grupocn.com.br"
                              value={newPortalUserEmail}
                              onChange={(e) => setNewPortalUserEmail(e.target.value)}
                              required
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] uppercase font-bold text-on-surface-variant mb-1">Senha de Acesso</label>
                            <input
                              type="password"
                              className="w-full bg-surface-variant/40 border border-surface-variant rounded-xl px-4 py-2.5 text-xs text-white outline-none focus:border-primary/50"
                              placeholder="Senha provisória"
                              value={newPortalUserPassword}
                              onChange={(e) => setNewPortalUserPassword(e.target.value)}
                              required
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] uppercase font-bold text-on-surface-variant mb-1">Papel / Permissão</label>
                            <select
                              className="w-full bg-surface-variant/40 border border-surface-variant rounded-xl px-4 py-2.5 text-xs text-white outline-none focus:border-primary/50"
                              value={newPortalUserRole}
                              onChange={(e) => setNewPortalUserRole(e.target.value)}
                            >
                              <option value="financeiro" className="bg-[#111420]">Financeiro (Lança, edita e baixa títulos)</option>
                              <option value="consulta" className="bg-[#111420]">Consulta (Somente leitura)</option>
                              <option value="admin" className="bg-[#111420]">Administrador (Acesso total + Usuários + Auditoria)</option>
                            </select>
                          </div>
                          <button
                            type="submit"
                            disabled={creatingPortalUser}
                            className="w-full bg-primary text-background py-3 rounded-xl text-xs font-black uppercase tracking-[0.1em] hover:bg-primary-dark transition disabled:opacity-50 flex items-center justify-center gap-2"
                          >
                            {creatingPortalUser ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus size={16} />}
                            {creatingPortalUser ? 'Salvando...' : 'Cadastrar Gestor'}
                          </button>
                        </form>
                      </div>

                      {/* Lista de Usuários Cadastrados */}
                      <div className="glass-card p-6 space-y-4">
                        <h5 className="text-xs font-bold uppercase tracking-widest text-on-surface">Gestores Autorizados</h5>
                        {loadingPortalUsers ? (
                          <div className="flex items-center justify-center py-12 text-on-surface-variant gap-2 text-xs">
                            <Loader2 className="w-4 h-4 animate-spin text-primary" /> Carregando gestores...
                          </div>
                        ) : portalUsers.length === 0 ? (
                          <div className="text-center py-12 text-on-surface-variant text-xs font-semibold">
                            Nenhum gestor adicional cadastrado.
                          </div>
                        ) : (
                          <div className="space-y-3 max-h-[300px] overflow-y-auto pr-1">
                            {portalUsers.map((u) => (
                              <div key={u.id} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-surface-variant/20 border border-surface-variant/40 hover:border-surface-variant transition">
                                <div className="space-y-0.5 min-w-0">
                                  <p className="text-xs font-bold text-white flex items-center gap-2 truncate">
                                    {u.name}
                                    {u.role === 'admin' && (
                                      <span className="bg-primary/20 text-primary border border-primary/20 text-[10px] px-1.5 py-0.5 rounded-md font-bold uppercase">Admin</span>
                                    )}
                                    {u.role === 'consulta' && (
                                      <span className="bg-sky-500/20 text-sky-300 border border-sky-500/20 text-[10px] px-1.5 py-0.5 rounded-md font-bold uppercase">Consulta</span>
                                    )}
                                  </p>
                                  <p className="text-[10px] text-on-surface-variant truncate">{u.email}</p>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <select
                                    value={u.role === 'user' ? 'financeiro' : u.role}
                                    onChange={async (e) => {
                                      try {
                                        await api.updateUserRole(u.id, e.target.value);
                                        showNotification(`Perfil de ${u.name} atualizado para ${e.target.value}.`, 'success');
                                        fetchPortalUsers();
                                      } catch (err: any) {
                                        showNotification(err?.message || 'Erro ao alterar perfil.', 'error');
                                      }
                                    }}
                                    className="bg-[#111420] border border-surface-variant rounded-lg px-2 py-1 text-[11px] text-white outline-none focus:border-primary"
                                    title="Alterar perfil de acesso"
                                  >
                                    <option value="admin">Admin</option>
                                    <option value="financeiro">Financeiro</option>
                                    <option value="consulta">Consulta</option>
                                  </select>
                                  <button
                                    onClick={() => handleDeletePortalUser(u.id)}
                                    className="text-tertiary/60 hover:text-tertiary hover:bg-tertiary/10 p-2 rounded-lg transition"
                                    title="Excluir gestor"
                                  >
                                    <Trash2 size={16} />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Log de Auditoria (Fase 3 - Apenas Admin) */}
                    <div className="pt-6 border-t border-surface-variant">
                      <AuditLogsPanel />
                    </div>
                  </div>
                )}

                <div className="pt-8 border-t border-surface-variant">
                  <h4 className="text-sm font-bold text-primary mb-4 uppercase tracking-widest">Identidade Visual</h4>
                  <div className="space-y-4 max-w-md mx-auto">
                    <div className="glass-card p-4">
                      <p className="text-[11px] text-on-surface-variant mb-3">Logo exibida no topo do sistema.</p>
                      <div className="flex items-center justify-center gap-3">
                        <label className="bg-primary/10 text-primary px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 hover:bg-primary/20 transition border border-primary/20 cursor-pointer">
                          <Upload size={14} /> Subir Logo
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={handleLogoUpload}
                          />
                        </label>
                        {brandLogo && (
                          <button
                            onClick={clearLogo}
                            className="bg-tertiary/10 text-tertiary px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 hover:bg-tertiary/20 transition border border-tertiary/20"
                          >
                            <X size={14} /> Remover
                          </button>
                        )}
                      </div>
                      <div className="mt-4 flex justify-center">
                        <img
                          src={currentBrandLogo}
                          alt="Prévia da logo"
                          className="h-20 w-20 object-contain rounded-sm border border-surface-variant bg-surface-variant/40 p-2"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Backup do Sistema */}
                <div className="pt-8 border-t border-surface-variant">
                  <h4 className="text-sm font-bold text-primary mb-4 uppercase tracking-widest">💾 Backup dos Dados</h4>
                  <div className="space-y-4 max-w-xl mx-auto">
                    <div className="glass-card p-6">
                      <div className="flex items-start gap-4 mb-4">
                        <div className="w-12 h-12 rounded-xl bg-primary/20 flex items-center justify-center flex-shrink-0">
                          <Download size={24} className="text-primary" />
                        </div>
                        <div className="text-left">
                          <p className="text-sm font-bold text-on-surface mb-1">Exportar Backup Completo</p>
                          <p className="text-[11px] text-on-surface-variant">
                            Baixa um arquivo JSON com todos os dados (transações, fornecedores, bancos, contas contábeis).
                            Backup automático diário também é feito via GitHub Actions.
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={handleExportBackup}
                        className="w-full bg-primary/20 text-primary px-4 py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2 hover:bg-primary/30 transition border border-primary/30"
                      >
                        <Download size={18} /> Exportar Backup Agora
                      </button>
                      <p className="text-[10px] text-on-surface-variant/60 mt-3 text-center">
                        💡 Dica: O backup automático é feito todo dia às 3h. Você pode baixar manualmente a qualquer momento.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="pt-8 border-t border-surface-variant">
                  <h4 className="text-sm font-bold text-secondary mb-4 uppercase tracking-widest">Empresas</h4>
                  <div className="space-y-4 max-w-xl mx-auto">
                    <div className="glass-card p-4">
                      <p className="text-[11px] text-on-surface-variant mb-3">Gerencie a lista de empresas usada nos lançamentos e na automação de boletos.</p>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={newCompanyName}
                          onChange={(e) => setNewCompanyName(e.target.value)}
                          placeholder="Ex: POLO NOVO"
                          className="flex-1 bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                        />
                        <button
                          onClick={() => addCompanyOption(newCompanyName)}
                          className="bg-secondary/20 text-secondary px-4 py-2 rounded-lg text-xs font-bold border border-secondary/30 hover:bg-secondary/30 transition"
                        >
                          Adicionar
                        </button>
                      </div>
                      <div className="mt-4 flex flex-wrap gap-2">
                        {safeCompanyOptions.map((company) => (
                          <span key={company} className="inline-flex items-center gap-2 bg-surface-variant/20 border border-surface-variant rounded-lg px-2 py-1.5 text-xs font-bold">
                            {editingCompany === company ? (
                              <>
                                <input
                                  value={editingCompanyName}
                                  onChange={(e) => setEditingCompanyName(e.target.value)}
                                  className="bg-transparent border border-surface-variant rounded px-2 py-1 text-xs outline-none focus:border-primary w-36"
                                />
                                <button
                                  onClick={() => saveEditCompany(company)}
                                  className="text-primary hover:text-primary/80"
                                >
                                  Salvar
                                </button>
                                <button
                                  onClick={() => {
                                    setEditingCompany(null);
                                    setEditingCompanyName('');
                                  }}
                                  className="text-on-surface-variant hover:text-on-surface"
                                >
                                  Cancelar
                                </button>
                              </>
                            ) : (
                              <>
                                <span>{company}</span>
                                <button
                                  onClick={() => startEditCompany(company)}
                                  aria-label={`Editar empresa ${company}`}
                                  className="text-secondary hover:text-secondary/80"
                                >
                                  <Edit size={12} />
                                </button>
                                <button
                                  onClick={() => removeCompanyOption(company)}
                                  aria-label={`Remover empresa ${company}`}
                                  className="text-tertiary hover:text-tertiary/80"
                                >
                                  <X size={12} />
                                </button>
                              </>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="pt-8 border-t border-surface-variant">
                  <h4 className="text-sm font-bold text-primary mb-4 uppercase tracking-widest">Centros de Custo / Unidades</h4>
                  <div className="space-y-4 max-w-3xl mx-auto">
                    <div className="glass-card p-4">
                      <div className="grid grid-cols-12 gap-2">
                        <div className="col-span-4">
                          <p className="text-[10px] font-bold uppercase text-on-surface-variant mb-1">Código</p>
                          <input
                            value={newCentroCusto.codigo}
                            onChange={(e) => setNewCentroCusto(prev => ({ ...prev, codigo: e.target.value }))}
                            placeholder="Ex: CC07"
                            className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                          />
                        </div>
                        <div className="col-span-8">
                          <p className="text-[10px] font-bold uppercase text-on-surface-variant mb-1">Nome do Centro de Custo / Unidade</p>
                          <input
                            value={newCentroCusto.nome}
                            onChange={(e) => setNewCentroCusto(prev => ({ ...prev, nome: e.target.value }))}
                            placeholder="Ex: Ensino Fundamental / Unidade Sul"
                            className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                          />
                        </div>
                      </div>
                      <div className="flex justify-end mt-3">
                        <button
                          onClick={async () => {
                            try {
                              if (!newCentroCusto.codigo.trim() || !newCentroCusto.nome.trim()) {
                                showNotification('Preencha código e nome do centro de custo.', 'error');
                                return;
                              }
                              await api.createCentroCusto({
                                codigo: newCentroCusto.codigo.trim(),
                                nome: newCentroCusto.nome.trim(),
                              });
                              setNewCentroCusto({ codigo: '', nome: '' });
                              await fetchCentrosCusto();
                              showNotification('Centro de custo cadastrado!', 'success');
                            } catch (e: any) {
                              showNotification(e?.message || 'Erro ao cadastrar centro de custo.', 'error');
                            }
                          }}
                          className="bg-secondary/10 text-secondary px-4 py-2 rounded-lg text-xs font-bold border border-secondary/20 hover:bg-secondary/20 transition"
                        >
                          Cadastrar Centro de Custo
                        </button>
                      </div>
                    </div>
                    <div className="glass-card p-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-auto pr-1">
                        {safeCentrosCusto.map((cc) => (
                          <div key={cc.id} className="flex items-center justify-between border border-surface-variant rounded-lg px-3 py-2">
                            <span className="text-xs font-medium">
                              <strong className="text-primary mr-1.5">{cc.codigo}</strong>
                              {cc.nome}
                            </span>
                            {apiAuth.isAdmin() && (
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!window.confirm(`Desativar o centro de custo "${cc.codigo} - ${cc.nome}"?`)) return;
                                  try {
                                    await api.deleteCentroCusto(cc.id);
                                    await fetchCentrosCusto();
                                    showNotification('Centro de custo desativado.', 'success');
                                  } catch (e: any) {
                                    showNotification(e?.message || 'Erro ao desativar centro de custo.', 'error');
                                  }
                                }}
                                className="text-[10px] text-tertiary hover:underline font-bold"
                              >
                                Desativar
                              </button>
                            )}
                          </div>
                        ))}
                        {safeCentrosCusto.length === 0 && (
                          <p className="text-xs text-on-surface-variant col-span-2 text-center py-4">Nenhum centro de custo cadastrado.</p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="pt-8 border-t border-surface-variant">
                  <h4 className="text-sm font-bold text-primary mb-4 uppercase tracking-widest">Plano de Contas</h4>
                  <div className="space-y-4 max-w-3xl mx-auto">
                    <div className="glass-card p-4">
                      <div className="grid grid-cols-12 gap-2">
                        <div className="col-span-3">
                          <p className="text-[10px] font-bold uppercase text-on-surface-variant mb-1">Código</p>
                          <input
                            value={newContaContabil.codigo}
                            onChange={(e) => setNewContaContabil(prev => ({ ...prev, codigo: e.target.value }))}
                            placeholder="Ex: 3.1"
                            className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                          />
                        </div>
                        <div className="col-span-6">
                          <p className="text-[10px] font-bold uppercase text-on-surface-variant mb-1">Nome</p>
                          <input
                            value={newContaContabil.nome}
                            onChange={(e) => setNewContaContabil(prev => ({ ...prev, nome: e.target.value }))}
                            placeholder="Ex: Folha de Pagamento"
                            className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                          />
                        </div>
                        <div className="col-span-3">
                          <p className="text-[10px] font-bold uppercase text-on-surface-variant mb-1">Tipo</p>
                          <select
                            value={newContaContabil.tipo}
                            onChange={(e) => setNewContaContabil(prev => ({ ...prev, tipo: e.target.value as 'DESPESA' | 'RECEITA' }))}
                            className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                          >
                            <option value="DESPESA">DESPESA</option>
                            <option value="RECEITA">RECEITA</option>
                          </select>
                        </div>
                      </div>
                      <div className="flex justify-end mt-3">
                        <button
                          onClick={async () => {
                            try {
                              if (!newContaContabil.codigo || !newContaContabil.nome) {
                                showNotification('Preencha código e nome.', 'error');
                                return;
                              }
                              await api.createContaContabil({
                                codigo: newContaContabil.codigo,
                                nome: newContaContabil.nome,
                                tipo: newContaContabil.tipo as any,
                              });
                              setNewContaContabil({ codigo: '', nome: '', tipo: 'DESPESA' });
                              await fetchContasContabeis();
                              showNotification('Conta contábil cadastrada!', 'success');
                            } catch (e) {
                              showNotification('Erro ao cadastrar conta.', 'error');
                            }
                          }}
                          className="bg-secondary/10 text-secondary px-4 py-2 rounded-lg text-xs font-bold border border-secondary/20 hover:bg-secondary/20 transition"
                        >
                          Cadastrar Conta
                        </button>
                        <button
                          onClick={async () => {
                            try {
                              await api.setupTables();
                              await fetchContasContabeis();
                              showNotification('Plano de contas padrão carregado.', 'success');
                            } catch {
                              showNotification('Erro ao carregar plano padrão.', 'error');
                            }
                          }}
                          className="ml-3 bg-primary/10 text-primary px-4 py-2 rounded-lg text-xs font-bold border border-primary/20 hover:bg-primary/20 transition"
                        >
                          Carregar Padrão
                        </button>
                      </div>
                    </div>
                    <div className="glass-card p-4">
                      <div className="grid grid-cols-2 gap-6">
                        <div>
                          <p className="text-[11px] font-bold uppercase text-on-surface-variant mb-2">Despesas</p>
                          <div className="space-y-1 max-h-64 overflow-auto pr-1">
                            {safeContasContabeis.filter(c => matchesAccountType(c, 'DESPESA')).map((c) => (
                              <div key={c.id} className="flex items-center justify-between border border-surface-variant rounded-lg px-3 py-2">
                                <span className="text-xs">{c.nome}</span>
                                <label className="text-[10px] flex items-center gap-2">
                                  <span className="text-on-surface-variant">{c.ativo ? 'Ativa' : 'Inativa'}</span>
                                  <input
                                    type="checkbox"
                                    checked={c.ativo}
                                    onChange={async (e) => {
                                      try {
                                        await api.updateContaContabil(c.id, { ativo: e.target.checked });
                                        await fetchContasContabeis();
                                      } catch {
                                        showNotification('Erro ao atualizar conta.', 'error');
                                      }
                                    }}
                                  />
                                </label>
                              </div>
                            ))}
                          </div>
                        </div>
                        <div>
                          <p className="text-[11px] font-bold uppercase text-on-surface-variant mb-2">Receitas</p>
                          <div className="space-y-1 max-h-64 overflow-auto pr-1">
                            {safeContasContabeis.filter(c => matchesAccountType(c, 'RECEITA')).map((c) => (
                              <div key={c.id} className="flex items-center justify-between border border-surface-variant rounded-lg px-3 py-2">
                                <span className="text-xs">{c.nome}</span>
                                <label className="text-[10px] flex items-center gap-2">
                                  <span className="text-on-surface-variant">{c.ativo ? 'Ativa' : 'Inativa'}</span>
                                  <input
                                    type="checkbox"
                                    checked={c.ativo}
                                    onChange={async (e) => {
                                      try {
                                        await api.updateContaContabil(c.id, { ativo: e.target.checked });
                                        await fetchContasContabeis();
                                      } catch {
                                        showNotification('Erro ao atualizar conta.', 'error');
                                      }
                                    }}
                                  />
                                </label>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="pt-8 border-t border-surface-variant">
                  <h4 className="text-sm font-bold text-primary mb-4 uppercase tracking-widest">Contas Contábeis</h4>
                  <div className="space-y-4 max-w-xl mx-auto">
                    <div className="glass-card p-4">
                      <p className="text-[11px] text-on-surface-variant mb-3">Gerencie as contas contábeis usadas na classificação de lançamentos.</p>

                      {/* Botão Carregar Padrão */}
                      <button
                        onClick={async () => {
                          try {
                            await api.setupTables();
                            await fetchContasContabeis();
                            showNotification('Contas padrão carregadas!', 'success');
                          } catch (error) {
                            showNotification('Erro ao carregar contas padrão.', 'error');
                          }
                        }}
                        className="w-full mb-4 bg-primary/10 text-primary px-4 py-2 rounded-lg text-xs font-bold border border-primary/20 hover:bg-primary/20 transition"
                      >
                        Carregar Padrão (atualiza contas antigas)
                      </button>

                      <div className="flex gap-2 mb-4">
                        <input
                          type="text"
                          value={newContaContabil.codigo}
                          onChange={(e) => setNewContaContabil({ ...newContaContabil, codigo: e.target.value })}
                          placeholder="Código (ex: 3.10)"
                          className="w-24 bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                        />
                        <input
                          type="text"
                          value={newContaContabil.nome}
                          onChange={(e) => setNewContaContabil({ ...newContaContabil, nome: e.target.value })}
                          placeholder="Nome da conta"
                          className="flex-1 bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                        />
                        <select
                          value={newContaContabil.tipo}
                          onChange={(e) => setNewContaContabil({ ...newContaContabil, tipo: e.target.value })}
                          className="bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                        >
                          <option value="DESPESA">Despesa</option>
                          <option value="RECEITA">Receita</option>
                        </select>
                        <button
                          onClick={addContaContabil}
                          className="bg-primary/20 text-primary px-4 py-2 rounded-lg text-xs font-bold border border-primary/30 hover:bg-primary/30 transition"
                        >
                          Adicionar
                        </button>
                      </div>

                      {/* Caixa de Busca */}
                      <div className="relative mb-3">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant/60" size={14} />
                        <input
                          type="text"
                          placeholder="Buscar conta..."
                          value={searchContaContabil || ''}
                          onChange={(e) => setSearchContaContabil(e.target.value)}
                          className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg pl-9 pr-4 py-2 text-sm outline-none focus:border-primary"
                        />
                      </div>

                      <div className="max-h-60 overflow-y-auto space-y-2">
                        {safeContasContabeis
                          .filter(c => {
                            const q = (searchContaContabil || '').toLowerCase();
                            if (!q) return true;
                            return c.codigo.toLowerCase().includes(q) || c.nome.toLowerCase().includes(q);
                          })
                          .map((conta) => (
                            <div key={conta.id} className="flex items-center justify-between bg-surface-variant/10 border border-surface-variant rounded-lg px-3 py-2">
                              <div className="flex items-center gap-3">
                                <span className={`text-xs font-bold px-2 py-1 rounded ${conta.tipo === 'RECEITA' ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'}`}>
                                  {conta.codigo}
                                </span>
                                <span className="text-sm">{conta.nome}</span>
                              </div>
                              <button
                                onClick={() => deleteContaContabil(conta.id)}
                                aria-label={`Excluir conta ${conta.codigo}`}
                                className="text-tertiary hover:text-tertiary/80"
                              >
                                <X size={14} />
                              </button>
                            </div>
                          ))}
                        {safeContasContabeis.length === 0 && (
                          <p className="text-center text-xs text-on-surface-variant py-4">Nenhuma conta contábil cadastrada.</p>
                        )}
                    </div>
                  </div>
                </div>
              </div>



                <div className="pt-8 border-t border-surface-variant">
                  <h4 className="text-sm font-bold text-primary mb-4 uppercase tracking-widest">Padrões de Boletos</h4>
                  <div className="space-y-4 max-w-2xl mx-auto">
                    <div className="glass-card p-4">
                      <p className="text-[11px] text-on-surface-variant mb-3">
                        Gerencie os padrões aprendidos automaticamente ao importar boletos. Se um fornecedor estiver errado, delete o padrão para que o sistema peça para configurar novamente na próxima importação.
                      </p>
                      <button
                        onClick={() => fetchBoletoPatterns()}
                        className="bg-primary/10 text-primary px-4 py-2 rounded-lg text-xs font-bold border border-primary/20 hover:bg-primary/20 transition mb-3"
                      >
                        Atualizar Lista
                      </button>
                      <div className="max-h-60 overflow-y-auto space-y-2">
                        {safeBoletoPatterns.length === 0 ? (
                          <p className="text-center text-xs text-on-surface-variant py-4">Nenhum padrão aprendido ainda.</p>
                        ) : (
                          safeBoletoPatterns.map((pattern) => (
                            <div key={pattern.id} className="flex items-center justify-between bg-surface-variant/10 border border-surface-variant rounded-lg px-3 py-2">
                              <div className="flex flex-col">
                                <span className="text-sm font-bold">{pattern.fornecedor}</span>
                                <span className="text-[10px] text-on-surface-variant">
                                  {pattern.nome_normalizado} • {pattern.confirmacoes}x confirmado
                                  {pattern.empresa && ` • ${pattern.empresa}`}
                                </span>
                              </div>
                              <button
                                onClick={() => {
                                  if (window.confirm(`Excluir padrão "${pattern.fornecedor}"?`)) {
                                    deleteBoletoPattern(pattern.id);
                                  }
                                }}
                                aria-label={`Excluir padrão de ${pattern.fornecedor}`}
                                className="text-tertiary hover:text-tertiary/80"
                              >
                                <X size={14} />
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                
              </div>
            )}
          </motion.div>
        </AnimatePresence>
        </Suspense>
      </main>

      {/* Modals */}
      <Suspense fallback={<ModalFallback />}>
      <AnimatePresence>
        {detailSupplier && (
          <SupplierDetailModal
            supplier={detailSupplier}
            transactions={transactions}
            onClose={() => setDetailSupplier(null)}
            onEdit={(s) => setEditingSupplier(s)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {editingSupplier && (
          <EditSupplierModal
            supplier={editingSupplier}
            onClose={() => setEditingSupplier(null)}
            onSave={async (id, data) => {
              await updateSupplier(id, data);
              fetchSuppliers(true);
              fetchStats();
              setDetailSupplier((prev) => (prev && prev.id === id ? { ...prev, ...data } as Supplier : prev));
            }}
          />
        )}
      </AnimatePresence>

      {showPdfImportModal && (
        <BoletoImportModal
          rows={pdfExtractedRows}
          companyOptions={safeCompanyOptions}
          contasContabeis={safeContasContabeis}
          suppliers={safeSuppliers}
          banks={safeBanks}
          transactions={safeTransactions}
          isSaving={isSavingPdfImport}
          onUpdateRow={updatePdfRow}
          onCancel={() => {
            setShowPdfImportModal(false);
            setPdfExtractedRows([]);
          }}
          onConfirm={handleConfirmPdfImport}
        />
      )}

      {folhaPdfData && (
        <FolhaPdfImportModal
          fileName={folhaPdfData.fileName}
          parsed={folhaPdfData.parsed}
          suppliers={safeSuppliers}
          banks={safeBanks}
          contasContabeis={safeContasContabeis}
          centrosCusto={safeCentrosCusto}
          companyOptions={safeCompanyOptions}
          onClose={() => setFolhaPdfData(null)}
          onSuccess={async ({ createdSuppliers, createdTxs, blockedTxs }) => {
            setFolhaPdfData(null);
            await Promise.all([
              fetchSuppliers(true),
              fetchTransactions(),
              fetchStats(),
            ]);
            const parts: string[] = [`${createdTxs} lançamento(s) da folha importado(s)`];
            if (createdSuppliers > 0) parts.push(`${createdSuppliers} fornecedor(es) cadastrado(s)`);
            if (blockedTxs > 0) parts.push(`${blockedTxs} já existente(s) ignorado(s)`);
            showNotification(parts.join(' · ') + '.', 'success');
          }}
        />
      )}

      {showNewTxModal && (
        <NewTxModal
          suppliers={safeSuppliers}
          banks={safeBanks}
          contasContabeis={safeContasContabeis}
          centrosCusto={safeCentrosCusto}
          companyOptions={safeCompanyOptions}
          setShowNewTxModal={(show) => {
            if (!show) setNewTxInitialFornecedor('');
            setShowNewTxModal(show);
          }}
          onSupplierCreated={() => {
            fetchSuppliers(true);
            showNotification('Fornecedor cadastrado com sucesso!', 'success');
          }}
          onSuccess={() => {
            setNewTxInitialFornecedor('');
            fetchTransactions();
            syncSuppliers();
            showNotification('Lançamento salvo com sucesso!', 'success');
          }}
          initialTipo={newTxInitialTipo}
          initialFornecedor={newTxInitialFornecedor}
        />
      )}

      {showNewSupplierModal && (
        <NewSupplierModal
          suppliers={safeSuppliers}
          setShowNewSupplierModal={setShowNewSupplierModal}
          onSuccess={() => {
            fetchSuppliers(true);
            showNotification('Fornecedor cadastrado com sucesso!', 'success');
          }}
        />
      )}

      {showNewBankModal && (
        <NewBankModal
          setShowNewBankModal={setShowNewBankModal}
          onSuccess={() => {
            fetchBanks(true);
            showNotification('Banco cadastrado com sucesso!', 'success');
          }}
        />
      )}

      {editingBank && (
        <EditBankModal
          bank={editingBank}
          onClose={() => setEditingBank(null)}
          onSuccess={() => {
            fetchBanks(true);
            showNotification('Banco atualizado com sucesso!', 'success');
          }}
        />
      )}

      {showPayModal && (
        <SelectBankModal
          transactionId={showPayModal.id}
          valor={showPayModal.valor}
          transaction={showPayModal.transaction}
          banks={safeBanks}
          initialDate={toInputDate(showPayModal.vencimento)}
          onClose={() => setShowPayModal(null)}
          onConfirm={async (banco, dataPagamento, partialData) => {
            try {
              await markAsPaid(
                showPayModal.id, 
                banco, 
                dataPagamento, 
                partialData && showPayModal.transaction ? {
                  ...partialData,
                  originalTx: showPayModal.transaction
                } : undefined
              );
              setShowPayModal(null);
            } catch (err: any) {
              showNotification(err?.message || 'Erro ao marcar como pago.', 'error');
            }
          }}
        />
      )}

      {showPayBatchModal && (
        <BatchPayModal
          transactions={showPayBatchModal}
          banks={safeBanks}
          initialDate={showPayBatchModal.length > 0 ? toInputDate(showPayBatchModal[0].vencimento) : undefined}
          onClose={() => setShowPayBatchModal(null)}
          onConfirm={async (items, banco, dataPagamento, options) => {
            // Só fecha o modal quando a baixa realmente concluiu; antes,
            // uma falha de rede fechava a tela e o título continuava pendente.
            try {
              await markAsPaidBatch(items, banco, dataPagamento, options);
              setShowPayBatchModal(null);
            } catch (err: any) {
              showNotification(err?.message || 'Erro ao marcar como pago.', 'error');
            }
          }}
        />
      )}

      {showTransferModal && (
        <TransferModal
          banks={safeBanks}
          companyOptions={safeCompanyOptions}
          onClose={() => setShowTransferModal(false)}
          onSubmit={handleTransferSubmit}
        />
      )}

      {editingTx && (
        <EditTxModal
          transaction={editingTx}
          suppliers={safeSuppliers}
          banks={safeBanks}
          contasContabeis={safeContasContabeis}
          centrosCusto={safeCentrosCusto}
          companyOptions={safeCompanyOptions}
          onClose={() => setEditingTx(null)}
          onUndoUnify={undoUnifyBatch}
          onSave={async (id, data, partialInfo) => {
            if (partialInfo && partialInfo.saldoRestante > 0) {
              await updateTransaction(id, data);
              const originalDesc = editingTx.descricao || '';
              const novaDescricao = originalDesc.includes('(Saldo Parcial)')
                ? originalDesc
                : `${originalDesc} (Saldo Parcial)`.trim();
              const novoNumeroBoleto = editingTx.numero_boleto
                ? `${editingTx.numero_boleto}-PARC2`
                : undefined;
              const createdRemainder = await api.createTransaction({
                uid: editingTx.uid,
                fornecedor: data.fornecedor || editingTx.fornecedor,
                descricao: novaDescricao,
                empresa: data.empresa || editingTx.empresa,
                vencimento: toInputDate(partialInfo.novoVencimentoSaldo || editingTx.vencimento),
                valor: partialInfo.saldoRestante,
                status: 'PENDENTE',
                tipo: data.tipo || editingTx.tipo,
                banco: editingTx.banco || '',
                numero_boleto: novoNumeroBoleto,
                conta_contabil_id: data.conta_contabil_id || editingTx.conta_contabil_id,
              });
              setTransactions((prev) => [
                createdRemainder,
                ...prev.map((t) => (String(t.id) === String(id) ? { ...t, ...data } : t))
              ]);
              await fetchTransactions();
              showNotification(`Lançamento atualizado para ${formatBRL(data.valor || 0)} e saldo restante de ${formatBRL(partialInfo.saldoRestante)} gerado!`, 'success');
            } else {
              await updateTransaction(id, data);
            }
          }}
        />
      )}

      </Suspense>

      {/* Footer */}
      <footer className="bg-surface border-t border-surface-variant hidden lg:flex flex-col md:flex-row justify-between items-center px-8 w-full py-6 mt-auto">
        <div>
          <p className="text-[11px] font-medium uppercase tracking-wider text-on-surface-variant">
            Dashboard Fluxo de Caixa - Grupo CN | © {new Date().getFullYear()}
          </p>
        </div>
      </footer>

      {/* Assistente Financeiro IA CN */}
      {isAuthorized && <AiAssistantWidget />}

      {/* Notification Toast */}
      <AnimatePresence>
        {notification && (
          <motion.div
            initial={{ opacity: 0, y: 50 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 50 }}
            className={cn(
              "fixed bottom-24 lg:bottom-8 right-8 z-[100] px-6 py-3 rounded-xl shadow-2xl border flex items-center gap-3",
              notification.type === 'success' && "bg-primary/20 border-primary/40 text-primary",
              notification.type === 'error' && "bg-tertiary/20 border-tertiary/40 text-tertiary",
              notification.type === 'info' && "bg-secondary/20 border-secondary/40 text-secondary"
            )}
          >
            {notification.type === 'success' && <CheckCircle size={18} />}
            {notification.type === 'error' && <X size={18} />}
            {notification.type === 'info' && <HelpCircle size={18} />}
            <span className="text-sm font-bold">{notification.message}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    </AuthGuard>
  );
}
