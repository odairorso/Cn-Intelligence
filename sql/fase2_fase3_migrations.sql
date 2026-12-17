-- Fase 2 e Fase 3: Lançamentos Recorrentes, Conciliação OFX e Índices de Auditoria

CREATE TABLE IF NOT EXISTS public.recorrencias (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  uid VARCHAR(100) NOT NULL,
  fornecedor VARCHAR(255) NOT NULL,
  descricao TEXT NOT NULL,
  empresa VARCHAR(100) DEFAULT 'CN',
  tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('RECEITA', 'DESPESA')),
  valor NUMERIC(15,2) NOT NULL CHECK (valor > 0),
  dia_vencimento INTEGER NOT NULL CHECK (dia_vencimento BETWEEN 1 AND 31),
  frequencia VARCHAR(20) NOT NULL DEFAULT 'MENSAL' CHECK (frequencia IN ('MENSAL', 'QUINZENAL', 'ANUAL')),
  conta_contabil_id INTEGER REFERENCES public.contas_contabeis(id) ON DELETE SET NULL,
  centro_custo_id INTEGER REFERENCES public.centros_custo(id) ON DELETE SET NULL,
  banco VARCHAR(120),
  ativo BOOLEAN DEFAULT true,
  ultima_geracao VARCHAR(7),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recorrencias_uid_ativo
  ON public.recorrencias (uid, ativo);

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS conciliado_ofx BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS ofx_fitid VARCHAR(120);

CREATE INDEX IF NOT EXISTS idx_transactions_ofx_fitid
  ON public.transactions (ofx_fitid)
  WHERE ofx_fitid IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON public.audit_logs (created_at DESC);
