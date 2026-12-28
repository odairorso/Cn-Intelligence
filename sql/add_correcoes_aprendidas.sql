-- Aprendizado de correções do agente de IA (Telegram/Web):
-- associa fornecedor → empresa e/ou conta contábil, para o bot acertar
-- a classificação nas próximas vezes sem perguntar de novo.
CREATE TABLE IF NOT EXISTS public.correcoes_aprendidas (
  id SERIAL PRIMARY KEY,
  uid VARCHAR(100) NOT NULL,
  fornecedor_normalizado VARCHAR(255) NOT NULL,
  fornecedor VARCHAR(255),
  empresa VARCHAR(100),
  conta_contabil_id INTEGER REFERENCES public.contas_contabeis(id) ON DELETE SET NULL,
  confirmacoes INTEGER NOT NULL DEFAULT 1,
  atualizado_em TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE (uid, fornecedor_normalizado)
);

CREATE INDEX IF NOT EXISTS idx_correcoes_aprendidas_uid
  ON public.correcoes_aprendidas (uid, confirmacoes DESC);

ALTER TABLE public.correcoes_aprendidas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.correcoes_aprendidas FROM anon, authenticated;
