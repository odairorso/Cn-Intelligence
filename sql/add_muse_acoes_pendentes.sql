-- ─────────────────────────────────────────────────────────────────────────────
-- Ações pendentes do assistente "Muse" (confirmação antes de gravar).
-- O fluxo é: 1ª chamada retorna "bloqueado_por_guarda" com os dados a gravar
-- + um codigo_confirmacao; 2ª chamada com esse código executa a ação.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS muse_acoes_pendentes (
  id SERIAL PRIMARY KEY,
  codigo VARCHAR(64) NOT NULL UNIQUE,
  acao VARCHAR(60) NOT NULL,
  dados_novos JSONB NOT NULL,
  dados_antigos JSONB,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  expira_em TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes'),
  confirmado BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_muse_acoes_pendentes_codigo
  ON muse_acoes_pendentes (codigo);
CREATE INDEX IF NOT EXISTS idx_muse_acoes_pendentes_expira
  ON muse_acoes_pendentes (expira_em);

ALTER TABLE muse_acoes_pendentes ENABLE ROW LEVEL SECURITY;
