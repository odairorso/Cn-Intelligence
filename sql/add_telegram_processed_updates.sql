-- Deduplicação persistente de updates do Telegram entre instâncias serverless (Vercel)
CREATE TABLE IF NOT EXISTS public.telegram_processed_updates (
  update_id BIGINT PRIMARY KEY,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telegram_processed_updates_created
  ON public.telegram_processed_updates (created_at);

ALTER TABLE public.telegram_processed_updates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.telegram_processed_updates FROM anon, authenticated;
