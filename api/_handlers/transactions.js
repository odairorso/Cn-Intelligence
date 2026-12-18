import crypto from 'crypto';
import { sql, parseDateToPg, transaction } from '../_db.js';
import { normalizeBoletoNumber, sanitizeObject, handleError, getContaContabilId, moneyForInsert, isValidYear, isValidMonth } from '../_utils.js';
import { TransactionSchema, TransactionBatchSchema } from '../_schemas.js';

// ── Audit Log Helper ────────────────────────────────────────────────────────
async function auditLog(userUid, action, recordId, dadosAntigos, dadosNovos) {
  try {
    await sql`
      INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
      VALUES (
        ${userUid},
        ${action},
        'transactions',
        ${recordId ? String(recordId) : null},
        ${dadosAntigos ? JSON.stringify(dadosAntigos) : null},
        ${dadosNovos ? JSON.stringify(dadosNovos) : null}
      )
    `;
  } catch (e) {
    // Nunca bloquear a operação principal por falha de log
    console.error('[auditLog] Erro ao gravar:', e.message);
  }
}

// GET /api?route=transactions
export async function handleTransactions(req, res) {
  if (req.method === 'GET') {
    try {
      const uid = req.authUid;
      const isAdmin = req.authRole === 'admin';
      const { limit, offset, year, month, search, tipo, empresa, status, conta_contabil_id, centro_custo_id, startDate, endDate, dateField } = req.query;

      if (!uid || uid === 'undefined' || uid === 'null') {
        return res.status(401).json({ error: 'Identificação de usuário (UID) obrigatória para esta operação.' });
      }

      // year/month lixos viravam 'NaN-01-01'/'2026-abc-01' no SQL → 500.
      if (year && year !== 'TODOS' && !isValidYear(year)) {
        return res.status(400).json({ error: 'Parâmetro year inválido (use AAAA).' });
      }
      if (month && month !== 'TODOS' && !isValidMonth(month)) {
        return res.status(400).json({ error: 'Parâmetro month inválido (use 01 a 12 ou TODOS).' });
      }

      const defaultLimit = 100;
      const maxLimit = 5000;
      let parsedLimit = limit ? parseInt(limit, 10) : defaultLimit;
      let parsedOffset = offset ? parseInt(offset, 10) : 0;
      if (!Number.isFinite(parsedLimit) || parsedLimit < 1) parsedLimit = defaultLimit;
      if (parsedLimit > maxLimit) parsedLimit = maxLimit;
      if (!Number.isFinite(parsedOffset) || parsedOffset < 0) parsedOffset = 0;

      let query = isAdmin
        ? sql`SELECT * FROM transactions WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL`
        : sql`SELECT * FROM transactions WHERE uid = ${uid} AND deleted_at IS NULL`;
      if (tipo && tipo !== 'TODOS') query = sql`${query} AND tipo = ${tipo}`;
      if (empresa && empresa !== 'TODOS') query = sql`${query} AND upper(empresa) = upper(${empresa})`;
      if (status && status !== 'TODOS') {
        if (status === 'NAO_PAGO') {
          query = sql`${query} AND (status = 'PENDENTE' OR status = 'VENCIDO')`;
        } else if (status === 'VENCIDO') {
          query = sql`${query} AND (status = 'VENCIDO' OR (status = 'PENDENTE' AND vencimento < CURRENT_DATE))`;
        } else if (status === 'PENDENTE') {
          query = sql`${query} AND status = 'PENDENTE' AND vencimento >= CURRENT_DATE`;
        } else {
          query = sql`${query} AND status = ${status}`;
        }
      }
      if (conta_contabil_id) {
        const ccid = parseInt(String(conta_contabil_id));
        if (Number.isFinite(ccid)) query = sql`${query} AND conta_contabil_id = ${ccid}`;
      }
      if (centro_custo_id) {
        const ccostId = parseInt(String(centro_custo_id));
        if (Number.isFinite(ccostId)) query = sql`${query} AND centro_custo_id = ${ccostId}`;
      }

      if (search) {
        const terms = String(search).trim().split(/\s+/).filter(t => t.length > 0);
        const parseSearchMoney = (input) => {
          const raw = String(input || '').trim();
          if (!raw) return null;
          const cleaned = raw.replace(/[^\d,.\-]/g, '');
          if (!cleaned) return null;
          let n;
          if (cleaned.includes(',') && cleaned.includes('.')) {
            const lastComma = cleaned.lastIndexOf(',');
            const lastDot = cleaned.lastIndexOf('.');
            if (lastComma > lastDot) n = Number(cleaned.replace(/\./g, '').replace(',', '.'));
            else n = Number(cleaned.replace(/,/g, ''));
          } else if (cleaned.includes(',')) {
            n = Number(cleaned.replace(/\./g, '').replace(',', '.'));
          } else {
            n = Number(cleaned);
          }
          return Number.isFinite(n) ? n : null;
        };

        const money = parseSearchMoney(search);
        
        terms.forEach(term => {
          const sRaw = `%${term}%`;
          const sNum = `%${term.replace(/[^\d]/g, '')}%`;
          
          query = sql`${query} AND (
            immutable_unaccent(fornecedor) ILIKE immutable_unaccent(${sRaw})
            OR immutable_unaccent(coalesce(descricao, '')) ILIKE immutable_unaccent(${sRaw})
            OR immutable_unaccent(coalesce(empresa, '')) ILIKE immutable_unaccent(${sRaw})
            OR CAST(valor AS TEXT) ILIKE ${sRaw}
            ${sNum.length > 2 ? sql`OR REPLACE(CAST(valor AS TEXT), '.', '') ILIKE ${sNum}` : sql``}
            ${money !== null ? sql`OR abs(valor - ${money}) < 0.01 OR abs((valor + coalesce(juros, 0)) - ${money}) < 0.01` : sql``}
          )`;
        });
      }

      // Filtros de data (agora funcionam JUNTO com a busca)
      const isPaymentDate = dateField === 'pagamento';
      if (isPaymentDate) {
        if (startDate) {
          query = sql`${query} AND pagamento >= ${startDate}`;
        }
        if (endDate) {
          query = sql`${query} AND pagamento <= ${endDate}`;
        }
        if (!startDate && !endDate) {
          if (year && year !== 'TODOS') {
            const start = `${year}-01-01`;
            const end = `${year}-12-31`;
            query = sql`${query} AND pagamento >= ${start} AND pagamento <= ${end}`;
          }
          if (month && month !== 'TODOS') {
            const m = month.padStart(2, '0');
            if (year && year !== 'TODOS') {
              // Intervalo de datas usa índice; TO_CHAR(pagamento,'MM') obriga a varrer tudo.
              const monthStart = `${year}-${m}-01`;
              const nextM = Number(m) === 12 ? 1 : Number(m) + 1;
              const nextY = Number(m) === 12 ? Number(year) + 1 : Number(year);
              const monthEnd = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
              query = sql`${query} AND pagamento >= ${monthStart} AND pagamento < ${monthEnd}`;
            } else {
              query = sql`${query} AND TO_CHAR(pagamento, 'MM') = ${m}`;
            }
          }
        }
        query = sql`${query} AND pagamento IS NOT NULL`;
      } else {
        if (startDate) {
          query = sql`${query} AND vencimento >= ${startDate}`;
        }
        if (endDate) {
          query = sql`${query} AND vencimento <= ${endDate}`;
        }
        if (!startDate && !endDate) {
          if (year && year !== 'TODOS') {
            const start = `${year}-01-01`;
            const end = `${year}-12-31`;
            query = sql`${query} AND vencimento >= ${start} AND vencimento <= ${end}`;
          }
          if (month && month !== 'TODOS') {
            const m = month.padStart(2, '0');
            if (year && year !== 'TODOS') {
              const monthStart = `${year}-${m}-01`;
              const nextM = Number(m) === 12 ? 1 : Number(m) + 1;
              const nextY = Number(m) === 12 ? Number(year) + 1 : Number(year);
              const monthEnd = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
              query = sql`${query} AND vencimento >= ${monthStart} AND vencimento < ${monthEnd}`;
            } else {
              query = sql`${query} AND TO_CHAR(vencimento, 'MM') = ${m}`;
            }
          }
        }
      }

      const orderSql = isPaymentDate
        ? sql`ORDER BY pagamento DESC NULLS LAST, vencimento DESC`
        : sql`ORDER BY vencimento DESC`;

      const rows = await sql`${query} ${orderSql} LIMIT ${parsedLimit} OFFSET ${parsedOffset}`;

      const formatted = rows.map(tx => ({
        ...tx,
        vencimento: tx.vencimento ? new Date(tx.vencimento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '',
        pagamento: tx.pagamento ? new Date(tx.pagamento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
        valor: Number(tx.valor),
        juros: Number(tx.juros || 0),
      }));
      return res.json(formatted);
    } catch (e) {
      return handleError(res, e, 'transactions.js handleTransactions');
    }
  }

  if (req.method === 'POST') {
    try {
      const uid = req.authUid;
      if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });

      const rawBody = req.body || {};
      const payload = { ...(rawBody || {}), uid };
      if (payload.vencimento) {
        const vPg = parseDateToPg(payload.vencimento);
        if (!vPg) return res.status(400).json({ error: 'Data de vencimento inválida' });
        payload.vencimento = vPg;
      }
      if (payload.pagamento === '') payload.pagamento = null;
      if (payload.pagamento) {
        const pPg = parseDateToPg(payload.pagamento);
        if (!pPg) return res.status(400).json({ error: 'Data de pagamento inválida' });
        payload.pagamento = pPg;
      }

      // Validação Zod
      const result = TransactionSchema.safeParse(payload);
      if (!result.success) {
        const errors = result.error.flatten().fieldErrors;
        const firstError = Object.entries(errors).map(([k, v]) => `${k}: ${v}`).join(', ');
        return res.status(400).json({ error: `Dados inválidos: ${firstError}`, details: errors });
      }

      const { fornecedor, descricao, empresa, vencimento, pagamento, valor, status, banco, tipo, numero_boleto, conta_contabil_id, centro_custo_id } = result.data;

      const vDate = vencimento;
      const pDate = pagamento ? parseDateToPg(pagamento) : null;
      const normalizedNumber = normalizeBoletoNumber(numero_boleto);
      const valorNumber = Number(Number(valor).toFixed(2));
      const bancoValue = (banco && String(banco).trim() !== '') ? String(banco).trim() : null;

      if (!vDate) return res.status(400).json({ error: 'Data de vencimento inválida. Use o formato YYYY-MM-DD.' });

      // Dedup por número de boleto ou chave composta (ignora soft-deleted)
      const duplicateRows = normalizedNumber
        ? await sql`
            SELECT id FROM transactions WHERE uid = ${uid}
            AND deleted_at IS NULL
            AND regexp_replace(upper(coalesce(numero_boleto, '')), '[^A-Z0-9]', '', 'g') = ${normalizedNumber}
            AND upper(coalesce(fornecedor, '')) = upper(${fornecedor})
            LIMIT 1`
        : await sql`
            SELECT id FROM transactions
            WHERE uid = ${uid}
              AND deleted_at IS NULL
              AND upper(coalesce(fornecedor, '')) = upper(${fornecedor})
              AND vencimento = ${vDate}
              AND abs(valor - ${valorNumber}) < 0.0001
              AND upper(coalesce(descricao, '')) = upper(${descricao || ''})
              AND upper(coalesce(empresa, '')) = upper(${empresa || ''})
            LIMIT 1`;

      if (duplicateRows.length) {
        const errorMsg = normalizedNumber 
          ? 'Boleto já lançado para este usuário' 
          : 'Lançamento duplicado detectado (já existe um registro com mesmo fornecedor, valor, vencimento e descrição). Se for intencional, altere a descrição.';
        return res.status(409).json({ error: errorMsg, duplicate: true });
      }

      let resolvedContaContabilId = conta_contabil_id;
      if (!resolvedContaContabilId) {
        resolvedContaContabilId = await getContaContabilId(fornecedor, descricao, tipo);
      }

      const paidAtValue = status === 'PAGO' ? sql`NOW()` : null;
      const rows = await sql`
        INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, pagamento, valor, status, banco, tipo, numero_boleto, conta_contabil_id, centro_custo_id, created_by, paid_at)
        VALUES (${uid}, ${fornecedor}, ${descricao || '-'}, ${empresa || 'Geral'},
                ${vDate}, ${pDate}, ROUND(${valorNumber}::numeric, 2), ${status || 'PENDENTE'}, ${bancoValue}, ${tipo}, ${numero_boleto || null}, ${resolvedContaContabilId ?? null}, ${centro_custo_id ?? null}, ${uid}, ${paidAtValue})
        RETURNING *`;
      await auditLog(uid, 'CREATE', rows[0].id, null, rows[0]);
      const tx = rows[0];
      const formatted = {
        ...tx,
        vencimento: tx.vencimento ? new Date(tx.vencimento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '',
        pagamento: tx.pagamento ? new Date(tx.pagamento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
        valor: Number(tx.valor),
        juros: Number(tx.juros || 0),
      };
      return res.status(201).json(formatted);
    } catch (e) {
      return handleError(res, e, 'transactions.js handleTransactions POST');
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

// GET/PUT/DELETE /api?route=transactions&id=...
export async function handleTransactionById(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });

  const isAdmin = req.authRole === 'admin';
  const { id } = req.query;
  if (!id) return res.status(400).json({ error: 'ID missing' });

  if (req.method === 'GET') {
    try {
      const rows = isAdmin
        ? await sql`SELECT * FROM transactions WHERE id = ${id} AND (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL`
        : await sql`SELECT * FROM transactions WHERE id = ${id} AND uid = ${uid} AND deleted_at IS NULL`;
      if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
      const tx = rows[0];
      return res.json({
        ...tx,
        vencimento: tx.vencimento ? new Date(tx.vencimento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '',
        pagamento: tx.pagamento ? new Date(tx.pagamento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
        valor: Number(tx.valor),
        juros: Number(tx.juros || 0),
      });
    } catch (e) {
      return handleError(res, e, 'transactions.js handleTransactionById GET');
    }
  }

  if (req.method === 'PUT') {
    try {
      // Verificar propriedade
      const existing = isAdmin
        ? await sql`SELECT id, fornecedor, valor, status FROM transactions WHERE id = ${id} AND (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL`
        : await sql`SELECT id, fornecedor, valor, status FROM transactions WHERE id = ${id} AND uid = ${uid} AND deleted_at IS NULL`;
      if (existing.length === 0) return res.status(404).json({ error: 'Not found' });

      const body = req.body || {};

      // Validação parcial com Zod (pick)
      if (body.vencimento !== undefined) {
        const vPg = parseDateToPg(body.vencimento);
        // Antes, data inválida virava NULL e o banco devolvia 500 (NOT NULL).
        if (!vPg) return res.status(400).json({ error: 'Data de vencimento inválida' });
        const vResult = TransactionSchema.pick({ vencimento: true }).safeParse({ vencimento: vPg });
        if (!vResult.success) return res.status(400).json({ error: 'Data de vencimento inválida' });
      }
      if (body.valor !== undefined && body.valor !== null) {
        const valorNum = Number(body.valor);
        if (!Number.isFinite(valorNum)) return res.status(400).json({ error: 'Valor inválido' });
        const valResult = TransactionSchema.pick({ valor: true }).safeParse({ valor: valorNum });
        if (!valResult.success) return res.status(400).json({ error: 'Valor inválido' });
      }

      const fields = [];
      if (body.fornecedor !== undefined) fields.push(sql`fornecedor = ${body.fornecedor}`);
      if (body.descricao !== undefined) fields.push(sql`descricao = ${body.descricao}`);
      if (body.empresa !== undefined) fields.push(sql`empresa = ${body.empresa}`);
      if (body.vencimento !== undefined) fields.push(sql`vencimento = ${parseDateToPg(body.vencimento)}`);
      if (body.pagamento !== undefined) fields.push(sql`pagamento = ${parseDateToPg(body.pagamento)}`);
      if (body.valor !== undefined) fields.push(sql`valor = ROUND(${body.valor === null ? null : Number(Number(body.valor).toFixed(2))}::numeric, 2)`);
      if (body.status !== undefined) {
        fields.push(sql`status = ${body.status}`);
        if (body.status === 'PAGO') {
          if (existing[0].status !== 'PAGO') {
            fields.push(sql`paid_at = NOW()`);
          }
        } else {
          fields.push(sql`paid_at = NULL`);
          fields.push(sql`lote_pagamento_id = NULL`);
          fields.push(sql`lote_pagamento_descricao = NULL`);
        }
      }
      if (body.banco !== undefined) {
        const bancoValue = (body.banco && String(body.banco).trim() !== '') ? String(body.banco).trim() : null;
        fields.push(sql`banco = ${bancoValue}`);
      }
      if (body.juros !== undefined) {
        // "abc" virava NaN e o Postgres aceita NaN em numeric, contaminando somas.
        const jurosNum = body.juros === null ? 0 : Number(body.juros);
        if (!Number.isFinite(jurosNum)) return res.status(400).json({ error: 'Juros inválido' });
        fields.push(sql`juros = ${jurosNum}`);
      }
      if (body.tipo !== undefined) fields.push(sql`tipo = ${body.tipo}`);
      if (body.numero_boleto !== undefined) fields.push(sql`numero_boleto = ${body.numero_boleto}`);
      if (body.conta_contabil_id !== undefined) fields.push(sql`conta_contabil_id = ${body.conta_contabil_id}`);
      if (body.centro_custo_id !== undefined) fields.push(sql`centro_custo_id = ${body.centro_custo_id === '' ? null : body.centro_custo_id}`);
      if (body.conciliado_ofx !== undefined) fields.push(sql`conciliado_ofx = ${Boolean(body.conciliado_ofx)}`);
      if (body.ofx_fitid !== undefined) fields.push(sql`ofx_fitid = ${body.ofx_fitid || null}`);

      if (fields.length === 0) {
        return res.json(existing[0]);
      }

      const setClause = fields.reduce((acc, curr, i) => {
        if (i === 0) return curr;
        return sql`${acc}, ${curr}`;
      }, sql``);

      const rows = await sql`
        UPDATE transactions
        SET ${setClause}, updated_at = NOW(), updated_by = ${uid}
        WHERE id = ${id} AND ${isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`} AND deleted_at IS NULL
        RETURNING *`;
        
      if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
      await auditLog(uid, 'UPDATE', id, existing[0], rows[0]);
      return res.json({
        ...rows[0],
        vencimento: rows[0].vencimento ? new Date(rows[0].vencimento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '',
        pagamento: rows[0].pagamento ? new Date(rows[0].pagamento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
        valor: Number(rows[0].valor),
        juros: Number(rows[0].juros || 0),
      });
    } catch (e) {
      return handleError(res, e, 'transactions.js handleTransactionById PUT');
    }
  }

  if (req.method === 'DELETE') {
    try {
      const existing = isAdmin
        ? await sql`SELECT * FROM transactions WHERE id = ${id} AND (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL`
        : await sql`SELECT * FROM transactions WHERE id = ${id} AND uid = ${uid} AND deleted_at IS NULL`;
      if (existing.length === 0) return res.status(404).json({ error: 'Not found' });
      // Soft Delete — nunca apaga o registro do banco
      await sql`
        UPDATE transactions
        SET deleted_at = NOW(), deleted_by = ${uid}, updated_at = NOW()
        WHERE id = ${id} AND ${isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`}
      `;
      await auditLog(uid, 'DELETE', id, existing[0], null);
      return res.status(200).json({ success: true });
    } catch (e) {
      return handleError(res, e, 'transactions.js handleTransactionById DELETE');
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

// POST /api?route=transactions-batch
export async function handleTransactionsBatch(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });

  const transactions = req.body;
  if (!Array.isArray(transactions) || transactions.length === 0) return res.status(400).json({ error: 'Invalid batch data' });

  try {
    // Formatar datas antes da validação do schema Zod
    const formattedTransactions = transactions.map(tx => {
      const vDate = parseDateToPg(tx.vencimento) || tx.vencimento;
      const pDate = tx.pagamento ? (parseDateToPg(tx.pagamento) || tx.pagamento) : null;
      return {
        ...(tx || {}),
        uid,
        vencimento: vDate,
        pagamento: pDate
      };
    });

    const batchResult = TransactionBatchSchema.safeParse(formattedTransactions);
    if (!batchResult.success) {
      return res.status(400).json({ error: 'Dados do batch inválidos', details: batchResult.error.flatten() });
    }

    let created = 0;
    let blocked = 0;
    let errors = [];
    const seenKeys = new Set();

    // Phase 1: Pre-validate and deduplicate locally (no DB calls)
    const prepared = [];
    for (let i = 0; i < batchResult.data.length; i++) {
      const tx = batchResult.data[i];
      const { fornecedor, descricao, empresa, vencimento, pagamento, valor, status, banco, tipo, numero_boleto, conta_contabil_id } = tx;

      const vDate = vencimento || new Date().toISOString().split('T')[0];
      const pDate = pagamento || null;
      const normalizedNumber = numero_boleto ? normalizeBoletoNumber(numero_boleto) : '';

      const descKey = String(descricao || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const empKey = String(empresa || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const localKey = normalizedNumber
        ? `BOLETO:${uid}:${normalizedNumber}`
        : `BASE:${uid}:${String(fornecedor || '').toUpperCase()}|${vDate}|${moneyForInsert(valor || 0) ?? 0}|${descKey}|${empKey}`;

      if (seenKeys.has(localKey)) {
        blocked++;
        continue;
      }
      seenKeys.add(localKey);

      let resolvedCcId = conta_contabil_id;
      if (!resolvedCcId) {
        resolvedCcId = await getContaContabilId(fornecedor, descricao, tipo);
      }

      prepared.push({ i, tx, vDate, pDate, normalizedNumber, localKey, resolvedCcId });
    }

    // Phase 2: Bulk dedup check against DB
    const boletoNumbers = prepared.filter(p => p.normalizedNumber).map(p => p.normalizedNumber);
    const existingBoletos = new Set();
    if (boletoNumbers.length > 0) {
      const rows = await sql`
        SELECT upper(coalesce(fornecedor, '')) AS forn, regexp_replace(upper(coalesce(numero_boleto, '')), '[^A-Z0-9]', '', 'g') AS num 
        FROM transactions 
        WHERE uid = ${uid} 
          AND deleted_at IS NULL 
          AND regexp_replace(upper(coalesce(numero_boleto, '')), '[^A-Z0-9]', '', 'g') = ANY(${boletoNumbers}::text[])
      `;
      for (const r of rows) existingBoletos.add(`${r.forn}|${r.num}`);
    }

    // Also check composite-key duplicates for non-boleto rows against DB
    const existingCompositeKeys = new Set();
    const nonBoletoRows = prepared.filter(p => !p.normalizedNumber);
    if (nonBoletoRows.length > 0) {
      // Build a composite key check using multiple OR conditions
      const compositeConditions = nonBoletoRows.map(p => {
        const { tx, vDate } = p;
        return sql`(upper(coalesce(fornecedor, '')) = upper(${tx.fornecedor}) AND vencimento = ${vDate} AND abs(valor - ${Number(tx.valor)}) < 0.0001 AND upper(coalesce(descricao, '')) = upper(${tx.descricao || ''}) AND upper(coalesce(empresa, '')) = upper(${tx.empresa || ''}))`;
      });
      const whereClause = sql.join(compositeConditions, sql` OR `);
      const existingRows = await sql`SELECT upper(coalesce(fornecedor, '')) AS forn, vencimento AS venc, valor AS val, upper(coalesce(descricao, '')) AS "desc", upper(coalesce(empresa, '')) AS emp FROM transactions WHERE uid = ${uid} AND deleted_at IS NULL AND (${whereClause})`;
      for (const r of existingRows) {
        // NUMERIC chega como string ("100.00"); a chave local é Number → "100".
        // Sem Number() nos dois lados, o dedup nunca casava e reimportações
        // criavam duplicatas.
        existingCompositeKeys.add(`${r.forn}|${r.venc}|${Number(r.val)}|${r.desc}|${r.emp}`);
      }
    }

    // Phase 3: Insert valid rows in bulk using a single multi-row INSERT
    const toInsert = [];
    for (const p of prepared) {
      if (p.normalizedNumber) {
        const key = `${String(p.tx.fornecedor || '').toUpperCase()}|${p.normalizedNumber}`;
        if (existingBoletos.has(key)) {
          blocked++;
          continue;
        }
      }
      if (!p.normalizedNumber) {
        const { tx, vDate } = p;
        const compositeKey = `${String(tx.fornecedor || '').toUpperCase()}|${vDate}|${Number(tx.valor)}|${String(tx.descricao || '').toUpperCase()}|${String(tx.empresa || '').toUpperCase()}`;
        if (existingCompositeKeys.has(compositeKey)) {
          blocked++;
          continue;
        }
      }
      toInsert.push(p);
    }

    // Valores não finitos ficam de fora (evita gravar 'NaN'::numeric);
    // o arredondamento é do Postgres, em NUMERIC(15,2) decimal exato.
    for (let k = toInsert.length - 1; k >= 0; k--) {
      if (moneyForInsert(toInsert[k].tx.valor) === null) {
        blocked++;
        toInsert.splice(k, 1);
      }
    }

    if (toInsert.length > 0) {
      try {
        const baseTime = Date.now();
        // Build a single bulk INSERT with multiple value rows and explicit sequential created_at and paid_at
        const values = toInsert.map((p, index) => {
          const { tx, vDate, pDate, resolvedCcId } = p;
          const bancoVal = tx.banco && String(tx.banco).trim() !== '' ? String(tx.banco).trim() : null;
          const roundedVal = moneyForInsert(tx.valor);
          // Offset by index milliseconds to guarantee absolute ordering on batch insert
          const createdAt = new Date(baseTime + index).toISOString();
          const paidAt = tx.status === 'PAGO' ? createdAt : null;
          const loteId = tx.status === 'PAGO' && tx.lote_pagamento_id ? tx.lote_pagamento_id : null;
          const loteDesc = loteId && tx.lote_pagamento_descricao ? String(tx.lote_pagamento_descricao).trim().slice(0, 255) : null;
          return sql`(${uid}, ${tx.fornecedor}, ${tx.descricao || '-'}, ${tx.empresa || 'Geral'}, ${vDate}, ${pDate}, ${roundedVal}, ${tx.status || 'PENDENTE'}, ${bancoVal}, ${tx.tipo}, ${tx.numero_boleto || null}, ${resolvedCcId ?? null}, ${tx.centro_custo_id ?? null}, ${loteId}, ${loteDesc}, ${uid}, ${createdAt}, ${paidAt})`;
        });

        const inserted = await sql`INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, pagamento, valor, status, banco, tipo, numero_boleto, conta_contabil_id, centro_custo_id, lote_pagamento_id, lote_pagamento_descricao, created_by, created_at, paid_at)
          VALUES ${sql.join(values, sql`, `)}
          ON CONFLICT DO NOTHING
          RETURNING id, numero_boleto`;

        created = inserted.length;
        // Com ON CONFLICT o RETURNING traz só o que entrou: casa o audit pelo
        // número do boleto (chave única), não pela posição no array.
        const byBoleto = new Map(toInsert.map((p) => [p.tx.numero_boleto || null, p]));
        Promise.all(inserted.map((row) => {
          const p = byBoleto.get(row.numero_boleto);
          if (!p) return null;
          return auditLog(uid, 'CREATE', row.id, null, { fornecedor: p.tx.fornecedor, valor: p.tx.valor, empresa: p.tx.empresa, vencimento: p.vDate, tipo: p.tx.tipo });
        })).catch(() => {});
      } catch (bulkError) {
        // Fallback: if multi-row INSERT fails, try individual inserts
        const baseTime = Date.now();
        for (const p of toInsert) {
          try {
            const { tx, vDate, pDate, resolvedCcId } = p;
            const bancoVal = tx.banco && String(tx.banco).trim() !== '' ? String(tx.banco).trim() : null;
            const roundedVal = moneyForInsert(tx.valor);
            const createdAt = new Date(baseTime + p.i).toISOString();
            const paidAt = tx.status === 'PAGO' ? createdAt : null;
            const loteId = tx.status === 'PAGO' && tx.lote_pagamento_id ? tx.lote_pagamento_id : null;
            const loteDesc = loteId && tx.lote_pagamento_descricao ? String(tx.lote_pagamento_descricao).trim().slice(0, 255) : null;
            const inserted = await sql`INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, pagamento, valor, status, banco, tipo, numero_boleto, conta_contabil_id, centro_custo_id, lote_pagamento_id, lote_pagamento_descricao, created_by, created_at, paid_at)
              VALUES (${uid}, ${tx.fornecedor}, ${tx.descricao || '-'}, ${tx.empresa || 'Geral'}, ${vDate}, ${pDate}, ${roundedVal}, ${tx.status || 'PENDENTE'}, ${bancoVal}, ${tx.tipo}, ${tx.numero_boleto || null}, ${resolvedCcId ?? null}, ${tx.centro_custo_id ?? null}, ${loteId}, ${loteDesc}, ${uid}, ${createdAt}, ${paidAt})
              ON CONFLICT DO NOTHING
              RETURNING id`;
            if (inserted.length === 0) continue; // boleto já importado
            await auditLog(uid, 'CREATE', inserted[0]?.id, null, { fornecedor: tx.fornecedor, valor: tx.valor, empresa: tx.empresa, vencimento: vDate, tipo: tx.tipo });
            created++;
          } catch (rowError) {
            console.error(`[transactions.js handleTransactionsBatch fallback] Error inserting item ${p.i}:`, rowError);
            errors.push({ index: p.i, error: 'Erro ao processar item' });
          }
        }
      }
    }
    return res.status(errors.length ? 207 : 201).json({ message: 'Batch processed', count: created, blocked, errors });
  } catch (e) {
    return handleError(res, e, 'transactions.js handleTransactionsBatch');
  }
}

// PUT /api?route=transactions-batch-update
export async function handleTransactionsBatchUpdate(req, res) {
  if (req.method !== 'PUT') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });
  const isAdmin = req.authRole === 'admin';

  const { ids: rawIds, items, jurosMap, banco, dataPagamento, unificar, agruparExtrato, descricaoUnificada, empresa: empresaParam } = req.body;
  const ids = (Array.isArray(items)
    ? items.map(it => (it && typeof it === 'object' ? String(it.id) : String(it)))
    : (Array.isArray(rawIds) ? rawIds.map(String) : [])
  ).filter(Boolean);

  if (ids.length === 0) return res.status(400).json({ error: 'IDs missing' });

  // Um id malformado derrubava o ::uuid[] com erro 500 em vez de 400.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (ids.some((id) => !UUID_RE.test(id))) {
    return res.status(400).json({ error: 'IDs inválidos' });
  }

  const finalJurosMap = jurosMap || (Array.isArray(items)
    ? Object.fromEntries(
        items
          .filter(it => it && typeof it === 'object' && it.juros !== undefined && it.juros !== null && it.juros !== '')
          .map(it => [String(it.id), Number(it.juros) || 0])
      )
    : null);

  try {
    // Validação de ownership: só permite atualizar IDs que pertencem ao usuário
    const ownedRows = isAdmin
      ? await sql`
          SELECT id FROM transactions 
          WHERE (uid = ${uid} OR uid IS NULL) 
            AND deleted_at IS NULL 
            AND id = ANY(${ids}::uuid[])
        `
      : await sql`
          SELECT id FROM transactions 
          WHERE uid = ${uid}
            AND deleted_at IS NULL 
            AND id = ANY(${ids}::uuid[])
        `;
    const ownedIds = new Set(ownedRows.map(r => r.id));

    // Verifica se todos os IDs solicitados pertencem ao usuário
    const unownedIds = ids.filter(id => !ownedIds.has(id));
    if (unownedIds.length > 0) {
      return res.status(403).json({ 
        error: 'Acesso negado: alguns lançamentos não pertencem ao usuário.',
        unowned_count: unownedIds.length
      });
    }

    const pDate = parseDateToPg(dataPagamento);
    const bancoValue = (banco && String(banco).trim() !== '') ? String(banco).trim() : null;
    const ownership = isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`;

    // ── FLUXO UNIFICADO: Agrupar todas as parcelas em 1 único pagamento (PIX único) ──
    if (unificar) { try {
      const fullRows = isAdmin
        ? await sql`
            SELECT * FROM transactions 
            WHERE (uid = ${uid} OR uid IS NULL) 
              AND deleted_at IS NULL 
              AND id = ANY(${ids}::uuid[])
            ORDER BY vencimento ASC
          `
        : await sql`
            SELECT * FROM transactions 
            WHERE uid = ${uid}
              AND deleted_at IS NULL 
              AND id = ANY(${ids}::uuid[])
            ORDER BY vencimento ASC
          `;

      if (fullRows.length === 0) {
        return res.status(404).json({ error: 'Nenhum lançamento encontrado para unificar' });
      }

      let totalPrincipal = 0;
      let totalJuros = 0;
      const compositionLines = [];

      fullRows.forEach((r, idx) => {
        const idStr = String(r.id);
        const jurosItem = finalJurosMap && finalJurosMap[idStr] !== undefined
          ? Number(finalJurosMap[idStr]) || 0
          : Number(r.juros || 0);
        const val = Number(r.valor) || 0;
        totalPrincipal += val;
        totalJuros += jurosItem;

        const vStr = r.vencimento ? new Date(r.vencimento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '-';
        const docStr = r.numero_boleto ? `Doc/Boleto: ${r.numero_boleto}` : (r.descricao ? `Desc: ${r.descricao}` : '');
        compositionLines.push(`${idx + 1}. ${r.fornecedor || 'Fornecedor'} (${r.empresa || '-'}) - R$ ${val.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}${jurosItem > 0 ? ` (+ R$ ${jurosItem.toLocaleString('pt-BR', { minimumFractionDigits: 2 })} juros)` : ''} - Venc: ${vStr}${docStr ? ` - ${docStr}` : ''}`);
      });

      const totalConsolidado = Math.round((totalPrincipal + totalJuros) * 100) / 100;

      // Fornecedor comum ou principal
      const uniqueFornecedores = [...new Set(fullRows.map(r => r.fornecedor).filter(Boolean))];
      const fornecedorFinal = uniqueFornecedores.length === 1 ? uniqueFornecedores[0] : (uniqueFornecedores[0] || 'Pagamento Unificado');

      // Tipo: RECEITA ou DESPESA
      const tipoFinal = fullRows[0].tipo || 'DESPESA';

      // Empresa: se parâmetro informado, usa. Senão, se todos iguais usa. Senão, tenta inferir do banco ou usa do primeiro
      const uniqueEmpresas = [...new Set(fullRows.map(r => r.empresa).filter(Boolean))];
      let empresaFinal = empresaParam || (uniqueEmpresas.length === 1 ? uniqueEmpresas[0] : null);
      if (!empresaFinal && bancoValue) {
        const upperBanco = bancoValue.toUpperCase();
        const found = uniqueEmpresas.find(e => upperBanco.includes(e.toUpperCase()));
        if (found) empresaFinal = found;
      }
      if (!empresaFinal) empresaFinal = fullRows[0].empresa || 'Geral';

      // Conta Contábil: se todas iguais, usa ela. Senão pega a do primeiro que tiver
      const uniqueContas = [...new Set(fullRows.map(r => r.conta_contabil_id).filter(Boolean))];
      const contaContabilFinal = uniqueContas.length > 0 ? uniqueContas[0] : null;

      // Descrição
      const defaultDesc = `Pagamento unificado (${fullRows.length} parcelas) - ${fornecedorFinal}`;
      const descricaoFinal = (descricaoUnificada && String(descricaoUnificada).trim() !== '')
        ? String(descricaoUnificada).trim()
        : defaultDesc;

      // Observação detalhada com composição
      const observacaoFinal = `Pagamento unificado via PIX/Transferência realizado em ${dataPagamento || 'hoje'}.
Banco: ${bancoValue || 'Não informado'} | Total Quitado: R$ ${totalConsolidado.toLocaleString('pt-BR', { minimumFractionDigits: 2 })} (Principal: R$ ${totalPrincipal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}${totalJuros > 0 ? `, Juros: R$ ${totalJuros.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` : ''})

Composição das ${fullRows.length} parcelas quitadas:
${compositionLines.join('\n')}`;

      // Convert Date objects from DB to ISO string before parseDateToPg (which expects string input)
      const toDateStr = (v) => {
        if (!v) return null;
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        return parseDateToPg(String(v));
      };
      const vFinal = pDate || toDateStr(fullRows[fullRows.length - 1].vencimento) || toDateStr(fullRows[0].vencimento);

      // Execute unified payment atomically so partial failures roll back completely
      const { insertedTx, newTxId } = await transaction(async () => {
        const inserted = await sql`
          INSERT INTO transactions (
            uid, fornecedor, descricao, empresa, vencimento, pagamento, valor, status, banco, tipo, conta_contabil_id, observacao, created_by, paid_at
          )
          VALUES (
            ${uid},
            ${fornecedorFinal},
            ${descricaoFinal},
            ${empresaFinal},
            ${vFinal},
            ${pDate},
            ROUND(${totalConsolidado}::numeric, 2),
            'PAGO',
            ${bancoValue},
            ${tipoFinal},
            ${contaContabilFinal},
            ${observacaoFinal},
            ${uid},
            NOW()
          )
          RETURNING *
        `;

        const createdId = inserted[0].id;
        const unifNote = ` [Unificado no pagamento ID ${createdId}]`;

        await sql`
          UPDATE transactions
          SET deleted_at = NOW(),
              deleted_by = ${uid},
              updated_at = NOW(),
              observacao = CONCAT(COALESCE(observacao, ''), ${unifNote}::text)
          WHERE ${ownership} AND id = ANY(${ids}::uuid[])
        `;

        return { insertedTx: inserted[0], newTxId: createdId };
      });

      await auditLog(uid, 'UNIFY_BATCH', newTxId, { unified_ids: ids }, insertedTx);

      const formattedTx = {
        ...insertedTx,
        vencimento: insertedTx.vencimento ? new Date(insertedTx.vencimento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '',
        pagamento: insertedTx.pagamento ? new Date(insertedTx.pagamento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
        valor: Number(insertedTx.valor),
        juros: Number(insertedTx.juros || 0),
      };

      return res.json({
        message: 'Lançamentos unificados em 1 pagamento com sucesso',
        unificado: true,
        unifiedTransaction: formattedTx,
        unifiedIds: ids
      });
    } catch (unifyErr) {
      console.error('[UNIFY_BATCH] Falha interna:', unifyErr.message, unifyErr.detail || '', unifyErr.stack);
      return handleError(res, unifyErr, 'transactions.js UNIFY_BATCH');
    } }

    // Execute batch status + juros updates atomically
    const shouldGroupExtract = Boolean(agruparExtrato) && ids.length > 1;
    const loteId = shouldGroupExtract ? crypto.randomUUID() : null;
    const loteDesc = shouldGroupExtract
      ? ((descricaoUnificada && String(descricaoUnificada).trim())
          ? String(descricaoUnificada).trim().slice(0, 255)
          : `Lote de pagamento (${ids.length} itens)`)
      : null;

    await transaction(async () => {
      if (shouldGroupExtract) {
        await sql`UPDATE transactions
          SET status = 'PAGO', banco = ${bancoValue}, pagamento = ${pDate},
              paid_at = COALESCE(paid_at, NOW()), updated_at = NOW(),
              lote_pagamento_id = ${loteId}::uuid,
              lote_pagamento_descricao = ${loteDesc}
          WHERE ${ownership} AND id = ANY(${ids}::uuid[])`;
      } else {
        await sql`UPDATE transactions
          SET status = 'PAGO', banco = ${bancoValue}, pagamento = ${pDate},
              paid_at = COALESCE(paid_at, NOW()), updated_at = NOW()
          WHERE ${ownership} AND id = ANY(${ids}::uuid[])`;
      }

      const idsWithJuros = ids.filter((id) => {
        const v = finalJurosMap ? finalJurosMap[id] : undefined;
        return v !== undefined && v !== null && v !== '';
      });

      if (idsWithJuros.length > 0) {
        const jurosList = idsWithJuros.map((id) => Number(finalJurosMap[id]) || 0);
        await sql`
          UPDATE transactions t
          SET juros = v.juros, updated_at = NOW()
          FROM (SELECT * FROM unnest(${idsWithJuros}::uuid[], ${jurosList}::numeric[]) AS x(id, juros)) v
          WHERE t.id = v.id
            AND ${isAdmin ? sql`(t.uid = ${uid} OR t.uid IS NULL)` : sql`t.uid = ${uid}`}
        `;
      }
    });
    return res.json({
      message: 'Updated successfully',
      ...(shouldGroupExtract
        ? { agrupadoExtrato: true, lote_pagamento_id: loteId, lote_pagamento_descricao: loteDesc }
        : {}),
    });
  } catch (e) {
    return handleError(res, e, 'transactions.js handleTransactionsBatchUpdate');
  }
}

// POST /api?route=transactions-unify-undo
export async function handleUndoUnifyBatch(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });
  const isAdmin = req.authRole === 'admin';

  const unifiedId = req.body?.id ? String(req.body.id).trim() : '';
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(unifiedId)) {
    return res.status(400).json({ error: 'ID do lançamento unificado inválido.' });
  }

  const ownership = isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`;
  const tagNote = ` [Unificado no pagamento ID ${unifiedId}]`;
  const tagPattern = `%[Unificado no pagamento ID ${unifiedId}]%`;

  try {
    const unifiedRows = await sql`
      SELECT * FROM transactions
      WHERE id = ${unifiedId}::uuid
        AND ${ownership}
        AND deleted_at IS NULL
    `;
    if (!unifiedRows || unifiedRows.length === 0) {
      return res.status(404).json({ error: 'Lançamento unificado não encontrado.' });
    }

    // Locate original items either by observacao tag or audit_logs fallback
    const taggedRows = await sql`
      SELECT id FROM transactions
      WHERE ${ownership}
        AND deleted_at IS NOT NULL
        AND observacao LIKE ${tagPattern}
    `;

    let originalIds = taggedRows.map((r) => r.id);

    if (originalIds.length === 0) {
      const logs = await sql`
        SELECT dados_antigos FROM audit_logs
        WHERE tabela = 'transactions'
          AND action = 'UNIFY_BATCH'
          AND record_id = ${unifiedId}
        ORDER BY created_at DESC
        LIMIT 1
      `;
      const rawOld = logs?.[0]?.dados_antigos;
      const parsedOld = typeof rawOld === 'string' ? JSON.parse(rawOld) : rawOld;
      if (Array.isArray(parsedOld?.unified_ids)) {
        originalIds = parsedOld.unified_ids.filter((itemId) => UUID_RE.test(String(itemId)));
      }
    }

    if (originalIds.length === 0) {
      return res.status(400).json({
        error: 'Não foram encontradas parcelas originais vinculadas a este lançamento.'
      });
    }

    const restored = await transaction(async () => {
      const restoredRows = await sql`
        UPDATE transactions
        SET deleted_at = NULL,
            deleted_by = NULL,
            updated_at = NOW(),
            observacao = NULLIF(TRIM(REPLACE(COALESCE(observacao, ''), ${tagNote}::text, '')), '')
        WHERE ${ownership}
          AND id = ANY(${originalIds}::uuid[])
        RETURNING *
      `;

      await sql`
        UPDATE transactions
        SET deleted_at = NOW(),
            deleted_by = ${uid},
            updated_at = NOW(),
            observacao = CONCAT(COALESCE(observacao, ''), ' [Unificação desfeita]')
        WHERE id = ${unifiedId}::uuid
          AND ${ownership}
      `;

      return restoredRows;
    });

    await auditLog(uid, 'UNDO_UNIFY_BATCH', unifiedId, unifiedRows[0], { restored_ids: originalIds });

    const formattedRestored = restored.map((row) => ({
      ...row,
      vencimento: row.vencimento ? new Date(row.vencimento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '',
      pagamento: row.pagamento ? new Date(row.pagamento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
      valor: Number(row.valor),
      juros: Number(row.juros || 0),
    }));

    return res.json({
      message: `${formattedRestored.length} lançamento(s) restaurado(s) com sucesso`,
      removedUnifiedId: unifiedId,
      restoredTransactions: formattedRestored,
    });
  } catch (e) {
    return handleError(res, e, 'transactions.js handleUndoUnifyBatch');
  }
}

// DELETE /api?route=transactions-dedupe-movimentos
export async function handleTransactionsDedupeMovimentos(req, res) {
  if (req.method !== 'DELETE') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });
  const isAdmin = req.authRole === 'admin';

  // Rotina destrutiva (remove lançamentos repetidos): só administrador.
  if (!isAdmin) return res.status(403).json({ error: 'Acesso negado' });

  try {
    // Soft delete dos duplicados (não apaga de verdade)
    const rows = await sql`
      WITH duplicates AS (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY uid, fornecedor, vencimento, valor, upper(coalesce(descricao, '')), upper(coalesce(empresa, ''))
          ORDER BY created_at DESC
        ) as row_num
        FROM transactions
        WHERE ${isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`} AND status = 'PAGO' AND deleted_at IS NULL
      )
      UPDATE transactions
      SET deleted_at = NOW(), deleted_by = ${uid}, updated_at = NOW()
      WHERE id IN (SELECT id FROM duplicates WHERE row_num > 1)
      RETURNING id`;
    await auditLog(uid, 'DEDUPE', null, null, { count: rows.length });
    return res.json({ message: 'Deduplicated', count: rows.length });
  } catch (e) {
    return handleError(res, e, 'transactions.js handleTransactionsDedupeMovimentos');
  }
}

// POST /api?route=fix-receitas-tipo
export async function handleFixReceitasTipo(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });
  if (req.authRole !== 'admin') return res.status(403).json({ error: 'Acesso negado' });

  try {
    const rows = await sql`
      UPDATE transactions
      SET tipo = 'RECEITA'
      WHERE uid = ${uid}
        AND tipo != 'RECEITA'
        AND (
          descricao ILIKE '%REPASSE%'
          OR descricao ILIKE '%RECEITA%'
          OR descricao ILIKE '%RECEBIMENTO%'
          OR fornecedor ILIKE '%EDUCBANK%'
          OR fornecedor ILIKE '%KROTON%'
        )
      RETURNING id
    `;
    return res.json({ ok: true, updated: rows.length });
  } catch (e) {
    return handleError(res, e, 'transactions.js handleFixReceitasTipo');
  }
}

// PUT /api?route=transactions-lote-update
// Atualiza data de pagamento, banco e/ou descrição de todos os lançamentos de um lote agrupado no extrato
export async function handleUpdateLotePagamento(req, res) {
  if (req.method !== 'PUT') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });
  const isAdmin = req.authRole === 'admin';

  const loteId = req.body?.lote_pagamento_id ? String(req.body.lote_pagamento_id).trim() : '';
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(loteId)) {
    return res.status(400).json({ error: 'ID do lote inválido.' });
  }

  const fields = [];
  if (req.body?.desagrupar === true) {
    fields.push(sql`lote_pagamento_id = NULL`);
    fields.push(sql`lote_pagamento_descricao = NULL`);
  }
  if (req.body?.pagamento !== undefined) {
    const pDate = parseDateToPg(req.body.pagamento);
    if (!pDate) return res.status(400).json({ error: 'Data de pagamento inválida.' });
    fields.push(sql`pagamento = ${pDate}`);
  }
  if (req.body?.banco !== undefined) {
    const bancoVal = req.body.banco && String(req.body.banco).trim() !== '' ? String(req.body.banco).trim() : null;
    if (!bancoVal) return res.status(400).json({ error: 'Informe o banco.' });
    fields.push(sql`banco = ${bancoVal}`);
  }
  if (req.body?.descricao !== undefined) {
    const descVal = String(req.body.descricao || '').trim().slice(0, 255);
    if (descVal) fields.push(sql`lote_pagamento_descricao = ${descVal}`);
  }

  if (fields.length === 0) {
    return res.status(400).json({ error: 'Nenhum campo para atualizar.' });
  }

  const ownership = isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`;
  const setClause = fields.reduce((acc, curr, i) => (i === 0 ? curr : sql`${acc}, ${curr}`), sql``);

  try {
    const rows = await sql`
      UPDATE transactions
      SET ${setClause}, updated_at = NOW(), updated_by = ${uid}
      WHERE ${ownership}
        AND lote_pagamento_id = ${loteId}::uuid
        AND deleted_at IS NULL
      RETURNING id, pagamento, banco, lote_pagamento_descricao
    `;
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Lote não encontrado.' });
    }
    await auditLog(uid, 'UPDATE_LOTE', loteId, null, {
      updated_count: rows.length,
      pagamento: req.body?.pagamento,
      banco: req.body?.banco,
      descricao: req.body?.descricao,
    });
    return res.json({
      ok: true,
      updated: rows.length,
      lote_pagamento_id: loteId,
      pagamento: rows[0].pagamento ? new Date(rows[0].pagamento).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : undefined,
      banco: rows[0].banco,
      lote_pagamento_descricao: rows[0].lote_pagamento_descricao,
    });
  } catch (e) {
    return handleError(res, e, 'transactions.js handleUpdateLotePagamento');
  }
}
