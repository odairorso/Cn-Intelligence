import { sql } from '../_db.js';
import { verifyToken } from '../_middlewares/auth.js';
import { handleError } from '../_utils.js';

// GET /api?route=audit-logs
export async function handleAuditLogs(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const decoded = verifyToken(req);
  if (!decoded || decoded.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso negado: apenas administradores podem consultar o log de auditoria.' });
  }

  try {
    const { action, limit, search } = req.query;
    const parsedLimit = Math.min(Math.max(parseInt(String(limit || '100'), 10) || 100, 1), 500);

    let query = sql`SELECT id, user_uid, action, tabela, record_id, dados_antigos, dados_novos, created_at FROM audit_logs WHERE 1=1`;
    if (action && action !== 'TODOS') {
      query = sql`${query} AND action = ${String(action)}`;
    }
    if (search && String(search).trim()) {
      const s = `%${String(search).trim()}%`;
      query = sql`${query} AND (
        user_uid ILIKE ${s}
        OR record_id ILIKE ${s}
        OR CAST(dados_novos AS TEXT) ILIKE ${s}
        OR CAST(dados_antigos AS TEXT) ILIKE ${s}
      )`;
    }

    const rows = await sql`${query} ORDER BY created_at DESC LIMIT ${parsedLimit}`;
    return res.json(rows);
  } catch (e) {
    return handleError(res, e, 'audit.js handleAuditLogs');
  }
}
