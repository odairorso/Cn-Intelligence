import { sql } from '../_db.js';
import { verifyToken } from '../_middlewares/auth.js';
import { handleError } from '../_utils.js';

// Normaliza os filtros do log de auditoria. Pura (testável).
export function buildAuditFilters(query = {}) {
  const action = String(query.action || '').trim() || null;
  const search = String(query.search || '').trim() || null;
  const usuario = String(query.usuario || '').trim() || null;
  const tabela = String(query.tabela || '').trim() || null;
  const de = /^\d{4}-\d{2}-\d{2}$/.test(String(query.de || '')) ? String(query.de) : null;
  const ate = /^\d{4}-\d{2}-\d{2}$/.test(String(query.ate || '')) ? String(query.ate) : null;
  const limit = Math.min(500, Math.max(1, parseInt(String(query.limit || '100'), 10) || 100));
  return { action, search, usuario, tabela, de, ate, limit };
}

// GET /api?route=audit-logs
export async function handleAuditLogs(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const decoded = verifyToken(req);
  if (!decoded || decoded.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso negado: apenas administradores podem consultar o log de auditoria.' });
  }

  try {
    const f = buildAuditFilters(req.query);

    let query = sql`SELECT id, user_uid, action, tabela, record_id, dados_antigos, dados_novos, created_at FROM audit_logs WHERE 1=1`;
    if (f.action && f.action !== 'TODOS') {
      query = sql`${query} AND action = ${f.action}`;
    }
    if (f.search) {
      const s = `%${f.search}%`;
      query = sql`${query} AND (
        user_uid ILIKE ${s}
        OR record_id ILIKE ${s}
        OR CAST(dados_novos AS TEXT) ILIKE ${s}
        OR CAST(dados_antigos AS TEXT) ILIKE ${s}
      )`;
    }
    if (f.usuario) {
      query = sql`${query} AND user_uid ILIKE ${`%${f.usuario}%`}`;
    }
    if (f.tabela) {
      query = sql`${query} AND tabela = ${f.tabela}`;
    }
    if (f.de) {
      query = sql`${query} AND created_at::date >= ${f.de}::date`;
    }
    if (f.ate) {
      query = sql`${query} AND created_at::date <= ${f.ate}::date`;
    }

    const rows = await sql`${query} ORDER BY created_at DESC LIMIT ${f.limit}`;
    return res.json(rows);
  } catch (e) {
    return handleError(res, e, 'audit.js handleAuditLogs');
  }
}
