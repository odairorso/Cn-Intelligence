export type TransactionStatus = 'PAGO' | 'PENDENTE' | 'VENCIDO';

export interface Supplier {
  id: string;
  uid: string;
  nome: string;
  email?: string;
  telefone?: string;
  cnpj?: string;
  endereco?: string;
  cidade?: string;
  estado?: string;
  categoria?: string;
  observacoes?: string;
  transaction_count?: number;
}

export interface Transaction {
  id: string;
  uid: string;
  fornecedor: string;
  descricao: string;
  empresa: string;
  vencimento: string;
  pagamento?: string;
  valor: number;
  status: TransactionStatus;
  banco?: string;
  tipo?: 'RECEITA' | 'DESPESA' | 'TRANSFERENCIA';
  juros?: number;
  numero_boleto?: string;
  conta_contabil_id?: number;
  centro_custo_id?: number | null;
  conciliado_ofx?: boolean;
  ofx_fitid?: string | null;
  ordem_extrato?: number | null;
  lote_pagamento_id?: string | null;
  lote_pagamento_descricao?: string | null;
  comprovante_url?: string | null;
  comprovante_nome?: string | null;
  observacao?: string;
  created_at?: string;
  updated_at?: string;
  paid_at?: string;
}


export interface KPI {
  label: string;
  value: string;
  trend?: string;
  description?: string;
  color: string;
}

export interface ChartData {
  name: string;
  value: number;
  projected?: number;
}

export interface Bank {
  id: string;
  uid: string;
  nome: string;
  agencia?: string;
  conta?: string;
  saldo: number;
  limite?: number;
  ativo: boolean;
  total_pago?: number;
}

export interface ContaContabil {
  id: number;
  codigo: string;
  nome: string;
  tipo: string;
  ativo: boolean;
}

export interface CentroCusto {
  id: number;
  codigo: string;
  nome: string;
  ativo: boolean;
}

export interface Recorrencia {
  id: string;
  uid: string;
  fornecedor: string;
  descricao: string;
  empresa: string;
  tipo: 'RECEITA' | 'DESPESA';
  valor: number;
  dia_vencimento: number;
  frequencia: 'MENSAL' | 'QUINZENAL' | 'ANUAL';
  conta_contabil_id?: number | null;
  centro_custo_id?: number | null;
  banco?: string | null;
  ativo: boolean;
  ultima_geracao?: string | null;
  created_at?: string;
}

export interface AuditLogEntry {
  id: string;
  user_uid: string;
  action: string;
  tabela: string;
  record_id?: string | null;
  dados_antigos?: Record<string, any> | null;
  dados_novos?: Record<string, any> | null;
  created_at: string;
}
