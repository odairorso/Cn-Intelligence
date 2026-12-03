import { sql } from '../_db.js';
import { handleError, isValidYear } from '../_utils.js';

const isRange = (val) => typeof val === 'string' && /^\d{4}-\d{4}$/.test(val);

// GET /api?route=stats — retorna agregados globais para o dashboard
export async function handleStats(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });

  try {
    const { year, period, empresa, tipo, status, search, startDate, endDate, dateField } = req.query;

    // year lixo virava 'NaN-01-01' no SQL → 500. Rejeita antes de montar data.
    if (year && year !== 'TODOS' && !isRange(year) && !isValidYear(year)) {
      return res.status(400).json({ error: 'Parâmetro year inválido (use AAAA ou AAAA-AAAA).' });
    }

    const isAdmin = req.authRole === 'admin';
    const uidFilterSql = isAdmin
      ? sql`AND (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL`
      : sql`AND uid = ${uid} AND deleted_at IS NULL`;

    // Filtros
    const empresaFilterSql = empresa && empresa !== 'TODOS' ? sql`AND upper(empresa) = upper(${empresa})` : sql``;
    const tipoFilterSql = tipo && tipo !== 'TODOS' ? sql`AND tipo = ${tipo}` : sql``;
    const statusFilterSql = status && status !== 'TODOS'
      ? (status === 'NAO_PAGO' ? sql`AND (status = 'PENDENTE' OR status = 'VENCIDO')` : sql`AND status = ${status}`)
      : sql``;

    let searchFilterSql = sql``;
    if (search) {
      const sRaw = `%${search}%`;
      searchFilterSql = sql`AND (
        immutable_unaccent(fornecedor) ILIKE immutable_unaccent(${sRaw})
        OR immutable_unaccent(coalesce(descricao, '')) ILIKE immutable_unaccent(${sRaw})
        OR immutable_unaccent(coalesce(empresa, '')) ILIKE immutable_unaccent(${sRaw})
      )`;
    }

    // Filtro de data dinâmico
    const isPaymentDate = dateField === 'pagamento';
    const dateCol = isPaymentDate ? sql`pagamento` : sql`vencimento`;

    let dateFilterSql;
    if (startDate || endDate) {
      dateFilterSql = sql`AND 1=1`;
      if (startDate) {
        dateFilterSql = sql`${dateFilterSql} AND ${dateCol} >= ${startDate}`;
      }
      if (endDate) {
        dateFilterSql = sql`${dateFilterSql} AND ${dateCol} <= ${endDate}`;
      }
      if (isPaymentDate) {
        dateFilterSql = sql`${dateFilterSql} AND pagamento IS NOT NULL`;
      }
    } else {
      if (year && year !== 'TODOS' && !isRange(year)) {
        const y = parseInt(year);
        dateFilterSql = sql`AND ${dateCol} >= ${y + '-01-01'} AND ${dateCol} <= ${y + '-12-31'}`;
        if (isPaymentDate) dateFilterSql = sql`${dateFilterSql} AND pagamento IS NOT NULL`;
      } else if (isRange(year) || isRange(period)) {
        const range = isRange(year) ? year : period;
        const [start, end] = range.split('-');
        dateFilterSql = sql`AND ${dateCol} >= ${start + '-01-01'} AND ${dateCol} <= ${end + '-12-31'}`;
        if (isPaymentDate) dateFilterSql = sql`${dateFilterSql} AND pagamento IS NOT NULL`;
      } else {
        dateFilterSql = isPaymentDate ? sql`AND pagamento IS NOT NULL` : sql``;
      }
    }

    // 1. KPIs Agrupados
    const kpiPromise = sql`
      SELECT
        COALESCE(SUM(CASE WHEN UPPER(tipo) = 'RECEITA' THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END) ELSE 0 END), 0) as total_receitas,
        COALESCE(SUM(CASE WHEN UPPER(tipo) = 'DESPESA'
          THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
             + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
          ELSE 0 END), 0) as total_despesas,
        COALESCE(SUM(CASE WHEN UPPER(tipo) = 'TRANSFERENCIA'
          THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
             + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
          ELSE 0 END), 0) as total_transferencias,
        COALESCE(SUM(
          ABS(CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
          + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
        ), 0) as total_geral,
        COUNT(CASE WHEN status = 'PAGO' AND tipo != 'TRANSFERENCIA' THEN 1 END) as count_pagos,
        COUNT(CASE WHEN (status = 'PENDENTE' OR status = 'VENCIDO') AND (vencimento >= CURRENT_DATE OR vencimento IS NULL) AND tipo != 'TRANSFERENCIA' THEN 1 END) as count_pendentes,
        COUNT(CASE WHEN (status = 'VENCIDO' OR (status = 'PENDENTE' AND vencimento < CURRENT_DATE)) AND tipo != 'TRANSFERENCIA' THEN 1 END) as count_vencidos,
        COUNT(CASE WHEN tipo != 'TRANSFERENCIA' THEN 1 END) as total_count
      FROM transactions
      WHERE 1=1 ${uidFilterSql} ${dateFilterSql} ${empresaFilterSql} ${tipoFilterSql} ${statusFilterSql} ${searchFilterSql}`;

    // 2. Fluxo Mensal
    let fluxPromise;
    const activeRange = isRange(year) ? year : (isRange(period) ? period : null);

    if (startDate || endDate) {
      fluxPromise = sql`
        SELECT
          EXTRACT(MONTH FROM ${dateCol}) as month_num,
          COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END) ELSE 0 END), 0) as receitas,
          COALESCE(SUM(CASE WHEN tipo = 'DESPESA'
            THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
               + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
            ELSE 0 END), 0) as despesas
        FROM transactions
        WHERE 1=1 ${uidFilterSql} ${dateFilterSql} ${empresaFilterSql} ${tipoFilterSql} ${statusFilterSql} ${searchFilterSql}
        GROUP BY EXTRACT(MONTH FROM ${dateCol})
        ORDER BY month_num`;
    } else if (year && year !== 'TODOS' && !activeRange) {
      const y = parseInt(year);
      fluxPromise = sql`
        SELECT
          EXTRACT(MONTH FROM ${dateCol}) as month_num,
          COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END) ELSE 0 END), 0) as receitas,
          COALESCE(SUM(CASE WHEN tipo = 'DESPESA'
            THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
               + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
            ELSE 0 END), 0) as despesas
        FROM transactions
        WHERE 1=1 ${uidFilterSql} ${dateFilterSql} ${empresaFilterSql} ${tipoFilterSql} ${statusFilterSql} ${searchFilterSql}
          AND vencimento >= ${y + '-01-01'}
          AND vencimento <= ${y + '-12-31'}
        GROUP BY EXTRACT(MONTH FROM ${dateCol})
        ORDER BY month_num`;
    } else if (activeRange) {
      const [start, end] = activeRange.split('-');
      fluxPromise = sql`
        SELECT
          EXTRACT(MONTH FROM ${dateCol}) as month_num,
          COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END) ELSE 0 END), 0) as receitas,
          COALESCE(SUM(CASE WHEN tipo = 'DESPESA'
            THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
               + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
            ELSE 0 END), 0) as despesas
        FROM transactions
        WHERE 1=1 ${uidFilterSql} ${dateFilterSql} ${empresaFilterSql} ${tipoFilterSql} ${statusFilterSql} ${searchFilterSql}
          AND vencimento >= ${start + '-01-01'}
          AND vencimento <= ${end + '-12-31'}
        GROUP BY EXTRACT(MONTH FROM ${dateCol})
        ORDER BY month_num`;
    } else {
      fluxPromise = sql`
        SELECT
          EXTRACT(MONTH FROM ${dateCol}) as month_num,
          COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END) ELSE 0 END), 0) as receitas,
          COALESCE(SUM(CASE WHEN tipo = 'DESPESA'
            THEN (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
               + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
            ELSE 0 END), 0) as despesas
        FROM transactions
        WHERE 1=1 ${uidFilterSql} ${dateFilterSql} ${empresaFilterSql} ${tipoFilterSql} ${statusFilterSql} ${searchFilterSql}
          AND vencimento >= DATE_TRUNC('year', CURRENT_DATE)
          AND vencimento < DATE_TRUNC('year', CURRENT_DATE) + INTERVAL '1 year'
        GROUP BY EXTRACT(MONTH FROM ${dateCol})
        ORDER BY month_num`;
    }

    // 3. Top Fornecedores
    const supplierPromise = sql`
      SELECT
        fornecedor as name,
        COALESCE(SUM(
          (CASE WHEN valor = 'NaN'::numeric THEN 0 ELSE valor END)
          + (CASE WHEN juros IS NULL OR juros = 'NaN'::numeric THEN 0 ELSE juros END)
        ), 0) as value
      FROM transactions
      WHERE 1=1 AND tipo != 'TRANSFERENCIA' ${uidFilterSql} ${dateFilterSql} ${empresaFilterSql} ${tipoFilterSql} ${statusFilterSql} ${searchFilterSql}
      GROUP BY fornecedor
      ORDER BY value DESC
      LIMIT 10`;

    const yearPromise = sql`
      SELECT DISTINCT EXTRACT(YEAR FROM ${dateCol})::int as year
      FROM transactions
      WHERE 1=1 ${uidFilterSql} AND ${dateCol} IS NOT NULL
      ORDER BY year DESC`;

    // As quatro consultas são independentes: rodam em paralelo (antes eram
    // sequenciais, somando 4 idas ao banco em série a cada carga do dashboard).
    const [kpiRows, fluxRows, supplierRows, yearRows] = await Promise.all([
      kpiPromise, fluxPromise, supplierPromise, yearPromise,
    ]);

    return res.json({
      kpis: kpiRows[0],
      monthlyFlux: fluxRows,
      topSuppliers: supplierRows,
      years: yearRows.map(r => r.year).filter(Boolean)
    });
  } catch (e) {
    return handleError(res, e, 'stats.js handleStats');
  }
}
