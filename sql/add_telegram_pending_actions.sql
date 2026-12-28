-- Ação pendente do bot do Telegram: guarda o lançamento em andamento entre mensagens.
-- Evita perder o id do lançamento quando a confirmação/correção vem na mensagem seguinte
-- (ex: bot pergunta "qual conta?" e o usuário responde "3.2" / "não, troca pra CN").
CREATE TABLE IF NOT EXISTS public.telegram_pending_actions (
  chat_id VARCHAR(64) PRIMARY KEY,
  payload JSONB NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telegram_pending_actions_updated
  ON public.telegram_pending_actions (updated_at);

ALTER TABLE public.telegram_pending_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.telegram_pending_actions FROM anon, authenticated;
