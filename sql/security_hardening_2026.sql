-- Hardening de Segurança (Auditoria 4 Passos - Estilo Cloudflare Security Audit)
ALTER TABLE public.centros_custo ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recorrencias ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.centros_custo FROM anon, authenticated;
REVOKE ALL ON TABLE public.recorrencias FROM anon, authenticated;

DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('immutable_unaccent', 'immutable_regexp_replace')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_catalog', fn.sig);
  END LOOP;
END $$;
