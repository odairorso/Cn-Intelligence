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

// GET /api?route=audit-resumo — resumo agregado do log (para "ver no que melhorar").
// Aceita os mesmos filtros de audit-logs (action/usuario/tabela/de/ate) e devolve
// contagens por ação, por usuário, por tabela e por dia.
export async function handleAuditResumo(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const decoded = verifyToken(req);
  if (!decoded || decoded.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso negado: apenas administradores podem consultar a auditoria.' });
  }

  try {
    const f = buildAuditFilters(req.query);

    let where = sql`WHERE 1=1`;
    if (f.action && f.action !== 'TODOS') where = sql`${where} AND action = ${f.action}`;
    if (f.usuario) where = sql`${where} AND user_uid ILIKE ${`%${f.usuario}%`}`;
    if (f.tabela) where = sql`${where} AND tabela = ${f.tabela}`;
    if (f.de) where = sql`${where} AND created_at::date >= ${f.de}::date`;
    if (f.ate) where = sql`${where} AND created_at::date <= ${f.ate}::date`;

    const [total, porAcao, porUsuario, porTabela, porDia] = await Promise.all([
      sql`SELECT COUNT(*)::int AS qtd FROM audit_logs ${where}`,
      sql`SELECT action, COUNT(*)::int AS qtd FROM audit_logs ${where} GROUP BY action ORDER BY qtd DESC`,
      sql`SELECT user_uid, COUNT(*)::int AS qtd FROM audit_logs ${where} GROUP BY user_uid ORDER BY qtd DESC LIMIT 20`,
      sql`SELECT tabela, COUNT(*)::int AS qtd FROM audit_logs ${where} GROUP BY tabela ORDER BY qtd DESC`,
      sql`SELECT TO_CHAR(created_at, 'YYYY-MM-DD') AS dia, COUNT(*)::int AS qtd FROM audit_logs ${where} GROUP BY 1 ORDER BY 1 DESC LIMIT 30`,
    ]);

    return res.json({
      total: total[0].qtd,
      por_acao: porAcao,
      por_usuario: porUsuario,
      por_tabela: porTabela,
      por_dia: porDia,
    });
  } catch (e) {
    return handleError(res, e, 'audit.js handleAuditResumo');
  }
}
