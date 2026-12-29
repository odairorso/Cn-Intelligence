// ─────────────────────────────────────────────────────────────────────────────
// Gestão Avançada (Ideias #3, #4 e #7 — compartilhado Web, Muse e Telegram):
// - Unidades Consumidoras (Energisa / Água / Internet) + alerta de variação
// - Mapa de Empréstimos & Juros Bancários (Pronampe, BB Giro, Cheque Especial)
// - Metas / Previsão x Realizado de Receitas por Unidade (CN Gestão Escolar)
// - Fechamentos Bancários (listagem para o painel Web)
// ─────────────────────────────────────────────────────────────────────────────
import { sql } from '../_db.js';
import { resolveEmpresa, resolveContaContabil } from '../_resolvers.js';

const getUid = (req) => req.authUid || process.env.APP_UID || 'odair';
const digitsOnly = (s) => String(s || '').replace(/\D/g, '');

// Função pura: calcula variação percentual contra média dos últimos meses
export function evaluateConsumptionVariance(valorAtual, historicoValores = [], limitePct = 25) {
  const atual = Number(valorAtual || 0);
  const validos = historicoValores.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (validos.length === 0 || atual <= 0) {
    return { media_anterior: null, variacao_pct: null, alerta_aumento: false };
  }
  const media = Math.round((validos.reduce((a, b) => a + b, 0) / validos.length) * 100) / 100;
  const variacao = Math.round(((atual - media) / media) * 1000) / 10;
  return {
    media_anterior: media,
    variacao_pct: variacao,
    alerta_aumento: variacao >= Number(limitePct || 25),
  };
}

// Função pura: extrai número da UC e número de Nota Fiscal de texto de conta de consumo
export function extractUtilityInvoiceInfo(rawText) {
  const txt = String(rawText || '');
  const ucMatch = txt.match(/(?:N[úu]mero\s+da\s+UC|Unidade\s+Consumidora|C[óo]digo\s+do\s+Cliente|UC)\s*[:#-]?\s*([0-9.\-/]{6,22})/i);
  const nfMatch = txt.match(/(?:NOTA\s+FISCAL\s*N[º°o]?|NF-?e?\s*N[º°o]?)\s*[:#-]?\s*([0-9.\-/]{4,20})/i);
  return {
    codigo_uc: ucMatch ? ucMatch[1].trim() : null,
    codigo_uc_digits: ucMatch ? digitsOnly(ucMatch[1]) : null,
    nota_fiscal: nfMatch ? nfMatch[1].trim() : null,
  };
}

// ─── 1. Unidades Consumidoras (#3) ──────────────────────────────────────────

export async function handleUnidadesConsumidoras(req, res) {
  const uid = getUid(req);
  try {
    if (req.method === 'GET') {
      const rows = await sql`
        SELECT u.*, c.codigo AS conta_codigo, c.nome AS conta_nome
        FROM unidades_consumidoras u
        LEFT JOIN contas_contabeis c ON c.id = u.conta_contabil_id
        WHERE u.uid = ${uid} AND u.ativo = true
        ORDER BY u.empresa ASC, u.fornecedor ASC
      `;
      return res.json({ ok: true, total: rows.length, unidades: rows });
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      // Modo consulta/verificação de fatura (recebe codigo_uc + valor_atual e retorna empresa, conta e alerta de variação)
      if (b.acao === 'verificar_fatura') {
        const dUc = digitsOnly(b.codigo_uc);
        if (!dUc) return res.status(400).json({ error: 'codigo_uc é obrigatório.' });
        const ucRows = await sql`
          SELECT u.*, c.codigo AS conta_codigo, c.nome AS conta_nome
          FROM unidades_consumidoras u
          LEFT JOIN contas_contabeis c ON c.id = u.conta_contabil_id
          WHERE u.uid = ${uid} AND u.codigo_uc_digits = ${dUc} AND u.ativo = true
          LIMIT 1
        `;
        if (ucRows.length === 0) return res.status(404).json({ ok: false, error: 'UC não cadastrada.', codigo_uc: b.codigo_uc });
        const uc = ucRows[0];
        const hist = await sql`
          SELECT valor::numeric AS valor
          FROM transactions
          WHERE uid = ${uid} AND deleted_at IS NULL AND tipo = 'DESPESA'
            AND empresa = ${uc.empresa}
            AND lower(immutable_unaccent(fornecedor)) LIKE '%' || lower(immutable_unaccent(${uc.fornecedor})) || '%'
            AND (descricao ILIKE ${'%' + uc.codigo_uc + '%'} OR descricao ILIKE ${'%' + (uc.endereco || '').slice(0, 15) + '%'})
          ORDER BY vencimento DESC
          LIMIT 3
        `;
        const analise = evaluateConsumptionVariance(
          b.valor_atual,
          hist.map((h) => Number(h.valor)),
          uc.limite_variacao_pct
        );
        return res.json({ ok: true, unidade: uc, analise_variacao: analise });
      }

      const codigoUc = String(b.codigo_uc || '').trim().slice(0, 80);
      const codigoDigits = digitsOnly(codigoUc);
      const fornecedor = String(b.fornecedor || 'Energisa').trim().slice(0, 160);
      if (codigoDigits.length < 4) return res.status(400).json({ error: 'codigo_uc inválido.' });

      const empRes = await resolveEmpresa(b.empresa, sql`uid = ${uid}`);
      if (!empRes) return res.status(400).json({ error: 'Empresa não encontrada.' });

      const cc = b.conta_contabil ? await resolveContaContabil(b.conta_contabil) : await resolveContaContabil('3.3');
      const limite = Math.min(200, Math.max(5, Number.parseInt(b.limite_variacao_pct, 10) || 25));

      const saved = await sql`
        INSERT INTO unidades_consumidoras (uid, codigo_uc, codigo_uc_digits, fornecedor, empresa, conta_contabil_id, endereco, limite_variacao_pct)
        VALUES (${uid}, ${codigoUc}, ${codigoDigits}, ${fornecedor}, ${empRes}, ${cc?.id || null}, ${b.endereco ? String(b.endereco).trim().slice(0, 240) : null}, ${limite})
        ON CONFLICT (uid, codigo_uc_digits) WHERE ativo = true
        DO UPDATE SET
          codigo_uc = EXCLUDED.codigo_uc,
          fornecedor = EXCLUDED.fornecedor,
          empresa = EXCLUDED.empresa,
          conta_contabil_id = EXCLUDED.conta_contabil_id,
          endereco = EXCLUDED.endereco,
          limite_variacao_pct = EXCLUDED.limite_variacao_pct,
          updated_at = NOW()
        RETURNING *
      `;
      return res.status(200).json({ ok: true, unidade: saved[0] });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('[unidades-consumidoras] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao processar unidades consumidoras.' });
  }
}

// ─── 2. Mapa de Empréstimos & Juros (#4) ────────────────────────────────────

export async function handleEmprestimos(req, res) {
  const uid = getUid(req);
  try {
    if (req.method === 'GET') {
      const now = new Date();
      const y = Number.parseInt(req.query?.ano, 10) || now.getFullYear();
      const m = Number.parseInt(req.query?.mes, 10) || (now.getMonth() + 1);
      const dtIni = `${y}-${String(m).padStart(2, '0')}-01`;
      const dtFim = `${y}-${String(m).padStart(2, '0')}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;

      const [contratos, jurosMes] = await Promise.all([
        sql`
          SELECT * FROM emprestimos_contratos
          WHERE uid = ${uid} AND ativo = true
          ORDER BY dia_debito ASC, nome ASC
        `,
        sql`
          SELECT
            ROUND(COALESCE(SUM(CASE WHEN c.codigo = '3.12' THEN t.valor ELSE 0 END), 0)::numeric, 2) AS total_emprestimos_mes,
            ROUND(COALESCE(SUM(CASE WHEN c.codigo = '3.9' OR t.descricao ILIKE '%IOF%' OR t.descricao ILIKE '%JUROS%' THEN t.valor ELSE 0 END), 0)::numeric, 2) AS total_tarifas_iof_mes,
            ROUND(COALESCE(SUM(COALESCE(t.juros, 0)), 0)::numeric, 2) AS total_juros_embutidos_mes
          FROM transactions t
          LEFT JOIN contas_contabeis c ON c.id = t.conta_contabil_id
          WHERE t.uid = ${uid} AND t.deleted_at IS NULL AND t.status = 'PAGO' AND t.tipo = 'DESPESA'
            AND COALESCE(t.pagamento, t.vencimento) >= ${dtIni} AND COALESCE(t.pagamento, t.vencimento) <= ${dtFim}
        `,
      ]);

      const compromissoMensal = Math.round(contratos.reduce((a, c) => a + Number(c.valor_parcela || 0), 0) * 100) / 100;
      const saldoDevedorEstimado = Math.round(
        contratos.reduce((a, c) => a + Number(c.valor_parcela || 0) * Math.max(0, Number(c.total_parcelas) - Number(c.parcelas_pagas)), 0) * 100
      ) / 100;

      return res.json({
        ok: true,
        periodo: { ano: y, mes: m },
        resumo: {
          qtd_contratos_ativos: contratos.length,
          compromisso_mensal_parcelas: compromissoMensal,
          saldo_devedor_estimado: saldoDevedorEstimado,
          total_emprestimos_pagos_mes: Number(jurosMes[0]?.total_emprestimos_mes || 0),
          total_tarifas_iof_mes: Number(jurosMes[0]?.total_tarifas_iof_mes || 0),
          total_juros_embutidos_mes: Number(jurosMes[0]?.total_juros_embutidos_mes || 0),
        },
        contratos,
      });
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      const nome = String(b.nome || '').trim().slice(0, 160);
      const bancoNome = String(b.banco_nome || b.banco || '').trim().slice(0, 120);
      const valorParcela = Math.round(Number(b.valor_parcela) * 100) / 100;
      const diaDebito = Number.parseInt(b.dia_debito, 10);
      const totalParcelas = Number.parseInt(b.total_parcelas, 10);
      const parcelasPagas = Number.parseInt(b.parcelas_pagas, 10) || 0;

      if (!nome || !bancoNome || !Number.isFinite(valorParcela) || valorParcela <= 0) {
        return res.status(400).json({ error: 'nome, banco_nome e valor_parcela (>0) são obrigatórios.' });
      }
      if (!Number.isInteger(diaDebito) || diaDebito < 1 || diaDebito > 31) {
        return res.status(400).json({ error: 'dia_debito deve estar entre 1 e 31.' });
      }
      if (!Number.isInteger(totalParcelas) || totalParcelas < 1) {
        return res.status(400).json({ error: 'total_parcelas deve ser >= 1.' });
      }

      const empRes = await resolveEmpresa(b.empresa || 'CN', sql`uid = ${uid}`);
      if (!empRes) return res.status(400).json({ error: 'Empresa não encontrada.' });

      const ins = await sql`
        INSERT INTO emprestimos_contratos (
          uid, nome, numero_contrato, banco_nome, empresa,
          valor_parcela, dia_debito, total_parcelas, parcelas_pagas, taxa_juros_mensal, observacao
        ) VALUES (
          ${uid}, ${nome}, ${b.numero_contrato ? String(b.numero_contrato).trim().slice(0, 80) : null},
          ${bancoNome}, ${empRes}, ${valorParcela}, ${diaDebito}, ${totalParcelas}, ${parcelasPagas},
          ${b.taxa_juros_mensal !== undefined && b.taxa_juros_mensal !== '' ? Number(b.taxa_juros_mensal) : null},
          ${b.observacao ? String(b.observacao).trim().slice(0, 300) : null}
        )
        RETURNING *
      `;
      return res.status(201).json({ ok: true, contrato: ins[0] });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('[emprestimos] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao processar empréstimos.' });
  }
}

// ─── 3. Metas / Previsão x Realizado de Receitas por Unidade (#7) ───────────

export async function handleMetasReceita(req, res) {
  const uid = getUid(req);
  try {
    if (req.method === 'GET') {
      const now = new Date();
      const y = Number.parseInt(req.query?.ano, 10) || now.getFullYear();
      const m = Number.parseInt(req.query?.mes, 10) || (now.getMonth() + 1);
      const dtIni = `${y}-${String(m).padStart(2, '0')}-01`;
      const dtFim = `${y}-${String(m).padStart(2, '0')}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;

      const [metas, realizadas] = await Promise.all([
        sql`
          SELECT * FROM metas_receita_unidade
          WHERE uid = ${uid} AND ano = ${y} AND mes = ${m}
          ORDER BY empresa ASC
        `,
        sql`
          SELECT COALESCE(empresa, 'CN') AS empresa,
            ROUND(SUM(valor + COALESCE(juros, 0))::numeric, 2) AS total_recebido,
            COUNT(*)::int AS qtd_recebimentos
          FROM transactions
          WHERE uid = ${uid} AND deleted_at IS NULL AND status = 'PAGO' AND tipo = 'RECEITA'
            AND COALESCE(pagamento, vencimento) >= ${dtIni} AND COALESCE(pagamento, vencimento) <= ${dtFim}
          GROUP BY 1
        `,
      ]);

      const realMap = new Map(realizadas.map((r) => [String(r.empresa).toUpperCase(), r]));
      const unidades = [];
      const seen = new Set();

      for (const meta of metas) {
        const key = String(meta.empresa).toUpperCase();
        seen.add(key);
        const rec = realMap.get(key);
        const previsto = Number(meta.valor_previsto || 0);
        const recebido = Number(rec?.total_recebido || 0);
        const faltante = Math.round((previsto - recebido) * 100) / 100;
        const pct = previsto > 0 ? Math.round((recebido / previsto) * 1000) / 10 : 100;
        unidades.push({
          id: meta.id,
          empresa: meta.empresa,
          valor_previsto: previsto,
          valor_recebido: recebido,
          valor_faltante: Math.max(0, faltante),
          percentual_atingido: pct,
          qtd_alunos_previstos: meta.qtd_alunos_previstos,
          qtd_recebimentos: Number(rec?.qtd_recebimentos || 0),
          origem: meta.origem,
        });
      }
      for (const r of realizadas) {
        const key = String(r.empresa).toUpperCase();
        if (seen.has(key)) continue;
        unidades.push({
          id: null,
          empresa: r.empresa,
          valor_previsto: 0,
          valor_recebido: Number(r.total_recebido || 0),
          valor_faltante: 0,
          percentual_atingido: null,
          qtd_alunos_previstos: null,
          qtd_recebimentos: Number(r.qtd_recebimentos || 0),
          origem: 'realizado_sem_meta',
        });
      }

      return res.json({ ok: true, periodo: { ano: y, mes: m }, unidades });
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      const y = Number.parseInt(b.ano, 10);
      const m = Number.parseInt(b.mes, 10);
      const valorPrevisto = Math.round(Number(b.valor_previsto) * 100) / 100;
      if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12 || !Number.isFinite(valorPrevisto) || valorPrevisto < 0) {
        return res.status(400).json({ error: 'ano, mes (1..12) e valor_previsto (>=0) são obrigatórios.' });
      }
      const empRes = await resolveEmpresa(b.empresa, sql`uid = ${uid}`);
      if (!empRes) return res.status(400).json({ error: 'Empresa não encontrada.' });

      const saved = await sql`
        INSERT INTO metas_receita_unidade (uid, ano, mes, empresa, valor_previsto, qtd_alunos_previstos, origem)
        VALUES (
          ${uid}, ${y}, ${m}, ${empRes}, ${valorPrevisto},
          ${b.qtd_alunos_previstos ? Number.parseInt(b.qtd_alunos_previstos, 10) : null},
          ${String(b.origem || 'manual').slice(0, 40)}
        )
        ON CONFLICT (uid, ano, mes, empresa)
        DO UPDATE SET
          valor_previsto = EXCLUDED.valor_previsto,
          qtd_alunos_previstos = EXCLUDED.qtd_alunos_previstos,
          origem = EXCLUDED.origem,
          updated_at = NOW()
        RETURNING *
      `;
      return res.status(200).json({ ok: true, meta: saved[0] });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('[metas-receita] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao processar metas de receita.' });
  }
}

// ─── 4. Listagem de Fechamentos Bancários (para Painel Controle) ────────────

export async function handleFechamentosBancarios(req, res) {
  const uid = getUid(req);
  try {
    const rows = await sql`
      SELECT id, banco_nome, banco_norm, TO_CHAR(data_corte, 'YYYY-MM-DD') AS data_corte,
             saldo_banco::numeric, saldo_sistema::numeric, diferenca::numeric,
             status, fechado_por, fechado_em, reaberto_por, reaberto_em, motivo_reabertura, observacao
      FROM fechamentos_bancarios
      WHERE uid = ${uid}
      ORDER BY status ASC, data_corte DESC, fechado_em DESC
      LIMIT 50
    `;
    return res.json({ ok: true, fechamentos: rows });
  } catch (e) {
    console.error('[fechamentos-bancarios] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao consultar fechamentos bancários.' });
  }
}
