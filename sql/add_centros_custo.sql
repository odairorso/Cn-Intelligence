-- Fase 1: Centros de Custo / Unidades
CREATE TABLE IF NOT EXISTS public.centros_custo (
  id SERIAL PRIMARY KEY,
  codigo VARCHAR(20) UNIQUE NOT NULL,
  nome VARCHAR(255) NOT NULL,
  ativo BOOLEAN DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

INSERT INTO public.centros_custo (codigo, nome, ativo)
VALUES
  ('CC01', 'Administrativo', true),
  ('CC02', 'Pedagógico', true),
  ('CC03', 'Manutenção e Infraestrutura', true),
  ('CC04', 'Comercial e Marketing', true),
  ('CC05', 'Tecnologia (TI)', true),
  ('CC06', 'Financeiro e Diretoria', true)
ON CONFLICT (codigo) DO NOTHING;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS centro_custo_id INTEGER REFERENCES public.centros_custo(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_centro_custo_id
  ON public.transactions (centro_custo_id)
  WHERE deleted_at IS NULL;
