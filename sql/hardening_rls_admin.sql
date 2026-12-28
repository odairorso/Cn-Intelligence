-- ─────────────────────────────────────────────────────────────────────────────
-- Políticas RLS explícitas para as tabelas admin que ficaram sem política.
-- (A auditoria de 2026-08 apontou: api_logs, audit_logs, portal_users, rate_limits,
--  security_audit com RLS ativo mas sem políticas. api_logs e portal_users já
--  ganharam políticas no hardening.sql; esta migração cobre as três restantes.)
-- O backend acessa via papel `postgres` (bypassa RLS) — estas políticas só
-- governam o acesso anon/authenticated (Supabase REST), deixando tudo negado
-- por padrão de forma explícita e documentada.
-- ─────────────────────────────────────────────────────────────────────────────

-- audit_logs: INSERT liberado (o backend/agente grava), leitura só admin.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "audit_logs_insert" ON audit_logs;
CREATE POLICY "audit_logs_insert"
    ON audit_logs FOR INSERT
    WITH CHECK (true);
DROP POLICY IF EXISTS "audit_logs_select_admin" ON audit_logs;
CREATE POLICY "audit_logs_select_admin"
    ON audit_logs FOR SELECT
    USING (current_setting('app.current_role', true) = 'admin');

-- security_audit: leitura só admin (escrita é interna do backend).
ALTER TABLE security_audit ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "security_audit_select_admin" ON security_audit;
CREATE POLICY "security_audit_select_admin"
    ON security_audit FOR SELECT
    USING (current_setting('app.current_role', true) = 'admin');

-- rate_limits: tabela interna do backend (controle de taxa). Nega anon/authenticated.
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rate_limits FROM anon, authenticated;
