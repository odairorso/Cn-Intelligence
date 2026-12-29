// ─────────────────────────────────────────────────────────────────────────────
// Operações compartilhadas entre Muse (WhatsApp), Telegram e Web:
// - Motor Único de Regras de Classificação (regras_classificacao)
// - Fila Única de Pendências (pendencias_operacionais)
// - Diagnóstico de Qualidade de Dados
// - Orçado x Realizado (orcamentos_mensais)
// - Anexo de Comprovantes em Lançamentos
// ─────────────────────────────────────────────────────────────────────────────
import { sql } from '../_db.js';
import { resolveEmpresa, resolveContaContabil } from '../_resolvers.js';
import { normalizeText } from '../_lib/extratoOfx.js';
import { fetchRecentTelegramActivity } from './muse.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MULTI_USO_RE = /\b(PIX\s+MARKETPLACE|MERCADO\s+PAGO|MERCADO\s+LIVRE|PAGSEGURO|STONE\s+PAGAMENTOS)\b/;

export function normalizeBankKey(name) {
  const s = normalizeText(name).replace(/[^A-Z0-9]/g, '');
  return s || null;
}

export function isMultiPurposeSupplier(name) {
  return MULTI_USO_RE.test(normalizeText(name));
}

/**
 * Função pura: busca a regra mais específica para (banco + fornecedor + direção).
 * Prioridade: banco específico + direção exata > banco específico + AMBOS > qualquer banco + direção exata > qualquer banco + AMBOS.
 */
export function matchClassificationRule(regras = [], bancoNome, fornecedorNome, direcao) {
  const fNorm = normalizeText(fornecedorNome);
  if (!fNorm) return null;
  const bNorm = normalizeBankKey(bancoNome);
  const dir = String(direcao || 'DEBITO').toUpperCase();

  let best = null;
  let bestScore = -1;
  for (const r of regras) {
    if (r.ativa === false) continue;
    const rf = normalizeText(r.fornecedor_norm || r.fornecedor_nome);
    if (!rf || rf !== fNorm) continue;
    const rDir = String(r.direcao || 'AMBOS').toUpperCase();
    if (rDir !== 'AMBOS' && rDir !== dir) continue;
    const rb = r.banco_norm ? normalizeBankKey(r.banco_norm) : null;
    if (rb && rb !== bNorm) continue;

    const score = (rb ? 10 : 0) + (rDir === dir ? 5 : 1);
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  return best;
}

// ─── 1. Motor Único de Regras ───────────────────────────────────────────────

export async function listarRegrasClassificacao(uid, { apenasAtivas = true } = {}) {
  const rows = apenasAtivas
    ? await sql`
        SELECT r.*, c.codigo AS conta_codigo, c.nome AS conta_nome
        FROM regras_classificacao r
        LEFT JOIN contas_contabeis c ON c.id = r.conta_contabil_id
        WHERE r.uid = ${uid} AND r.ativa = true
        ORDER BY r.banco_nome NULLS LAST, r.fornecedor_nome ASC
      `
    : await sql`
        SELECT r.*, c.codigo AS conta_codigo, c.nome AS conta_nome
        FROM regras_classificacao r
        LEFT JOIN contas_contabeis c ON c.id = r.conta_contabil_id
        WHERE r.uid = ${uid}
        ORDER BY r.ativa DESC, r.banco_nome NULLS LAST, r.fornecedor_nome ASC
      `;
  return rows;
}

export async function salvarRegraClassificacao({
  uid,
  banco = null,
  fornecedor,
  direcao = 'AMBOS',
  empresa,
  contaContabil,
  centroCustoId = null,
  somenteSugerir = false,
  origem = 'manual',
}) {
  const fornClean = String(fornecedor || '').trim().slice(0, 200);
  if (fornClean.length < 2) return { ok: false, status: 400, error: 'fornecedor é obrigatório.' };

  const dir = ['DEBITO', 'CREDITO', 'AMBOS'].includes(String(direcao || '').toUpperCase())
    ? String(direcao).toUpperCase()
    : 'AMBOS';

  const empRes = await resolveEmpresa(empresa, sql`uid = ${uid}`);
  if (!empRes) return { ok: false, status: 400, error: 'Empresa não encontrada no cadastro.', empresa_informada: empresa };

  const cc = await resolveContaContabil(contaContabil);
  if (!cc) return { ok: false, status: 400, error: 'Conta contábil não encontrada.', conta_informada: contaContabil };

  const bancoNome = banco ? String(banco).trim().slice(0, 120) : null;
  const bancoNorm = bancoNome ? normalizeBankKey(bancoNome) : null;
  const fornNorm = normalizeText(fornClean);
  const forcarSugerir = Boolean(somenteSugerir) || isMultiPurposeSupplier(fornClean);

  const existente = await sql`
    SELECT id, confirmacoes
    FROM regras_classificacao
    WHERE uid = ${uid}
      AND COALESCE(banco_norm, '*') = ${bancoNorm || '*'}
      AND fornecedor_norm = ${fornNorm}
      AND direcao = ${dir}
      AND ativa = true
    LIMIT 1
  `;

  let saved;
  if (existente.length > 0) {
    const upd = await sql`
      UPDATE regras_classificacao
      SET empresa = ${empRes},
          conta_contabil_id = ${cc.id},
          centro_custo_id = ${centroCustoId ? Number(centroCustoId) : null},
          somente_sugerir = ${forcarSugerir},
          confirmacoes = confirmacoes + 1,
          origem = ${String(origem || 'manual').slice(0, 40)},
          updated_at = NOW()
      WHERE id = ${existente[0].id}
      RETURNING *
    `;
    saved = upd[0];
  } else {
    const ins = await sql`
      INSERT INTO regras_classificacao (
        uid, banco_norm, banco_nome, fornecedor_norm, fornecedor_nome,
        direcao, empresa, conta_contabil_id, centro_custo_id,
        somente_sugerir, ativa, origem
      ) VALUES (
        ${uid}, ${bancoNorm}, ${bancoNome}, ${fornNorm}, ${fornClean},
        ${dir}, ${empRes}, ${cc.id}, ${centroCustoId ? Number(centroCustoId) : null},
        ${forcarSugerir}, true, ${String(origem || 'manual').slice(0, 40)}
      )
      RETURNING *
    `;
    saved = ins[0];
  }

  try {
    await sql`
      INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_novos)
      VALUES (${uid}, 'REGRA_CLASSIFICACAO_SAVE', 'regras_classificacao', ${String(saved.id)}, ${JSON.stringify(saved)})
    `;
  } catch { /* ignore audit error */ }

  return { ok: true, status: 200, regra: { ...saved, conta_codigo: cc.codigo, conta_nome: cc.nome } };
}

export async function alterarStatusRegra({ uid, id, ativa }) {
  if (!UUID_RE.test(String(id || ''))) return { ok: false, status: 400, error: 'id inválido.' };
  const upd = await sql`
    UPDATE regras_classificacao
    SET ativa = ${Boolean(ativa)}, updated_at = NOW()
    WHERE id = ${id} AND uid = ${uid}
    RETURNING *
  `;
  if (upd.length === 0) return { ok: false, status: 404, error: 'Regra não encontrada.' };
  return { ok: true, status: 200, regra: upd[0] };
}

// ─── 2. Fila Única de Pendências ────────────────────────────────────────────

export async function listarPendencias({ uid, status = 'ABERTA', tipo = null, banco = null, limit = 50 }) {
  const st = ['ABERTA', 'RESOLVIDA', 'IGNORADA', 'TODAS'].includes(String(status || '').toUpperCase())
    ? String(status).toUpperCase()
    : 'ABERTA';
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));

  let where = sql`uid = ${uid}`;
  if (st !== 'TODAS') where = sql`${where} AND status = ${st}`;
  if (tipo) where = sql`${where} AND tipo = ${String(tipo).toUpperCase()}`;
  if (banco) where = sql`${where} AND banco_nome ILIKE ${'%' + String(banco).trim() + '%'}`;

  const rows = await sql`
    SELECT id, tipo, origem_canal, banco_nome, referencia_id, titulo, detalhes,
           status, resolvida_por, resolvida_em, resolucao, created_at, updated_at
    FROM pendencias_operacionais
    WHERE ${where}
    ORDER BY created_at DESC
    LIMIT ${lim}
  `;
  return rows;
}

export async function criarPendencia({
  uid,
  tipo = 'DUVIDA_EXTRATO',
  origemCanal = 'sistema',
  bancoNome = null,
  referenciaId = null,
  titulo,
  detalhes = {},
}) {
  const t = String(titulo || '').trim().slice(0, 220);
  if (t.length < 3) return { ok: false, status: 400, error: 'titulo é obrigatório.' };

  const ins = await sql`
    INSERT INTO pendencias_operacionais (uid, tipo, origem_canal, banco_nome, referencia_id, titulo, detalhes)
    VALUES (
      ${uid},
      ${String(tipo || 'DUVIDA_EXTRATO').toUpperCase().slice(0, 40)},
      ${String(origemCanal || 'sistema').slice(0, 32)},
      ${bancoNome ? String(bancoNome).slice(0, 120) : null},
      ${referenciaId ? String(referenciaId).slice(0, 120) : null},
      ${t},
      ${JSON.stringify(detalhes || {})}::jsonb
    )
    RETURNING *
  `;
  return { ok: true, status: 201, pendencia: ins[0] };
}

export async function resolverPendencia({ uid, id, status = 'RESOLVIDA', resolvidaPor = 'odair', resolucao = {} }) {
  if (!UUID_RE.test(String(id || ''))) return { ok: false, status: 400, error: 'id inválido.' };
  const st = String(status || 'RESOLVIDA').toUpperCase() === 'IGNORADA' ? 'IGNORADA' : 'RESOLVIDA';
  const upd = await sql`
    UPDATE pendencias_operacionais
    SET status = ${st},
        resolvida_por = ${String(resolvidaPor || uid).slice(0, 80)},
        resolvida_em = NOW(),
        resolucao = ${JSON.stringify(resolucao || {})}::jsonb,
        updated_at = NOW()
    WHERE id = ${id} AND uid = ${uid}
    RETURNING *
  `;
  if (upd.length === 0) return { ok: false, status: 404, error: 'Pendência não encontrada.' };
  return { ok: true, status: 200, pendencia: upd[0] };
}

// ─── 3. Diagnóstico de Qualidade de Dados ───────────────────────────────────

export async function executarDiagnosticoQualidade(uid) {
  const [semConta, fornDup, sessoesAbertas, pendAbertas, fechamentos, regrasAtivas] = await Promise.all([
    sql`
      SELECT id, fornecedor, empresa, banco, valor::numeric, status, TO_CHAR(vencimento, 'DD/MM/YYYY') AS vencimento
      FROM transactions
      WHERE uid = ${uid} AND deleted_at IS NULL AND tipo != 'TRANSFERENCIA' AND conta_contabil_id IS NULL
      ORDER BY vencimento DESC
      LIMIT 15
    `,
    sql`
      SELECT LOWER(immutable_unaccent(TRIM(nome))) AS nome_norm, COUNT(*)::int AS qtd,
             ARRAY_AGG(nome ORDER BY created_at ASC) AS nomes
      FROM suppliers
      GROUP BY 1
      HAVING COUNT(*) > 1
      LIMIT 15
    `,
    sql`
      SELECT id, banco_nome, canal, TO_CHAR(periodo_inicio, 'DD/MM/YYYY') AS inicio,
             TO_CHAR(periodo_fim, 'DD/MM/YYYY') AS fim, created_at
      FROM extrato_import_sessions
      WHERE uid = ${uid} AND status = 'PREVIA'
      ORDER BY created_at DESC
      LIMIT 10
    `,
    sql`
      SELECT COUNT(*)::int AS qtd
      FROM pendencias_operacionais
      WHERE uid = ${uid} AND status = 'ABERTA'
    `,
    sql`
      SELECT banco_nome, TO_CHAR(data_corte, 'DD/MM/YYYY') AS data_corte, saldo_banco::numeric, diferenca::numeric, fechado_por
      FROM fechamentos_bancarios
      WHERE uid = ${uid} AND status = 'FECHADO'
      ORDER BY banco_nome ASC, data_corte DESC
    `,
    sql`
      SELECT COUNT(*)::int AS qtd
      FROM regras_classificacao
      WHERE uid = ${uid} AND ativa = true
    `,
  ]);

  return {
    ok: true,
    data_referencia: new Date().toISOString().slice(0, 10),
    resumo: {
      lancamentos_sem_conta_contabil: semConta.length,
      fornecedores_duplicados: fornDup.length,
      sessoes_extrato_em_aberto: sessoesAbertas.length,
      pendencias_operacionais_abertas: Number(pendAbertas[0]?.qtd || 0),
      bancos_com_fechamento_ativo: fechamentos.length,
      regras_classificacao_ativas: Number(regrasAtivas[0]?.qtd || 0),
    },
    detalhes: {
      sem_conta_contabil: semConta,
      fornecedores_duplicados: fornDup,
      sessoes_extrato_abertas: sessoesAbertas,
      fechamentos_ativos: fechamentos,
    },
  };
}

// ─── 4. Orçado x Realizado (Fase 4) ─────────────────────────────────────────

export function classifyBudgetStatus(percentual, alertaPercentual = 85) {
  if (percentual >= 100) return 'ESTOURADO';
  if (percentual >= alertaPercentual) return 'ATENCAO';
  return 'OK';
}

export async function salvarOrcamentoMensal({
  uid,
  ano,
  mes,
  empresa,
  contaContabil,
  valorOrcado,
  alertaPercentual = 85,
}) {
  const y = Number.parseInt(ano, 10);
  const m = Number.parseInt(mes, 10);
  const v = Math.round(Number(valorOrcado) * 100) / 100;
  const al = Math.min(200, Math.max(10, Number.parseInt(alertaPercentual, 10) || 85));

  if (!Number.isInteger(y) || y < 2020 || y > 2100) return { ok: false, status: 400, error: 'ano inválido.' };
  if (!Number.isInteger(m) || m < 1 || m > 12) return { ok: false, status: 400, error: 'mes inválido (1..12).' };
  if (!Number.isFinite(v) || v < 0) return { ok: false, status: 400, error: 'valor_orcado deve ser >= 0.' };

  const empRes = await resolveEmpresa(empresa, sql`uid = ${uid}`);
  if (!empRes) return { ok: false, status: 400, error: 'Empresa não encontrada.', empresa_informada: empresa };

  const cc = await resolveContaContabil(contaContabil);
  if (!cc) return { ok: false, status: 400, error: 'Conta contábil não encontrada.', conta_informada: contaContabil };

  const existing = await sql`
    SELECT id FROM orcamentos_mensais
    WHERE uid = ${uid} AND ano = ${y} AND mes = ${m} AND empresa = ${empRes} AND conta_contabil_id = ${cc.id} AND ativo = true
    LIMIT 1
  `;

  let saved;
  if (existing.length > 0) {
    const upd = await sql`
      UPDATE orcamentos_mensais
      SET valor_orcado = ${v}, alerta_percentual = ${al}, updated_at = NOW()
      WHERE id = ${existing[0].id}
      RETURNING *
    `;
    saved = upd[0];
  } else {
    const ins = await sql`
      INSERT INTO orcamentos_mensais (uid, ano, mes, empresa, conta_contabil_id, valor_orcado, alerta_percentual)
      VALUES (${uid}, ${y}, ${m}, ${empRes}, ${cc.id}, ${v}, ${al})
      RETURNING *
    `;
    saved = ins[0];
  }

  return { ok: true, status: 200, orcamento: { ...saved, conta_codigo: cc.codigo, conta_nome: cc.nome } };
}

export async function consultarOrcadoVsRealizado({ uid, ano, mes, empresa = null }) {
  const now = new Date();
  const y = Number.parseInt(ano, 10) || now.getFullYear();
  const m = Number.parseInt(mes, 10) || (now.getMonth() + 1);
  const dtInicio = `${y}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(y, m, 0).getDate();
  const dtFim = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  let where = sql`o.uid = ${uid} AND o.ativo = true AND o.ano = ${y} AND o.mes = ${m}`;
  if (empresa) where = sql`${where} AND o.empresa = ${String(empresa).trim()}`;

  const orcamentos = await sql`
    SELECT o.id, o.ano, o.mes, o.empresa, o.conta_contabil_id,
           c.codigo AS conta_codigo, c.nome AS conta_nome, c.tipo AS conta_tipo,
           o.valor_orcado::numeric AS valor_orcado, o.alerta_percentual
    FROM orcamentos_mensais o
    JOIN contas_contabeis c ON c.id = o.conta_contabil_id
    WHERE ${where}
    ORDER BY o.empresa ASC, c.codigo ASC
  `;

  const itens = [];
  for (const o of orcamentos) {
    const real = await sql`
      SELECT COALESCE(SUM(valor + COALESCE(juros, 0)), 0)::numeric AS total_realizado,
             COUNT(*)::int AS qtd_lancamentos
      FROM transactions
      WHERE uid = ${uid} AND deleted_at IS NULL AND tipo != 'TRANSFERENCIA'
        AND empresa = ${o.empresa}
        AND conta_contabil_id = ${o.conta_contabil_id}
        AND COALESCE(pagamento, vencimento) >= ${dtInicio}
        AND COALESCE(pagamento, vencimento) <= ${dtFim}
    `;
    const orcado = Number(o.valor_orcado || 0);
    const realizado = Math.round(Number(real[0]?.total_realizado || 0) * 100) / 100;
    const percentual = orcado > 0 ? Math.round((realizado / orcado) * 1000) / 10 : (realizado > 0 ? 100 : 0);
    const statusAlerta = classifyBudgetStatus(percentual, Number(o.alerta_percentual || 85));

    itens.push({
      id: o.id,
      empresa: o.empresa,
      conta: `${o.conta_codigo} - ${o.conta_nome}`,
      conta_contabil_id: o.conta_contabil_id,
      valor_orcado: orcado,
      valor_realizado: realizado,
      saldo_restante: Math.round((orcado - realizado) * 100) / 100,
      percentual_usado: percentual,
      alerta_percentual: Number(o.alerta_percentual || 85),
      status_alerta: statusAlerta,
      qtd_lancamentos: Number(real[0]?.qtd_lancamentos || 0),
    });
  }

  return {
    ok: true,
    periodo: { ano: y, mes: m, inicio: dtInicio, fim: dtFim },
    data_referencia: new Date().toISOString().slice(0, 10),
    total_alertas: itens.filter((i) => i.status_alerta !== 'OK').length,
    itens,
  };
}

// ─── 5. Comprovante Anexado ao Lançamento (Fase 4) ──────────────────────────

export async function anexarComprovanteLancamento({ uid, transactionId, comprovanteUrl, comprovanteNome = null }) {
  if (!UUID_RE.test(String(transactionId || ''))) {
    return { ok: false, status: 400, error: 'transaction_id deve ser um UUID válido.' };
  }
  const url = String(comprovanteUrl || '').trim();
  if (!/^https?:\/\/.+/i.test(url) && !/^storage:\/\/.+/i.test(url)) {
    return { ok: false, status: 400, error: 'comprovante_url deve ser uma URL válida (https:// ou storage://).' };
  }
  const nome = comprovanteNome ? String(comprovanteNome).trim().slice(0, 240) : 'comprovante';

  const upd = await sql`
    UPDATE transactions
    SET comprovante_url = ${url},
        comprovante_nome = ${nome},
        comprovante_anexado_em = NOW(),
        updated_at = NOW(),
        updated_by = ${uid}
    WHERE id = ${transactionId} AND uid = ${uid} AND deleted_at IS NULL
    RETURNING id, fornecedor, valor::numeric, comprovante_url, comprovante_nome, comprovante_anexado_em
  `;
  if (upd.length === 0) return { ok: false, status: 404, error: 'Lançamento não encontrado.' };

  try {
    await sql`
      INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_novos)
      VALUES (${uid}, 'ANEXAR_COMPROVANTE', 'transactions', ${String(transactionId)}, ${JSON.stringify(upd[0])})
    `;
  } catch { /* ignore */ }

  return { ok: true, status: 200, lancamento: upd[0] };
}

// ─── HTTP Handlers ──────────────────────────────────────────────────────────

const getUid = (req) => req.authUid || process.env.APP_UID || 'odair';

export async function handleRegrasClassificacao(req, res) {
  const uid = getUid(req);
  try {
    if (req.method === 'GET') {
      const apenasAtivas = req.query?.todas !== 'true';
      const regras = await listarRegrasClassificacao(uid, { apenasAtivas });
      return res.json({ ok: true, total: regras.length, regras });
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      if (b.acao === 'alterar_status' || (b.id && typeof b.ativa === 'boolean')) {
        const out = await alterarStatusRegra({ uid, id: b.id, ativa: b.ativa });
        return res.status(out.status).json(out);
      }
      const out = await salvarRegraClassificacao({
        uid,
        banco: b.banco || b.banco_nome || null,
        fornecedor: b.fornecedor,
        direcao: b.direcao || 'AMBOS',
        empresa: b.empresa,
        contaContabil: b.conta_contabil ?? b.conta_contabil_id,
        centroCustoId: b.centro_custo_id || null,
        somenteSugerir: Boolean(b.somente_sugerir),
        origem: req.isMuseAuth ? 'muse' : (b.origem || 'web'),
      });
      return res.status(out.status).json(out);
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('[regras-classificacao] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao processar regras de classificação.' });
  }
}

export async function handlePendencias(req, res) {
  const uid = getUid(req);
  try {
    if (req.method === 'GET') {
      const rows = await listarPendencias({
        uid,
        status: req.query?.status || 'ABERTA',
        tipo: req.query?.tipo || null,
        banco: req.query?.banco || null,
        limit: req.query?.limit || 50,
      });
      return res.json({ ok: true, total: rows.length, pendencias: rows });
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      if (b.id && (b.acao === 'resolver' || b.status === 'RESOLVIDA' || b.status === 'IGNORADA')) {
        const out = await resolverPendencia({
          uid,
          id: b.id,
          status: b.status || 'RESOLVIDA',
          resolvidaPor: req.isMuseAuth ? 'muse' : (b.resolvida_por || uid),
          resolucao: b.resolucao || {},
        });
        return res.status(out.status).json(out);
      }
      const out = await criarPendencia({
        uid,
        tipo: b.tipo || 'DUVIDA_EXTRATO',
        origemCanal: req.isMuseAuth ? 'muse' : (b.origem_canal || 'web'),
        bancoNome: b.banco || b.banco_nome || null,
        referenciaId: b.referencia_id || null,
        titulo: b.titulo,
        detalhes: b.detalhes || {},
      });
      return res.status(out.status).json(out);
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('[pendencias] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao processar fila de pendências.' });
  }
}

export async function handleDiagnosticoQualidade(req, res) {
  const uid = getUid(req);
  try {
    const [out, atividadeRecenteTelegram] = await Promise.all([
      executarDiagnosticoQualidade(uid),
      fetchRecentTelegramActivity(10, 7),
    ]);
    return res.json({ ...out, atividade_recente_telegram: atividadeRecenteTelegram });
  } catch (e) {
    console.error('[diagnostico-qualidade] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao executar diagnóstico de qualidade.' });
  }
}

export async function handleOrcamentos(req, res) {
  const uid = getUid(req);
  try {
    if (req.method === 'GET') {
      const out = await consultarOrcadoVsRealizado({
        uid,
        ano: req.query?.ano,
        mes: req.query?.mes,
        empresa: req.query?.empresa || null,
      });
      return res.json(out);
    }
    if (req.method === 'POST') {
      const b = req.body || {};
      const out = await salvarOrcamentoMensal({
        uid,
        ano: b.ano,
        mes: b.mes,
        empresa: b.empresa,
        contaContabil: b.conta_contabil ?? b.conta_contabil_id,
        valorOrcado: b.valor_orcado,
        alertaPercentual: b.alerta_percentual ?? 85,
      });
      return res.status(out.status).json(out);
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (e) {
    console.error('[orcamentos] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao processar orçamentos.' });
  }
}

export async function handleAnexarComprovante(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const uid = getUid(req);
  try {
    const b = req.body || {};
    const out = await anexarComprovanteLancamento({
      uid,
      transactionId: b.transaction_id || b.id,
      comprovanteUrl: b.comprovante_url || b.url,
      comprovanteNome: b.comprovante_nome || b.nome || null,
    });
    return res.status(out.status).json(out);
  } catch (e) {
    console.error('[anexar-comprovante] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao anexar comprovante.' });
  }
}
