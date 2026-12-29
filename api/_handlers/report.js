// Relatório financeiro em PDF (rota autenticada).
// Gera o PDF no backend com jspdf-autotable (não corta colunas largas),
// diferente do print do navegador que truncava colunas como fornecedor/descrição.
import { sql } from '../_db.js';
import { verifyToken } from '../_middlewares/auth.js';
import { handleError } from '../_utils.js';
import { generateReportPdfBuffer } from '../_report.js';

const toInt = (v, fallback) => {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

// GET /api?route=relatorio-pdf&empresa=...&status=...&vencimento_inicio=...&vencimento_fim=...&tipo=...&termo=...&limit=...
export async function handleRelatorioPdf(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const decoded = verifyToken(req);
  if (!decoded) return res.status(401).json({ error: 'Autenticação necessária.' });
  const uid = decoded.uid || decoded.user_uid || process.env.APP_UID || 'odair';
  const isAdmin = decoded.role === 'admin';
  const scopeBase = isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`;

  const empresa = String(req.query.empresa || '').trim() || null;
  const status = String(req.query.status || '').trim().toUpperCase() || null;
  const vencInicio = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.vencimento_inicio || '')) ? String(req.query.vencimento_inicio) : null;
  const vencFim = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.vencimento_fim || '')) ? String(req.query.vencimento_fim) : null;
  const tipo = String(req.query.tipo || '').trim().toUpperCase() || null;
  const termo = String(req.query.termo || '').trim() || null;
  const limit = Math.min(500, toInt(req.query.limit, 200));

  try {
    let where = sql`${scopeBase} AND deleted_at IS NULL AND tipo != 'TRANSFERENCIA'`;
    if (empresa) where = sql`${where} AND empresa = ${empresa}`;
    if (status) where = sql`${where} AND status = ${status}`;
    if (tipo) where = sql`${where} AND tipo = ${tipo}`;
    if (vencInicio) where = sql`${where} AND vencimento >= ${vencInicio}`;
    if (vencFim) where = sql`${where} AND vencimento <= ${vencFim}`;
    if (termo) {
      const t = `%${termo}%`;
      where = sql`${where} AND (
        immutable_unaccent(fornecedor) ILIKE immutable_unaccent(${t})
        OR immutable_unaccent(coalesce(descricao, '')) ILIKE immutable_unaccent(${t})
      )`;
    }

    const rows = await sql`
      SELECT
        id, fornecedor, descricao, empresa, tipo, status, banco,
        TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento,
        TO_CHAR(pagamento, 'YYYY-MM-DD') AS pagamento,
        valor::numeric AS valor,
        juros::numeric AS juros,
        conta_contabil_id, centro_custo_id
      FROM transactions
      WHERE ${where}
      ORDER BY vencimento DESC, created_at DESC
      LIMIT ${limit}
    `;

    const resumo = await sql`
      SELECT
        COUNT(*)::int AS qtd_total,
        COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN valor ELSE 0 END), 0)::numeric AS soma_receitas,
        COALESCE(SUM(CASE WHEN tipo = 'DESPESA' THEN valor ELSE 0 END), 0)::numeric AS soma_despesas,
        COALESCE(SUM(valor), 0)::numeric AS soma_total,
        COALESCE(SUM(CASE WHEN status != 'PAGO' THEN valor ELSE 0 END), 0)::numeric AS soma_aberto
      FROM transactions
      WHERE ${where}
    `;

    const pdf = generateReportPdfBuffer('Relatório Financeiro CN', {
      filtros: { empresa, status, tipo, vencimento_inicio: vencInicio, vencimento_fim: vencFim, termo },
      resumo: {
        soma_total: Number(resumo[0].soma_total || 0),
        soma_receitas: Number(resumo[0].soma_receitas || 0),
        soma_despesas: Number(resumo[0].soma_despesas || 0),
        soma_aberto: Number(resumo[0].soma_aberto || 0),
        qtd_total: Number(resumo[0].qtd_total || 0),
      },
      lancamentos: rows.map((r) => ({
        ...r,
        valor_base: Number(r.valor || 0),
        valor_total: Number(r.valor || 0) + Number(r.juros || 0),
      })),
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`);
    res.setHeader('Content-Length', String(pdf.buffer.length));
    return res.end(pdf.buffer);
  } catch (e) {
    console.error('[relatorio-pdf] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao gerar relatório PDF.' });
  }
}
