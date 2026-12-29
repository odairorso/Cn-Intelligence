-- ─────────────────────────────────────────────────────────────────────────────
-- Tabela de empresas (nº 3 do diagnóstico)
-- Acaba com o "empresa" como texto livre: agora há uma tabela de empresas com
-- nome canônico, e lançamentos/recorrências apontam via empresa_id (FK).
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS empresas (
  id SERIAL PRIMARY KEY,
  nome VARCHAR(120) NOT NULL UNIQUE,
  ativo BOOLEAN NOT NULL DEFAULT true,
  criado_em TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Índice para buscas rápidas por nome
CREATE INDEX IF NOT EXISTS idx_empresas_nome ON empresas (nome);

-- Adiciona coluna empresa_id (nullable, para não quebrar lançamentos existentes)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE transactions ADD CONSTRAINT fk_transactions_empresa
  FOREIGN KEY (empresa_id) REFERENCES empresas(id) ON DELETE SET NULL;

ALTER TABLE recorrencias ADD COLUMN IF NOT EXISTS empresa_id INTEGER;
ALTER TABLE recorrencias ADD CONSTRAINT fk_recorrencias_empresa
  FOREIGN KEY (empresa_id) REFERENCES empresas(id) ON DELETE SET NULL;

-- Índices nas FKs
CREATE INDEX IF NOT EXISTS idx_transactions_empresa_id ON transactions (empresa_id);
CREATE INDEX IF NOT EXISTS idx_recorrencias_empresa_id ON recorrencias (empresa_id);

-- RLS (consistente com o restante do sistema)
ALTER TABLE empresas ENABLE ROW LEVEL SECURITY;

-- Permite leitura a todos autenticados (lista de empresas é pública no app)
DROP POLICY IF EXISTS "empresas_select_auth" ON empresas;
CREATE POLICY "empresas_select_auth"
  ON empresas FOR SELECT
  USING (current_setting('app.current_role', true) IN ('admin', 'financeiro', 'consulta'));

-- Apenas admin escreve (cadastra/edita/desativa empresas)
DROP POLICY IF EXISTS "empresas_write_admin" ON empresas;
CREATE POLICY "empresas_write_admin"
  ON empresas FOR ALL
  USING (current_setting('app.current_role', true) = 'admin')
  WITH CHECK (current_setting('app.current_role', true) = 'admin');
