// ─────────────────────────────────────────────────────────────────────────────
// API somente leitura para o assistente "Muse".
// Autenticada por MUSE_API_TOKEN (Bearer ou header x-muse-token).
// Apenas SELECT — nunca cria, edita ou apaga nada.
// ─────────────────────────────────────────────────────────────────────────────
import { sql } from '../_db.js';
import { safeEqual } from '../_utils.js';

// Valida o token do Muse (timing-safe). Retorna false se a API estiver desabilitada
// (MUSE_API_TOKEN ausente), se o token for vazio ou se não bater.
export function isValidMuseToken(provided) {
  const expected = process.env.MUSE_API_TOKEN;
  if (!expected) return false;
  if (typeof provided !== 'string') return false;
  const clean = provided.trim();
  if (!clean) return false;
  return safeEqual(clean, expected);
}

const toInt = (v, fallback) => {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

// Normaliza os filtros de lançamentos vindos da query string.
export function buildFilters(query = {}) {
  const empresa = String(query.empresa || '').trim() || null;
  const status = String(query.status || '').trim().toUpperCase() || null;
  const vencInicio = /^\d{4}-\d{2}-\d{2}$/.test(String(query.vencimento_inicio || ''))
    ? String(query.vencimento_inicio) : null;
  const vencFim = /^\d{4}-\d{2}-\d{2}$/.test(String(query.vencimento_fim || ''))
    ? String(query.vencimento_fim) : null;
  const termo = String(query.termo || '').trim() || null;
  const limit = Math.min(200, toInt(query.limit, 100));
  return { empresa, status, vencInicio, vencFim, termo, limit };
}

// GET /api?route=muse-lancamentos
// Filtros: empresa, status (PAGO|PENDENTE|VENCIDO|CANCELADO), vencimento_inicio,
// vencimento_fim (YYYY-MM-DD), termo (busca em fornecedor/descrição), limit (1..200).
export async function handleMuseLancamentos(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const f = buildFilters(req.query);
  try {
    let where = sql`uid = ${uid} AND deleted_at IS NULL AND tipo != 'TRANSFERENCIA'`;
    if (f.empresa) where = sql`${where} AND empresa = ${f.empresa}`;
    if (f.status) where = sql`${where} AND status = ${f.status}`;
    if (f.vencInicio) where = sql`${where} AND vencimento >= ${f.vencInicio}`;
    if (f.vencFim) where = sql`${where} AND vencimento <= ${f.vencFim}`;
    if (f.termo) {
      const t = `%${f.termo}%`;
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
      LIMIT ${f.limit}
    `;

    return res.json({
      total: rows.length,
      limit: f.limit,
      filtros: {
        empresa: f.empresa,
        status: f.status,
        vencimento_inicio: f.vencInicio,
        vencimento_fim: f.vencFim,
        termo: f.termo,
      },
      lancamentos: rows,
    });
  } catch (e) {
    console.error('[muse-lancamentos] erro:', e.message);
    return res.status(500).json({ error: 'Erro ao consultar lançamentos.' });
  }
}

// GET /api?route=muse-saldos — saldos das contas bancárias (saldo + movimentação paga).
export async function handleMuseSaldos(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });
  try {
    const rows = await sql`
      SELECT
        b.id, b.nome, b.agencia, b.conta, b.ativo,
        COALESCE(b.saldo, 0)::numeric AS saldo_inicial,
        COALESCE(b.limite, 0)::numeric AS limite,
        COALESCE((
          SELECT SUM(
            CASE
              WHEN t.valor = 'NaN'::numeric THEN 0
              WHEN t.tipo = 'RECEITA' THEN (t.valor + COALESCE(t.juros, 0))
              WHEN t.tipo = 'DESPESA' THEN -(t.valor + COALESCE(t.juros, 0))
              WHEN t.tipo = 'TRANSFERENCIA' THEN t.valor
              ELSE -(t.valor + COALESCE(t.juros, 0))
            END
          )
          FROM transactions t
          WHERE t.uid = b.uid
            AND t.deleted_at IS NULL
            AND t.status = 'PAGO'
            AND regexp_replace(upper(coalesce(t.banco, '')), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(coalesce(b.nome, '')), '[^A-Z0-9]', '', 'g')
        ), 0)::numeric AS movimentacao_paga
      FROM banks b
      WHERE b.uid = ${uid}
      ORDER BY b.nome ASC
    `;

    const saldos = rows.map((b) => {
      const saldoInicial = Number(b.saldo_inicial || 0);
      const movPaga = Number(b.movimentacao_paga || 0);
      const saldoAtual = Math.round((saldoInicial + movPaga) * 100) / 100;
      const limite = Number(b.limite || 0);
      return {
        id: b.id,
        nome: b.nome,
        agencia: b.agencia,
        conta: b.conta,
        ativo: b.ativo,
        saldo_inicial: saldoInicial,
        movimentacao_paga: movPaga,
        saldo_atual: saldoAtual,
        limite,
        disponivel_com_limite: Math.round((saldoAtual + limite) * 100) / 100,
      };
    });

    return res.json({ saldos });
  } catch (e) {
    console.error('[muse-saldos] erro:', e.message);
    return res.status(500).json({ error: 'Erro ao consultar saldos.' });
  }
}

// GET /api?route=muse-contas-contabeis — plano de contas contábeis.
export async function handleMuseContasContabeis(req, res) {
  try {
    const rows = await sql`
      SELECT id, codigo, nome, tipo, ativo
      FROM contas_contabeis
      WHERE ativo = true
      ORDER BY tipo, codigo ASC
    `;
    return res.json({ contas_contabeis: rows });
  } catch (e) {
    console.error('[muse-contas-contabeis] erro:', e.message);
    return res.status(500).json({ error: 'Erro ao consultar contas contábeis.' });
  }
}
