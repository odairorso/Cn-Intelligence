import { sql } from '../_db.js';
import { RecorrenciaSchema } from '../_schemas.js';
import { handleError, getContaContabilId } from '../_utils.js';

function buildDueDateForCompetencia(competencia, diaVencimento) {
  const [yearStr, monthStr] = String(competencia).split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const safeDay = Math.min(Math.max(1, Number(diaVencimento) || 1), lastDay);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
}

// GET/POST/PUT/DELETE /api?route=recorrencias
export async function handleRecorrencias(req, res) {
  const uid = req.authUid;
  const isAdmin = req.authRole === 'admin';
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });

  if (req.method === 'GET') {
    try {
      const rows = isAdmin
        ? await sql`SELECT * FROM recorrencias WHERE (uid = ${uid} OR uid IS NULL) ORDER BY ativo DESC, dia_vencimento ASC, fornecedor ASC`
        : await sql`SELECT * FROM recorrencias WHERE uid = ${uid} ORDER BY ativo DESC, dia_vencimento ASC, fornecedor ASC`;
      return res.json(rows.map((r) => ({ ...r, valor: Number(r.valor) })));
    } catch (e) {
      return handleError(res, e, 'recorrencias.js GET');
    }
  }

  if (req.method === 'POST') {
    try {
      const result = RecorrenciaSchema.safeParse({ ...(req.body || {}), uid });
      if (!result.success) {
        return res.status(400).json({ error: 'Dados inválidos', details: result.error.flatten().fieldErrors });
      }
      const d = result.data;
      const rows = await sql`
        INSERT INTO recorrencias (
          uid, fornecedor, descricao, empresa, tipo, valor, dia_vencimento,
          frequencia, conta_contabil_id, centro_custo_id, banco, ativo
        )
        VALUES (
          ${uid}, ${d.fornecedor.trim()}, ${d.descricao.trim()}, ${d.empresa || 'CN'},
          ${d.tipo}, ROUND(${Number(d.valor)}::numeric, 2), ${d.dia_vencimento},
          ${d.frequencia || 'MENSAL'}, ${d.conta_contabil_id ?? null}, ${d.centro_custo_id ?? null},
          ${d.banco || null}, ${d.ativo !== false}
        )
        RETURNING *`;
      return res.status(201).json({ ...rows[0], valor: Number(rows[0].valor) });
    } catch (e) {
      return handleError(res, e, 'recorrencias.js POST');
    }
  }

  if (req.method === 'PUT') {
    try {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'ID obrigatório' });
      const b = req.body || {};
      const rows = await sql`
        UPDATE recorrencias SET
          fornecedor = COALESCE(${b.fornecedor ?? null}, fornecedor),
          descricao = COALESCE(${b.descricao ?? null}, descricao),
          empresa = COALESCE(${b.empresa ?? null}, empresa),
          tipo = COALESCE(${b.tipo ?? null}, tipo),
          valor = COALESCE(${b.valor !== undefined ? Number(b.valor) : null}, valor),
          dia_vencimento = COALESCE(${b.dia_vencimento !== undefined ? Number(b.dia_vencimento) : null}, dia_vencimento),
          frequencia = COALESCE(${b.frequencia ?? null}, frequencia),
          conta_contabil_id = ${b.conta_contabil_id !== undefined ? (b.conta_contabil_id || null) : sql`conta_contabil_id`},
          centro_custo_id = ${b.centro_custo_id !== undefined ? (b.centro_custo_id || null) : sql`centro_custo_id`},
          banco = ${b.banco !== undefined ? (b.banco || null) : sql`banco`},
          ativo = COALESCE(${typeof b.ativo === 'boolean' ? b.ativo : null}, ativo),
          updated_at = NOW()
        WHERE id = ${id} AND ${isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`}
        RETURNING *`;
      if (rows.length === 0) return res.status(404).json({ error: 'Recorrência não encontrada' });
      return res.json({ ...rows[0], valor: Number(rows[0].valor) });
    } catch (e) {
      return handleError(res, e, 'recorrencias.js PUT');
    }
  }

  if (req.method === 'DELETE') {
    try {
      const { id } = req.query;
      if (!id) return res.status(400).json({ error: 'ID obrigatório' });
      await sql`
        DELETE FROM recorrencias
        WHERE id = ${id} AND ${isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`}`;
      return res.status(204).end();
    } catch (e) {
      return handleError(res, e, 'recorrencias.js DELETE');
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

// POST /api?route=recorrencias-gerar
export async function handleGerarRecorrencias(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const uid = req.authUid;
  const isAdmin = req.authRole === 'admin';
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });

  try {
    const { competencia, recorrencia_id } = req.body || {};
    if (!competencia || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(competencia))) {
      return res.status(400).json({ error: 'Informe a competência no formato YYYY-MM.' });
    }

    let recs = isAdmin
      ? await sql`SELECT * FROM recorrencias WHERE (uid = ${uid} OR uid IS NULL) AND ativo = true`
      : await sql`SELECT * FROM recorrencias WHERE uid = ${uid} AND ativo = true`;

    if (recorrencia_id) {
      recs = recs.filter((r) => String(r.id) === String(recorrencia_id));
    }

    let created = 0;
    let skipped = 0;

    for (const rec of recs) {
      if (rec.ultima_geracao === competencia) {
        skipped++;
        continue;
      }

      const vDate = buildDueDateForCompetencia(competencia, rec.dia_vencimento);
      if (!vDate) {
        skipped++;
        continue;
      }

      const descFinal = `${rec.descricao} (${competencia})`;
      const valorNum = Number(Number(rec.valor).toFixed(2));

      // Evita duplicar caso já exista lançamento equivalente no mês
      const existing = await sql`
        SELECT id FROM transactions
        WHERE uid = ${rec.uid || uid}
          AND deleted_at IS NULL
          AND upper(coalesce(fornecedor, '')) = upper(${rec.fornecedor})
          AND vencimento = ${vDate}
          AND abs(valor - ${valorNum}) < 0.01
          AND upper(coalesce(descricao, '')) = upper(${descFinal})
        LIMIT 1`;

      if (existing.length > 0) {
        await sql`UPDATE recorrencias SET ultima_geracao = ${competencia}, updated_at = NOW() WHERE id = ${rec.id}`;
        skipped++;
        continue;
      }

      let resolvedCcId = rec.conta_contabil_id;
      if (!resolvedCcId) {
        resolvedCcId = await getContaContabilId(rec.fornecedor, descFinal, rec.tipo);
      }

      const inserted = await sql`
        INSERT INTO transactions (
          uid, fornecedor, descricao, empresa, vencimento, valor, status,
          banco, tipo, conta_contabil_id, centro_custo_id, created_by
        )
        VALUES (
          ${rec.uid || uid}, ${rec.fornecedor}, ${descFinal}, ${rec.empresa || 'CN'},
          ${vDate}, ROUND(${valorNum}::numeric, 2), 'PENDENTE',
          ${rec.banco || null}, ${rec.tipo}, ${resolvedCcId ?? null}, ${rec.centro_custo_id ?? null}, ${uid}
        )
        RETURNING id, fornecedor, valor, vencimento, tipo`;

      await sql`UPDATE recorrencias SET ultima_geracao = ${competencia}, updated_at = NOW() WHERE id = ${rec.id}`;

      try {
        await sql`
          INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
          VALUES (${uid}, 'CREATE_RECORRENTE', 'transactions', ${String(inserted[0].id)}, NULL, ${JSON.stringify(inserted[0])})`;
      } catch { /* ignore audit error */ }

      created++;
    }

    return res.json({ competencia, created, skipped });
  } catch (e) {
    return handleError(res, e, 'recorrencias.js handleGerarRecorrencias');
  }
}
