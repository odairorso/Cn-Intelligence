-- ─────────────────────────────────────────────────────────────────────────────
-- Retenção do log de auditoria (nº 5)
-- NÃO roda automaticamente. Execute manualmente quando quiser liberar espaço.
-- O log cresce pra sempre; aqui você confere e (opcionalmente) apaga os antigos.
-- ─────────────────────────────────────────────────────────────────────────────

-- 1) DRY-RUN: veja quantos logs são mais velhos que N dias (sem apagar nada).
SELECT COUNT(*) AS logs_mais_velhos
FROM public.audit_logs
WHERE created_at < NOW() - INTERVAL '365 days';

-- 2) (Opcional) Arquiva antes de apagar — preserva o histórico numa tabela à parte.
-- CREATE TABLE IF NOT EXISTS public.audit_logs_arquivo AS
-- SELECT * FROM public.audit_logs WHERE created_at < NOW() - INTERVAL '365 days';

-- 3) Apaga os logs antigos (só execute depois de conferir o dry-run/arquivo acima).
-- DELETE FROM public.audit_logs WHERE created_at < NOW() - INTERVAL '365 days';
