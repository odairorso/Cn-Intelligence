-- Memória de conversa persistente para o bot do Telegram (com RLS)
CREATE TABLE IF NOT EXISTS public.telegram_messages (
  id BIGSERIAL PRIMARY KEY,
  chat_id VARCHAR(64) NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telegram_messages_chat_created
  ON public.telegram_messages (chat_id, created_at DESC);

ALTER TABLE public.telegram_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.telegram_messages FROM anon, authenticated;
