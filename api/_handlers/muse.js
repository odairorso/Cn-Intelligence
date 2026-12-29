// ─────────────────────────────────────────────────────────────────────────────
// API somente leitura para o assistente "Muse".
// Autenticada por MUSE_API_TOKEN (Bearer ou header x-muse-token).
// Apenas SELECT — nunca cria, edita ou apaga nada.
// ─────────────────────────────────────────────────────────────────────────────
import crypto from 'crypto';
import { sql } from '../_db.js';
import { safeEqual } from '../_utils.js';
import { resolveEmpresa, resolveContaContabil } from '../_resolvers.js';
import { summarizeAuditRow } from './aiAssistant.js';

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

// Helper leve: últimas ações do bot do Telegram (AI_*) em audit_logs.
// Nunca lança exceção para não quebrar rotas de leitura que embutem esse resumo.
export async function fetchRecentTelegramActivity(limit = 10, dias = 7) {
  try {
    const safeDias = Math.min(90, Math.max(1, toInt(dias, 7)));
    const safeLimit = Math.min(50, Math.max(1, toInt(limit, 10)));
    const rows = await sql`
      SELECT id, user_uid, action, tabela, record_id, dados_novos, created_at
      FROM audit_logs
      WHERE action LIKE 'AI_%'
        AND created_at >= NOW() - (${safeDias}::int * INTERVAL '1 day')
      ORDER BY created_at DESC
      LIMIT ${safeLimit}
    `;
    return rows.map(summarizeAuditRow);
  } catch (e) {
    console.warn('[fetchRecentTelegramActivity] aviso:', e?.message || e);
    return [];
  }
}

// GET /api?route=muse-saldos — saldos das contas bancárias (saldo + movimentação paga).
export async function handleMuseSaldos(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });
  try {
    const [rows, atividadeRecenteTelegram] = await Promise.all([
      sql`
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
    `,
      fetchRecentTelegramActivity(10, 7),
    ]);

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

    return res.json({ saldos, atividade_recente_telegram: atividadeRecenteTelegram });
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

// ─── Escrita: criar lançamento (boleto) ──────────────────────────────────────

// Valida/normaliza o corpo da requisição de criação. Pura (testável).
export function parseCriarLancamentoInput(body = {}) {
  const fornecedor = String(body.fornecedor || '').trim();
  const descricao = String(body.descricao || '').trim();
  const empresa = String(body.empresa || '').trim();
  const valor = Number(body.valor);
  const vencimento = String(body.vencimento || '').trim();
  const contaContabil = body.conta_contabil ?? body.conta_contabil_id;
  const numeroBoleto = String(body.numero_boleto || '').trim();
  const banco = String(body.banco || '').trim() || null;

  const errors = [];
  if (!fornecedor) errors.push('fornecedor é obrigatório');
  if (!descricao) errors.push('descrição é obrigatória');
  if (!empresa) errors.push('empresa é obrigatória');
  if (!Number.isFinite(valor) || valor <= 0) errors.push('valor deve ser um número positivo');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(vencimento)) errors.push('vencimento deve estar no formato YYYY-MM-DD');

  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return {
    ok: true,
    data: {
      fornecedor,
      descricao,
      empresa,
      valor: Math.round(valor * 100) / 100,
      vencimento,
      contaContabil: (contaContabil !== undefined && contaContabil !== null && contaContabil !== '') ? String(contaContabil).trim() : null,
      numeroBoleto: numeroBoleto || null,
      banco,
    },
  };
}

// POST /api?route=muse-criar-lancamento
// Corpo JSON: { fornecedor, descricao, empresa, valor, vencimento, conta_contabil?, numero_boleto? }
export async function handleMuseCriarLancamento(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseCriarLancamentoInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    // 1. Empresa: valida contra as existentes (nada de fantasma, nada de padrão).
    const empresa = await resolveEmpresa(d.empresa, sql`uid = ${uid}`);
    if (!empresa) {
      const existentes = await sql`SELECT DISTINCT TRIM(empresa) AS empresa FROM transactions WHERE uid = ${uid} AND deleted_at IS NULL AND empresa IS NOT NULL AND TRIM(empresa) != '' ORDER BY empresa ASC`;
      const lista = existentes.map((r) => r.empresa).filter(Boolean);
      return res.status(400).json({
        error: 'Empresa não reconhecida. Use uma empresa já existente.',
        empresa_informada: d.empresa,
        empresas_existentes: lista,
      });
    }

    // 1b. Fornecedor: OBRIGATÓRIO existir em suppliers (ou apelido confirmado) — PRD Seção 2.1 e 11
    let fornecedorFinal = d.fornecedor;
    const fornMatch = await sql`
      SELECT nome FROM suppliers
      WHERE lower(immutable_unaccent(nome)) = lower(immutable_unaccent(${d.fornecedor}))
      LIMIT 1
    `;
    if (fornMatch.length > 0) {
      fornecedorFinal = fornMatch[0].nome;
    } else {
      const apelidoMatch = await sql`
        SELECT fornecedor_canonico FROM fornecedor_apelidos
        WHERE uid = ${uid} AND lower(immutable_unaccent(apelido_original)) = lower(immutable_unaccent(${d.fornecedor}))
        LIMIT 1
      `.catch?.(() => []) || [];
      if (apelidoMatch.length > 0) {
        fornecedorFinal = apelidoMatch[0].fornecedor_canonico;
      } else {
        return res.status(400).json({
          error: 'Fornecedor não cadastrado em Fornecedores. Nunca crie lançamentos com fornecedor inexistente ou abreviado — escolha um fornecedor cadastrado ou peça autorização ao Odair.',
          fornecedor_informado: d.fornecedor,
        });
      }
    }

    // 2. Conta contábil: OBRIGATÓRIA e deve existir em contas_contabeis (PRD Seção 11)
    if (!d.contaContabil) {
      return res.status(400).json({
        error: 'Conta contábil é obrigatória (nunca gravar lançamento sem conta contábil). Consulte muse-contas-contabeis ou pergunte ao Odair.',
      });
    }
    const cc = await resolveContaContabil(d.contaContabil);
    if (!cc) {
      return res.status(400).json({ error: 'Conta contábil não encontrada (informe o código ou o nome exato).', conta_informada: d.contaContabil });
    }
    const contaContabilId = cc.id;

    // 3. Duplicidade: fornecedor + valor + vencimento + (descrição ou nº do boleto).
    //    Inclui a descrição/nº do boleto para endereços diferentes não se bloquearem.
    //    Monta a condição de identidade em JS (evita "IS NULL" sobre parâmetro,
    //    que o Postgres não consegue tipar → erro 42P18).
    const identidadeCond = d.numeroBoleto
      ? sql`numero_boleto = ${d.numeroBoleto}`
      : sql`lower(immutable_unaccent(coalesce(descricao, ''))) = lower(immutable_unaccent(${d.descricao}))`;
    const dupe = await sql`
      SELECT id, fornecedor, descricao, empresa, valor::numeric AS valor,
             status, numero_boleto, TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento
      FROM transactions
      WHERE uid = ${uid} AND deleted_at IS NULL
        AND lower(immutable_unaccent(fornecedor)) = lower(immutable_unaccent(${d.fornecedor}))
        AND ROUND(valor::numeric, 2) = ROUND(${d.valor}::numeric, 2)
        AND vencimento = ${d.vencimento}
        AND ${identidadeCond}
      LIMIT 1
    `;
    if (dupe.length > 0) {
      return res.status(409).json({
        error: 'Já existe um lançamento com o mesmo fornecedor, valor e vencimento.',
        existente: dupe[0],
      });
    }

    // 3b. Trava anti-duplicidade de boleto pendente: quando cria despesa genérica SEM numero_boleto,
    // verifica se já existe boleto PENDENTE do mesmo fornecedor e valor (±20 dias) para obrigar muse-baixar-lancamento.
    if (!d.numeroBoleto && !req.body?.forcar_novo) {
      const pendExist = await sql`
        SELECT id, fornecedor, descricao, empresa, numero_boleto, valor::numeric AS valor,
               TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento
        FROM transactions
        WHERE uid = ${uid} AND deleted_at IS NULL AND status != 'PAGO' AND pagamento IS NULL AND tipo = 'DESPESA'
          AND lower(immutable_unaccent(fornecedor)) = lower(immutable_unaccent(${fornecedorFinal}))
          AND ROUND(valor::numeric, 2) = ROUND(${d.valor}::numeric, 2)
          AND ABS(vencimento - ${d.vencimento}::date) <= 20
        ORDER BY ABS(vencimento - ${d.vencimento}::date) ASC
        LIMIT 5
      `;
      if (pendExist.length > 0) {
        return res.status(409).json({
          error: 'Já existe lançamento PENDENTE com este fornecedor e valor. Use muse-baixar-lancamento no ID existente em vez de criar outro (ou informe numero_boleto / forcar_novo=true se for um boleto diferente).',
          pendentes_existentes: pendExist,
        });
      }
    }

    // 4. Grava (marcando que foi o Muse) e registra auditoria.
    const rows = await sql`
      INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, valor, status, tipo, conta_contabil_id, numero_boleto, banco, created_by)
      VALUES (${uid}, ${fornecedorFinal}, ${d.descricao}, ${empresa}, ${d.vencimento}, ROUND(${d.valor}::numeric, 2), 'PENDENTE', 'DESPESA', ${contaContabilId}, ${d.numeroBoleto}, ${d.banco}, 'muse')
      RETURNING id, fornecedor, descricao, empresa, valor::numeric AS valor, status, tipo, conta_contabil_id, numero_boleto, banco, TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento
    `;
    const criado = rows[0];

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_CREATE', 'transactions', ${String(criado.id)}, NULL, ${JSON.stringify(criado)})
      `;
    } catch (auditErr) {
      console.warn('[muse-criar-lancamento] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(201).json({ ok: true, lancamento: criado });
  } catch (e) {
    console.error('[muse-criar-lancamento] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao criar lançamento.' });
  }
}

// ─── Helpers de confirmação (Muse) ──────────────────────────────────────────

function gerarCodigoConfirmacao() {
  return crypto.randomBytes(8).toString('hex');
}

// Gera hash determinístico (SHA-256) do payload para amarrar confirmação aos dados exatos
export function computePayloadHash(obj) {
  const canonical = (val) => {
    if (val === null || val === undefined) return null;
    if (Array.isArray(val)) return val.map(canonical);
    if (typeof val === 'object') {
      const sorted = {};
      for (const k of Object.keys(val).sort()) sorted[k] = canonical(val[k]);
      return sorted;
    }
    return val;
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical(obj))).digest('hex');
}

function getIdempotencyKey(req) {
  const raw = req?.headers?.['x-idempotency-key'] || req?.body?.idempotency_key || '';
  const clean = String(raw || '').trim().slice(0, 160);
  return clean.length >= 6 ? clean : null;
}

async function checkMuseIdempotency(req, route) {
  const key = getIdempotencyKey(req);
  if (!key) return null;
  try {
    const rows = await sql`
      SELECT status_code, response_body
      FROM muse_idempotency_keys
      WHERE key = ${key} AND route = ${route} AND expira_em > NOW()
      LIMIT 1
    `;
    if (rows.length > 0) return { key, hit: rows[0] };
  } catch (e) {
    console.warn('[muse-idempotency] falha ao consultar chave:', e?.message || e);
  }
  return { key, hit: null };
}

async function saveMuseIdempotency(key, route, uid, statusCode, body) {
  if (!key) return;
  try {
    await sql`
      INSERT INTO muse_idempotency_keys (key, route, uid, status_code, response_body)
      VALUES (${key}, ${route}, ${uid}, ${statusCode}, ${JSON.stringify(body)}::jsonb)
      ON CONFLICT (key) DO NOTHING
    `;
  } catch (e) {
    console.warn('[muse-idempotency] falha ao salvar chave:', e?.message || e);
  }
}

// Resolve nomes dos bancos no servidor (igual ao bot do Telegram)
async function resolveBankNameMuse(rawBank, uid) {
  const clean = String(rawBank || '').trim();
  if (!clean) return null;
  const rows = await sql`SELECT nome FROM banks WHERE uid = ${uid} AND ativo = true ORDER BY nome ASC`;
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const target = norm(clean);
  const exact = rows.find((r) => norm(r.nome) === target);
  if (exact) return exact.nome;
  const partial = rows.filter((r) => norm(r.nome).includes(target) || target.includes(norm(r.nome)));
  if (partial.length === 1) return partial[0].nome;
  return null;
}

async function salvarAcaoPendente(codigo, acao, dadosNovos, dadosAntigos = null, payloadHash = null) {
  await sql`
    INSERT INTO muse_acoes_pendentes (codigo, acao, dados_novos, dados_antigos, payload_hash)
    VALUES (${codigo}, ${acao}, ${JSON.stringify(dadosNovos)}, ${dadosAntigos ? JSON.stringify(dadosAntigos) : null}, ${payloadHash})
  `;
}

async function buscarEConsumirAcaoPendente(codigo, expectedPayloadHash = null) {
  const rows = await sql`
    SELECT id, acao, dados_novos, dados_antigos, confirmado, expira_em, payload_hash
    FROM muse_acoes_pendentes
    WHERE codigo = ${codigo} AND expira_em > NOW() AND confirmado = false
  `;
  if (rows.length === 0) return null;
  const row = rows[0];
  if (expectedPayloadHash && row.payload_hash && row.payload_hash !== expectedPayloadHash) {
    return { mismatch: true, acao: row.acao };
  }
  await sql`UPDATE muse_acoes_pendentes SET confirmado = true WHERE codigo = ${codigo}`;
  return row;
}

// ─── POST /api?route=muse-baixar-lancamento ────────────────────────────────
// Corpo JSON: { id?, fornecedor?, valor?, vencimento?, banco, data_pagamento, juros?, confirmacao?, codigo_confirmacao? }
// Baixa um lançamento em aberto (PENDENTE/VENCIDO), marcando como PAGO.
export function parseBaixaInput(body = {}) {
  const id = body.id && String(body.id).trim() || null;
  const fornecedor = String(body.fornecedor || '').trim() || null;
  const valor = body.valor !== undefined ? Number(body.valor) : null;
  const vencimento = body.vencimento && String(body.vencimento).trim() || null;
  const banco = String(body.banco || '').trim() || null;
  const dataPagamento = body.data_pagamento && String(body.data_pagamento).trim() || null;
  const juros = body.juros !== undefined ? Number(body.juros) : 0;
  const ordemExtrato = body.ordem_extrato !== undefined && body.ordem_extrato !== null && body.ordem_extrato !== ''
    ? Number.parseInt(body.ordem_extrato, 10)
    : null;
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!banco) errors.push('banco é obrigatório');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataPagamento || '')) errors.push('data_pagamento deve estar no formato YYYY-MM-DD');
  if (!id && (!fornecedor || !valor || !vencimento)) errors.push('informe id, ou fornecedor + valor + vencimento para localizar o lançamento');
  if (ordemExtrato !== null && (!Number.isInteger(ordemExtrato) || ordemExtrato < 1)) errors.push('ordem_extrato deve ser um inteiro >= 1');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { id, fornecedor, valor, vencimento, banco, dataPagamento, juros: Number.isFinite(juros) ? juros : 0, ordemExtrato, confirmacao, codigoConfirmacao } };
}

export async function handleMuseBaixaLancamento(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseBaixaInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    // Localiza o lançamento em aberto
    const where = [];
    if (d.id) where.push(sql`id = ${d.id}`);
    else where.push(sql`lower(immutable_unaccent(fornecedor)) = lower(immutable_unaccent(${d.fornecedor})) AND ROUND(valor::numeric, 2) = ROUND(${d.valor}::numeric, 2) AND vencimento = ${d.vencimento}`);
    where.push(sql`deleted_at IS NULL AND status != 'PAGO' AND pagamento IS NULL AND tipo != 'TRANSFERENCIA'`);

    const rows = await sql`
      SELECT id, fornecedor, descricao, empresa, valor::numeric AS valor, status, vencimento
      FROM transactions
      WHERE uid = ${uid} AND ${sql.join(where, sql` AND `)}
      LIMIT 1
    `;
    if (rows.length === 0) return res.status(404).json({ error: 'Lançamento em aberto não encontrado para dar baixa.' });
    const target = rows[0];

    // Se não confirmado, salva ação pendente e pede confirmação
    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(codigo, 'muse-baixa', {
        id: target.id, fornecedor: target.fornecedor, descricao: target.descricao,
        empresa: target.empresa, valor: Number(target.valor), vencimento: String(target.vencimento),
        banco: d.banco, data_pagamento: d.dataPagamento, juros: d.juros
      }, { id: target.id, status: target.status });
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme a baixa antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: { id: target.id, fornecedor: target.fornecedor, valor: Number(target.valor), vencimento: String(target.vencimento), empresa: target.empresa, banco: d.banco, data_pagamento: d.dataPagamento, juros: d.juros }
      });
    }

    // Confirma ação pendente (se vier código)
    if (d.codigoConfirmacao) {
      const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao);
      if (!pendente || pendente.acao !== 'muse-baixa') {
        return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
      }
    }

    // Executa a baixa
    const updated = await sql`
      UPDATE transactions
      SET status = 'PAGO', pagamento = ${d.dataPagamento}, banco = ${d.banco},
          juros = ${d.juros},
          ordem_extrato = COALESCE(${d.ordemExtrato}, ordem_extrato),
          paid_at = NOW(), updated_at = NOW(), updated_by = ${uid}
      WHERE id = ${target.id}
      RETURNING id, fornecedor, descricao, empresa, valor, status, banco, juros, ordem_extrato, TO_CHAR(pagamento, 'DD/MM/YYYY') AS pagamento
    `;

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_BAIXA', 'transactions', ${String(target.id)}, ${JSON.stringify(target)}, ${JSON.stringify(updated[0])})
      `;
    } catch (auditErr) {
      console.warn('[muse-baixar-lancamento] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(200).json({ ok: true, baixado: updated[0] });
  } catch (e) {
    console.error('[muse-baixar-lancamento] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao dar baixa no lançamento.' });
  }
}

// ─── POST /api?route=muse-editar-lancamento ─────────────────────────────────
// Corpo JSON: { id?, fornecedor?, valor_atual?, vencimento?, nova_empresa?, novo_valor?, novo_vencimento?, nova_descricao?, nova_conta_contabil?, numero_boleto?, novo_numero_boleto?, confirmacao?, codigo_confirmacao? }
export function parseEditarInput(body = {}) {
  const id = body.id && String(body.id).trim() || null;
  const fornecedor = String(body.fornecedor || '').trim() || null;
  const valorAtual = body.valor_atual !== undefined ? Number(body.valor_atual) : null;
  const vencimento = body.vencimento && String(body.vencimento).trim() || null;
  const novaEmpresa = String(body.nova_empresa || '').trim() || null;
  const novoValor = body.novo_valor !== undefined ? Number(body.novo_valor) : null;
  const novoVencimento = body.novo_vencimento && String(body.novo_vencimento).trim() || null;
  const novaDescricao = String(body.nova_descricao || '').trim() || null;
  const novaContaContabil = body.nova_conta_contabil || null;
  const rawNumeroBoleto = body.novo_numero_boleto ?? body.numero_boleto ?? body.numero_titulo ?? body.nota_fiscal;
  const novoNumeroBoleto = rawNumeroBoleto !== undefined && rawNumeroBoleto !== null && String(rawNumeroBoleto).trim() !== ''
    ? String(rawNumeroBoleto).trim().slice(0, 120)
    : null;
  const ordemExtrato = body.ordem_extrato !== undefined && body.ordem_extrato !== null && body.ordem_extrato !== ''
    ? Number.parseInt(body.ordem_extrato, 10)
    : null;
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!id && (!fornecedor || !valorAtual || !vencimento)) errors.push('informe id, ou fornecedor + valor_atual + vencimento para localizar');
  if (novoValor !== null && (!Number.isFinite(novoValor) || novoValor <= 0)) errors.push('novo_valor deve ser positivo');
  if (novoVencimento && !/^\d{4}-\d{2}-\d{2}$/.test(novoVencimento)) errors.push('novo_vencimento deve estar no formato YYYY-MM-DD');
  if (ordemExtrato !== null && (!Number.isInteger(ordemExtrato) || ordemExtrato < 1)) errors.push('ordem_extrato deve ser um inteiro >= 1');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { id, fornecedor, valorAtual, vencimento, novaEmpresa, novoValor, novoVencimento, novaDescricao, novaContaContabil, novoNumeroBoleto, ordemExtrato, confirmacao, codigoConfirmacao } };
}

export async function handleMuseEditarLancamento(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseEditarInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    const where = [];
    if (d.id) where.push(sql`id = ${d.id}`);
    else where.push(sql`lower(immutable_unaccent(fornecedor)) = lower(immutable_unaccent(${d.fornecedor})) AND ROUND(valor::numeric, 2) = ROUND(${d.valorAtual}::numeric, 2) AND vencimento = ${d.vencimento}`);
    where.push(sql`deleted_at IS NULL AND tipo != 'TRANSFERENCIA'`);

    const rows = await sql`
      SELECT id, fornecedor, descricao, empresa, valor::numeric AS valor, conta_contabil_id, numero_boleto, TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento
      FROM transactions
      WHERE uid = ${uid} AND ${sql.join(where, sql` AND `)}
      LIMIT 1
    `;
    if (rows.length === 0) return res.status(404).json({ error: 'Lançamento não encontrado para edição.' });
    const target = rows[0];

    // Resolve empresa e conta contábil no servidor
    let empresaFinal = target.empresa;
    if (d.novaEmpresa) {
      const emp = await resolveEmpresa(d.novaEmpresa, sql`uid = ${uid}`);
      if (!emp) return res.status(400).json({ error: 'Empresa não reconhecida.', empresa_informada: d.novaEmpresa });
      empresaFinal = emp;
    }
    let contaContabilId = target.conta_contabil_id;
    if (d.novaContaContabil) {
      const cc = await resolveContaContabil(d.novaContaContabil);
      if (!cc) return res.status(400).json({ error: 'Conta contábil não encontrada.', conta_informada: d.novaContaContabil });
      contaContabilId = cc.id;
    }

    // Monta campos a alterar
    const fields = [];
    if (d.novaEmpresa) fields.push(sql`empresa = ${empresaFinal.slice(0, 80)}`);
    if (d.novoValor !== null) fields.push(sql`valor = ROUND(${d.novoValor}::numeric, 2)`);
    if (d.novoVencimento) fields.push(sql`vencimento = ${d.novoVencimento}`);
    if (d.novaDescricao) fields.push(sql`descricao = ${d.novaDescricao.slice(0, 300)}`);
    if (d.novaContaContabil) fields.push(sql`conta_contabil_id = ${contaContabilId}`);
    if (d.novoNumeroBoleto) fields.push(sql`numero_boleto = ${d.novoNumeroBoleto}`);
    if (d.ordemExtrato !== null) fields.push(sql`ordem_extrato = ${d.ordemExtrato}`);
    if (fields.length === 0) return res.status(400).json({ error: 'Nenhum campo válido informado para edição.' });

    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(codigo, 'muse-editar', {
        id: target.id, empresa: empresaFinal, valor: d.novoValor, vencimento: d.novoVencimento,
        descricao: d.novaDescricao, conta_contabil_id: contaContabilId, numero_boleto: d.novoNumeroBoleto
      }, { id: target.id, empresa: target.empresa, valor: Number(target.valor), vencimento: String(target.vencimento), conta_contabil_id: target.conta_contabil_id, numero_boleto: target.numero_boleto });
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme a edição antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: { id: target.id, fornecedor: target.fornecedor, empresa: target.empresa, valor: Number(target.valor), vencimento: String(target.vencimento), numero_boleto_atual: target.numero_boleto || null, novo_numero_boleto: d.novoNumeroBoleto }
      });
    }

    if (d.codigoConfirmacao) {
      const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao);
      if (!pendente || pendente.acao !== 'muse-editar') {
        return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
      }
    }

    const setClause = fields.reduce((acc, curr, i) => (i === 0 ? curr : sql`${acc}, ${curr}`), sql``);
    const updated = await sql`
      UPDATE transactions
      SET ${setClause}, updated_at = NOW(), updated_by = ${uid}
      WHERE id = ${target.id}
      RETURNING id, fornecedor, descricao, empresa, valor, status, conta_contabil_id, numero_boleto, TO_CHAR(vencimento, 'DD/MM/YYYY') AS vencimento
    `;

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_EDITAR', 'transactions', ${String(target.id)}, ${JSON.stringify(target)}, ${JSON.stringify(updated[0])})
      `;
    } catch (auditErr) {
      console.warn('[muse-editar-lancamento] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(200).json({ ok: true, atualizado: updated[0] });
  } catch (e) {
    console.error('[muse-editar-lancamento] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao editar lançamento.' });
  }
}

// ─── POST /api?route=muse-transferencia-bancos ──────────────────────────────
// Corpo JSON: { banco_origem, banco_destino, valor, data_transferencia, descricao?, confirmacao?, codigo_confirmacao? }
// Cria dois lançamentos tipo TRANSFERENCIA: saida na origem, entrada no destino.
export function parseTransferenciaInput(body = {}) {
  const bancoOrigem = String(body.banco_origem || '').trim() || null;
  const bancoDestino = String(body.banco_destino || '').trim() || null;
  const empresaOrigem = String(body.empresa_origem || '').trim() || null;
  const empresaDestino = String(body.empresa_destino || '').trim() || null;
  const valor = body.valor !== undefined ? Number(body.valor) : null;
  const dataTransferencia = body.data_transferencia && String(body.data_transferencia).trim() || null;
  const descricao = String(body.descricao || 'Transferência entre bancos').trim() || null;
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!bancoOrigem) errors.push('banco_origem é obrigatório');
  if (!bancoDestino) errors.push('banco_destino é obrigatório');
  if (!empresaOrigem) errors.push('empresa_origem é obrigatório');
  if (!empresaDestino) errors.push('empresa_destino é obrigatório');
  if (bancoOrigem === bancoDestino) errors.push('banco_origem e banco_destino devem ser diferentes');
  if (empresaOrigem === empresaDestino) errors.push('empresa_origem e empresa_destino devem ser diferentes');
  if (!Number.isFinite(valor) || valor <= 0) errors.push('valor deve ser um número positivo');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataTransferencia || '')) errors.push('data_transferencia deve estar no formato YYYY-MM-DD');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { bancoOrigem, bancoDestino, empresaOrigem, empresaDestino, valor: Math.round(valor * 100) / 100, dataTransferencia, descricao, confirmacao, codigoConfirmacao } };
}

export async function handleMuseTransferenciaBancos(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseTransferenciaInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    // Resolve nomes dos bancos no servidor (igual ao bot do Telegram)
    const bancoOrigemRes = await resolveBankNameMuse(d.bancoOrigem, uid);
    const bancoDestinoRes = await resolveBankNameMuse(d.bancoDestino, uid);
    if (!bancoOrigemRes) return res.status(400).json({ error: 'Banco de origem não encontrado.', banco_origem: d.bancoOrigem });
    if (!bancoDestinoRes) return res.status(400).json({ error: 'Banco de destino não encontrado.', banco_destino: d.bancoDestino });

    // Resolve empresas de origem e destino no servidor
    const empresaOrigemRes = await resolveEmpresa(d.empresaOrigem, sql`uid = ${uid}`);
    const empresaDestinoRes = await resolveEmpresa(d.empresaDestino, sql`uid = ${uid}`);
    if (!empresaOrigemRes) return res.status(400).json({ error: 'Empresa de origem não encontrada.', empresa_origem: d.empresaOrigem });
    if (!empresaDestinoRes) return res.status(400).json({ error: 'Empresa de destino não encontrada.', empresa_destino: d.empresaDestino });

    const fornecedor = 'Transferência interna';
    const empresaOrigemFinal = empresaOrigemRes;
    const empresaDestinoFinal = empresaDestinoRes;

    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(codigo, 'muse-transferencia', {
        banco_origem: bancoOrigemRes, banco_destino: bancoDestinoRes, empresa_origem: empresaOrigemRes, empresa_destino: empresaDestinoRes, valor: d.valor,
        data_transferencia: d.dataTransferencia, descricao: d.descricao
      }, null);
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme a transferência antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: { banco_origem: bancoOrigemRes, banco_destino: bancoDestinoRes, empresa_origem: empresaOrigemRes, empresa_destino: empresaDestinoRes, valor: d.valor, data_transferencia: d.dataTransferencia, descricao: d.descricao }
      });
    }

    if (d.codigoConfirmacao) {
      const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao);
      if (!pendente || pendente.acao !== 'muse-transferencia') {
        return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
      }
    }

    // Cria os dois lançamentos tipo TRANSFERENCIA (saída na origem, entrada no destino)
    // Saída grava valor negativo para cálculo de saldo correto (negativo = saída)
    const dadosOrigem = {
      uid, fornecedor, descricao: `${d.descricao} - saída para ${bancoDestinoRes}`, empresa: empresaOrigemRes,
      vencimento: d.dataTransferencia, valor: -Math.abs(d.valor), status: 'PAGO', tipo: 'TRANSFERENCIA',
      banco: bancoOrigemRes, pagamento: d.dataTransferencia, conta_contabil_id: null, numero_boleto: null, created_by: 'muse'
    };
    const dadosDestino = {
      uid, fornecedor, descricao: `${d.descricao} - entrada de ${bancoOrigemRes}`, empresa: empresaDestinoRes,
      vencimento: d.dataTransferencia, valor: Math.abs(d.valor), status: 'PAGO', tipo: 'TRANSFERENCIA',
      banco: bancoDestinoRes, pagamento: d.dataTransferencia, conta_contabil_id: null, numero_boleto: null, created_by: 'muse'
    };

    let saida, entrada;
    try {
      const [r1, r2] = await Promise.all([
        sql`INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, valor, status, tipo, banco, pagamento, conta_contabil_id, numero_boleto, created_by, paid_at)
            VALUES (${dadosOrigem.uid}, ${dadosOrigem.fornecedor}, ${dadosOrigem.descricao}, ${dadosOrigem.empresa}, ${dadosOrigem.vencimento}, ROUND(${dadosOrigem.valor}::numeric, 2), ${dadosOrigem.status}, ${dadosOrigem.tipo}, ${dadosOrigem.banco}, ${dadosOrigem.pagamento}, ${dadosOrigem.conta_contabil_id}, ${dadosOrigem.numero_boleto}, ${dadosOrigem.created_by}, NOW())
            RETURNING id, fornecedor, descricao, empresa, valor, status, tipo, banco, TO_CHAR(pagamento, 'DD/MM/YYYY') AS pagamento`,
        sql`INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, valor, status, tipo, banco, pagamento, conta_contabil_id, numero_boleto, created_by, paid_at)
            VALUES (${dadosDestino.uid}, ${dadosDestino.fornecedor}, ${dadosDestino.descricao}, ${dadosDestino.empresa}, ${dadosDestino.vencimento}, ROUND(${dadosDestino.valor}::numeric, 2), ${dadosDestino.status}, ${dadosDestino.tipo}, ${dadosDestino.banco}, ${dadosDestino.pagamento}, ${dadosDestino.conta_contabil_id}, ${dadosDestino.numero_boleto}, ${dadosDestino.created_by}, NOW())
            RETURNING id, fornecedor, descricao, empresa, valor, status, tipo, banco, TO_CHAR(pagamento, 'DD/MM/YYYY') AS pagamento`
      ]);
      saida = r1[0];
      entrada = r2[0];
    } catch (insertErr) {
      console.error('[muse-transferencia-bancos] erro nos INSERTs:', insertErr?.message || insertErr);
      return res.status(500).json({ error: 'Erro ao gravar transferência.', detalhe: insertErr?.message || String(insertErr) });
    }

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_TRANSFERENCIA', 'transactions', ${String(saida[0].id)}, NULL, ${JSON.stringify({ saida: saida[0], entrada: entrada[0] })})
      `;
    } catch (auditErr) {
      console.warn('[muse-transferencia-bancos] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(201).json({ ok: true, transferencia: { saida: saida[0], entrada: entrada[0] } });
  } catch (e) {
    console.error('[muse-transferencia-bancos] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao realizar transferência.', detalhe: e?.message || String(e) });
  }
}

// ─── POST /api?route=muse-criar-receita ─────────────────────────────────────
// Corpo JSON: { fornecedor, descricao, empresa, valor, vencimento, conta_contabil?, numero_boleto?, banco?, data_pagamento?, confirmacao?, codigo_confirmacao? }
export function parseCriarReceitaInput(body = {}) {
  const fornecedor = String(body.fornecedor || '').trim();
  const descricao = String(body.descricao || '').trim();
  const empresa = String(body.empresa || '').trim();
  const valor = Number(body.valor);
  const vencimento = String(body.vencimento || '').trim();
  const contaContabil = body.conta_contabil ?? body.conta_contabil_id;
  const numeroBoleto = String(body.numero_boleto || '').trim() || null;
  const banco = String(body.banco || '').trim() || null;
  const dataPagamento = body.data_pagamento && String(body.data_pagamento).trim() || null;
  const status = String(body.status || 'PENDENTE').toUpperCase();
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!fornecedor) errors.push('fornecedor é obrigatório');
  if (!descricao) errors.push('descrição é obrigatória');
  if (!empresa) errors.push('empresa é obrigatória');
  if (!Number.isFinite(valor) || valor <= 0) errors.push('valor deve ser um número positivo');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(vencimento)) errors.push('vencimento deve estar no formato YYYY-MM-DD');
  if (dataPagamento && !/^\d{4}-\d{2}-\d{2}$/.test(dataPagamento)) errors.push('data_pagamento deve estar no formato YYYY-MM-DD');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { fornecedor, descricao, empresa, valor: Math.round(valor * 100) / 100, vencimento, contaContabil: (contaContabil !== undefined && contaContabil !== null && contaContabil !== '') ? String(contaContabil).trim() : null, numeroBoleto, banco, dataPagamento, status: status === 'PAGO' ? 'PAGO' : 'PENDENTE', confirmacao, codigoConfirmacao } };
}

export async function handleMuseCriarReceita(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseCriarReceitaInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    // Empresa
    const empresa = await resolveEmpresa(d.empresa, sql`uid = ${uid}`);
    if (!empresa) {
      const existentes = await sql`SELECT DISTINCT TRIM(empresa) AS empresa FROM transactions WHERE uid = ${uid} AND deleted_at IS NULL AND empresa IS NOT NULL AND TRIM(empresa) != '' ORDER BY empresa ASC`;
      const lista = existentes.map((r) => r.empresa).filter(Boolean);
      return res.status(400).json({ error: 'Empresa não reconhecida.', empresa_informada: d.empresa, empresas_existentes: lista });
    }

    // Fornecedor: OBRIGATÓRIO existir em suppliers (ou apelido confirmado) — PRD Seção 2.1 e 11
    let fornecedorFinal = d.fornecedor;
    const fornMatch = await sql`
      SELECT nome FROM suppliers
      WHERE lower(immutable_unaccent(nome)) = lower(immutable_unaccent(${d.fornecedor}))
      LIMIT 1
    `;
    if (fornMatch.length > 0) {
      fornecedorFinal = fornMatch[0].nome;
    } else {
      const apelidoMatch = await sql`
        SELECT fornecedor_canonico FROM fornecedor_apelidos
        WHERE uid = ${uid} AND lower(immutable_unaccent(apelido_original)) = lower(immutable_unaccent(${d.fornecedor}))
        LIMIT 1
      `.catch?.(() => []) || [];
      if (apelidoMatch.length > 0) {
        fornecedorFinal = apelidoMatch[0].fornecedor_canonico;
      } else {
        return res.status(400).json({
          error: 'Fornecedor/pagador não cadastrado em Fornecedores. Escolha um cadastrado ou peça autorização ao Odair antes de cadastrar.',
          fornecedor_informado: d.fornecedor,
        });
      }
    }

    // Conta contábil: OBRIGATÓRIA (PRD Seção 11)
    if (!d.contaContabil) {
      return res.status(400).json({
        error: 'Conta contábil é obrigatória para receitas (nunca gravar sem conta contábil).',
      });
    }
    const cc = await resolveContaContabil(d.contaContabil);
    if (!cc) return res.status(400).json({ error: 'Conta contábil não encontrada.', conta_informada: d.contaContabil });
    const contaContabilId = cc.id;

    // Duplicidade por fornecedor + valor + vencimento + descricao
    const identidadeCond = d.numeroBoleto
      ? sql`numero_boleto = ${d.numeroBoleto}`
      : sql`lower(immutable_unaccent(coalesce(descricao, ''))) = lower(immutable_unaccent(${d.descricao}))`;
    const dupe = await sql`
      SELECT id, fornecedor, descricao, empresa, valor::numeric AS valor, status, TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento
      FROM transactions
      WHERE uid = ${uid} AND deleted_at IS NULL
        AND lower(immutable_unaccent(fornecedor)) = lower(immutable_unaccent(${d.fornecedor}))
        AND ROUND(valor::numeric, 2) = ROUND(${d.valor}::numeric, 2)
        AND vencimento = ${d.vencimento}
        AND ${identidadeCond}
      LIMIT 1
    `;
    if (dupe.length > 0) {
      return res.status(409).json({ error: 'Já existe uma receita com o mesmo fornecedor, valor e vencimento.', existente: dupe[0] });
    }

    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(codigo, 'muse-criar-receita', {
        fornecedor: d.fornecedor, descricao: d.descricao, empresa, valor: d.valor, vencimento: d.vencimento,
        conta_contabil_id: contaContabilId, numero_boleto: d.numeroBoleto, data_pagamento: d.dataPagamento, status: d.status
      }, null);
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme a criação da receita antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: { fornecedor: d.fornecedor, descricao: d.descricao, empresa, valor: d.valor, vencimento: d.vencimento, conta_contabil_id: contaContabilId, status: d.status }
      });
    }

    if (d.codigoConfirmacao) {
      const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao);
      if (!pendente || pendente.acao !== 'muse-criar-receita') {
        return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
      }
    }

    const pagamento = d.status === 'PAGO' ? d.dataPagamento || d.vencimento : null;
    const paidAt = d.status === 'PAGO' ? sql`NOW()` : null;

    const rows = await sql`
      INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, pagamento, valor, status, tipo, conta_contabil_id, numero_boleto, banco, created_by, paid_at)
      VALUES (${uid}, ${fornecedorFinal}, ${d.descricao}, ${empresa}, ${d.vencimento}, ${pagamento || null}, ROUND(${d.valor}::numeric, 2), ${d.status}, 'RECEITA', ${contaContabilId}, ${d.numeroBoleto}, ${d.banco}, 'muse', ${paidAt})
      RETURNING id, fornecedor, descricao, empresa, valor, status, tipo, conta_contabil_id, numero_boleto, banco, TO_CHAR(vencimento, 'DD/MM/YYYY') AS vencimento, TO_CHAR(pagamento, 'DD/MM/YYYY') AS pagamento
    `;

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_CREATE_RECEITA', 'transactions', ${String(rows[0].id)}, NULL, ${JSON.stringify(rows[0])})
      `;
    } catch (auditErr) {
      console.warn('[muse-criar-receita] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(201).json({ ok: true, lancamento: rows[0] });
  } catch (e) {
    console.error('[muse-criar-receita] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao criar receita.' });
  }
}

// ─── GET /api?route=muse-banco-extrato ──────────────────────────────────────
// Devolve lançamentos pagos de um banco, na MESMA ordem e MESMA visão da aba Bancos da tela.
// Query params: banco (obrigatório), inicio (opcional, YYYY-MM-DD), fim (opcional, YYYY-MM-DD)
// Ordenação igual à tela: data de exibição (pagamento||vencimento) ASC,
// hora de gravação (paid_at||created_at) ASC, id ASC.
// Agrupa lançamentos por lote_pagamento_id (ex: folha de férias, 13º) em linhas consolidadas,
// igual à tela. Retorna: id, pagamento, fornecedor, descricao, empresa, tipo, valor, banco.
export async function handleMuseBancoExtrato(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const banco = String(req.query.banco || '').trim();
  if (!banco) {
    return res.status(400).json({ error: 'Parâmetro "banco" é obrigatório.' });
  }

  const inicio = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.inicio || '')) ? String(req.query.inicio) : null;
  const fim = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.fim || '')) ? String(req.query.fim) : null;

  try {
    // Resolve nome do banco
    const bancoRes = await resolveBankNameMuse(banco, uid);
    if (!bancoRes) {
      return res.status(400).json({ error: 'Banco não encontrado.', banco_informado: banco });
    }

    // Filtro de data opcional (inicio/fim) — usa data de exibição (pagamento||vencimento)
    let dataFilter = sql``;
    if (inicio) dataFilter = sql`AND COALESCE(t.pagamento, t.vencimento) >= ${inicio}`;
    if (fim) dataFilter = sql`${dataFilter} AND COALESCE(t.pagamento, t.vencimento) <= ${fim}`;

    const rows = await sql`
      SELECT
        t.id,
        TO_CHAR(COALESCE(t.pagamento, t.vencimento), 'YYYY-MM-DD') AS pagamento,
        t.fornecedor,
        t.descricao,
        t.empresa,
        t.tipo,
        t.valor::numeric AS valor,
        t.juros::numeric AS juros,
        t.banco,
        t.ofx_fitid,
        t.ordem_extrato,
        t.conta_contabil_id,
        t.centro_custo_id,
        t.lote_pagamento_id,
        t.lote_pagamento_descricao
      FROM transactions t
      WHERE t.uid = ${uid}
        AND t.deleted_at IS NULL
        AND t.status = 'PAGO'
        AND regexp_replace(upper(coalesce(t.banco, '')), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(coalesce(${bancoRes}, '')), '[^A-Z0-9]', '', 'g')
        ${dataFilter}
      ORDER BY
        COALESCE(t.pagamento, t.vencimento) ASC,
        COALESCE(t.ordem_extrato, 999999) ASC,
        COALESCE(t.paid_at, t.created_at) ASC,
        t.id ASC
    `;

    // Agrupa por lote_pagamento_id (igual à tela)
    const loteGroups = new Map();
    for (const tx of rows) {
      const loteId = tx.lote_pagamento_id ? String(tx.lote_pagamento_id).trim() : '';
      if (!loteId) continue;
      if (!loteGroups.has(loteId)) loteGroups.set(loteId, []);
      loteGroups.get(loteId).push(tx);
    }

    const emittedLotes = new Set();
    const result = [];

    for (const tx of rows) {
      const loteId = tx.lote_pagamento_id ? String(tx.lote_pagamento_id).trim() : '';
      const group = loteId ? loteGroups.get(loteId) : null;

      // Sem lote ou lote com 1 item: linha individual
      if (!loteId || !group || group.length < 2) {
        result.push({
          id: tx.id,
          pagamento: tx.pagamento,
          fornecedor: tx.fornecedor,
          descricao: tx.descricao,
          empresa: tx.empresa,
          tipo: tx.tipo,
          valor: Number(tx.valor) + Number(tx.juros || 0),
          banco: tx.banco,
          ofx_fitid: tx.ofx_fitid || null,
          ordem_extrato: tx.ordem_extrato ?? null,
          conta_contabil_id: tx.conta_contabil_id ?? null,
          centro_custo_id: tx.centro_custo_id ?? null,
        });
        continue;
      }

      // Lote já emitido: pula (já foi consolidado)
      if (emittedLotes.has(loteId)) continue;
      emittedLotes.add(loteId);

      // Consolidar lote: soma valores e juros
      const totalValor = group.reduce((sum, item) => sum + Math.abs(Number(item.valor || 0)) + Number(item.juros || 0), 0);
      const first = group[0];
      const descricao = group.find((it) => it.lote_pagamento_descricao)?.lote_pagamento_descricao || `Pagamento em lote (${group.length} itens)`;

      result.push({
        id: `lote:${loteId}`,
        pagamento: first.pagamento,
        fornecedor: descricao,
        descricao: descricao,
        empresa: first.empresa,
        tipo: group.every((it) => it.tipo === 'RECEITA' || (it.tipo === 'TRANSFERENCIA' && Number(it.valor || 0) > 0)) ? 'RECEITA' : 'DESPESA',
        valor: totalValor,
        banco: first.banco,
        lote: true,
        itens: group.length,
      });
    }

    return res.json({
      ok: true,
      banco: bancoRes,
      inicio: inicio || null,
      fim: fim || null,
      total: result.length,
      lancamentos: result,
    });
  } catch (e) {
    console.error('[muse-banco-extrato] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao consultar extrato do banco.' });
  }
}

// ─── POST /api?route=muse-excluir-lancamento ────────────────────────────────
// Corpo JSON: { id, confirmacao?, codigo_confirmacao? }
// Exclusão lógica: define deleted_at = NOW() e updated_at/updated_by.
// NÃO remove o registro fisicamente.
export function parseExcluirLancamentoInput(body = {}) {
  const id = body.id && String(body.id).trim() || null;
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!id) errors.push('id é obrigatório');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { id, confirmacao, codigoConfirmacao } };
}

export async function handleMuseExcluirLancamento(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseExcluirLancamentoInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    // Busca o lançamento existente (não deletado)
    const rows = await sql`
      SELECT id, fornecedor, descricao, empresa, valor::numeric AS valor, status, tipo, banco, deleted_at
      FROM transactions
      WHERE uid = ${uid} AND id = ${d.id} AND deleted_at IS NULL
      LIMIT 1
    `;
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Lançamento não encontrado ou já foi excluído.' });
    }
    const target = rows[0];

    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(codigo, 'muse-excluir', {
        id: target.id, fornecedor: target.fornecedor, descricao: target.descricao,
        empresa: target.empresa, valor: Number(target.valor), status: target.status,
        tipo: target.tipo
      }, { id: target.id, status: target.status, deleted_at: target.deleted_at });
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme a exclusão antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: { id: target.id, fornecedor: target.fornecedor, descricao: target.descricao, empresa: target.empresa, valor: Number(target.valor), status: target.status }
      });
    }

    if (d.codigoConfirmacao) {
      const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao);
      if (!pendente || pendente.acao !== 'muse-excluir') {
        return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
      }
    }

    // Exclusão lógica: define deleted_at
    const updated = await sql`
      UPDATE transactions
      SET deleted_at = NOW(), updated_at = NOW(), updated_by = ${uid}
      WHERE id = ${target.id} AND deleted_at IS NULL
      RETURNING id, fornecedor, descricao, empresa, valor, status, tipo, deleted_at
    `;

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_EXCLUIR', 'transactions', ${String(target.id)}, ${JSON.stringify(target)}, ${JSON.stringify(updated[0])})
      `;
    } catch (auditErr) {
      console.warn('[muse-excluir-lancamento] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(200).json({ ok: true, excluido: updated[0] });
  } catch (e) {
    console.error('[muse-excluir-lancamento] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao excluir lançamento.', detalhe: e?.message || String(e) });
  }
}

// ─── POST /api?route=muse-criar-fornecedor ──────────────────────────────────
// Corpo JSON: { nome, cnpj?, email?, telefone?, confirmacao?, codigo_confirmacao? }
// Cadastra novo fornecedor com confirmação obrigatória em 2 etapas e auditoria.
export function parseCriarFornecedorInput(body = {}) {
  const nome = String(body.nome || '').trim().slice(0, 200);
  const cnpjRaw = body.cnpj !== undefined && body.cnpj !== null ? String(body.cnpj).trim().slice(0, 32) : '';
  const cnpj = cnpjRaw || null;
  const email = body.email ? String(body.email).trim().slice(0, 160) : null;
  const telefone = body.telefone ? String(body.telefone).trim().slice(0, 40) : null;
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!nome || nome.length < 2) errors.push('nome é obrigatório (mínimo 2 caracteres)');
  if (cnpj) {
    const digits = cnpj.replace(/\D/g, '');
    if (digits.length !== 11 && digits.length !== 14) {
      errors.push('cnpj/cpf inválido (deve conter 11 ou 14 dígitos)');
    }
  }
  if (confirmacao && !codigoConfirmacao) {
    errors.push('codigo_confirmacao é obrigatório quando confirmacao=true');
  }
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { nome, cnpj, email, telefone, confirmacao, codigoConfirmacao } };
}

export async function handleMuseCriarFornecedor(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseCriarFornecedorInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    // 1. Verifica duplicidade por nome ou CPF/CNPJ
    const docDigits = d.cnpj ? d.cnpj.replace(/\D/g, '') : '';
    const existente = docDigits
      ? await sql`
          SELECT id, nome, cnpj, email, telefone
          FROM suppliers
          WHERE lower(immutable_unaccent(nome)) = lower(immutable_unaccent(${d.nome}))
             OR regexp_replace(coalesce(cnpj, ''), '\D', '', 'g') = ${docDigits}
          LIMIT 1
        `
      : await sql`
          SELECT id, nome, cnpj, email, telefone
          FROM suppliers
          WHERE lower(immutable_unaccent(nome)) = lower(immutable_unaccent(${d.nome}))
          LIMIT 1
        `;

    if (existente.length > 0) {
      return res.status(409).json({
        error: 'Fornecedor já cadastrado.',
        existente: existente[0],
      });
    }

    // 2. Confirmação em 2 etapas (etapa 1: gera código pendente amarrado ao hash exato do payload)
    const payloadHash = computePayloadHash({
      nome: d.nome.toUpperCase(),
      cnpj: docDigits || null,
      email: d.email,
      telefone: d.telefone,
    });
    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(
        codigo,
        'muse-criar-fornecedor',
        { nome: d.nome, cnpj: d.cnpj, email: d.email, telefone: d.telefone },
        null,
        payloadHash
      );
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme o cadastro do fornecedor antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: { nome: d.nome, cnpj: d.cnpj, email: d.email, telefone: d.telefone },
      });
    }

    // 3. Etapa 2: exige e consome código de confirmação válido com hash idêntico
    const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao, payloadHash);
    if (pendente?.mismatch) {
      return res.status(400).json({ error: 'Os dados enviados na confirmação não conferem com a prévia aprovada. Gere uma nova confirmação.' });
    }
    if (!pendente || pendente.acao !== 'muse-criar-fornecedor') {
      return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
    }

    // 4. Grava fornecedor e registra auditoria
    const rows = await sql`
      INSERT INTO suppliers (uid, nome, cnpj, email, telefone)
      VALUES (${uid}, ${d.nome}, ${d.cnpj}, ${d.email}, ${d.telefone})
      RETURNING id, nome, cnpj, email, telefone, created_at
    `;
    const criado = rows[0];

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_CREATE_FORNECEDOR', 'suppliers', ${String(criado.id)}, NULL, ${JSON.stringify(criado)})
      `;
    } catch (auditErr) {
      console.warn('[muse-criar-fornecedor] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(201).json({ ok: true, fornecedor: criado });
  } catch (e) {
    console.error('[muse-criar-fornecedor] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao cadastrar fornecedor.' });
  }
}

// ─── POST /api?route=muse-baixar-lote ───────────────────────────────────────
// Corpo JSON: { ids: string[], banco, data_pagamento, descricao_lote?, valor_esperado_lote?,
//               agrupar_no_extrato?, incluir_ja_pagos?, confirmacao?, codigo_confirmacao? }
// Dá baixa em vários lançamentos de uma vez, agrupando-os em 1 única linha no extrato do banco
// (via lote_pagamento_id), com confirmação obrigatória em 2 etapas e auditoria.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseBaixaLoteInput(body = {}) {
  const rawIds = Array.isArray(body.ids) ? body.ids : [];
  const ids = [...new Set(rawIds.map((x) => String(x || '').trim()).filter((x) => UUID_RE.test(x)))];
  const banco = String(body.banco || '').trim() || null;
  const dataPagamento = String(body.data_pagamento || '').trim() || null;
  const descricaoLote = body.descricao_lote ? String(body.descricao_lote).trim().slice(0, 160) : null;
  const valorEsperadoRaw = body.valor_esperado_lote;
  const hasValorEsperado = valorEsperadoRaw !== undefined && valorEsperadoRaw !== null && valorEsperadoRaw !== '';
  const valorEsperadoLote = hasValorEsperado ? Math.round(Number(valorEsperadoRaw) * 100) / 100 : null;
  const agruparNoExtrato = body.agrupar_no_extrato !== false && body.agrupar_no_extrato !== 'false' && body.agrupar_no_extrato !== '0';
  const incluirJaPagos = body.incluir_ja_pagos === true || body.incluir_ja_pagos === 'true' || body.incluir_ja_pagos === '1';
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (ids.length < 2) errors.push('ids deve conter pelo menos 2 UUIDs válidos');
  if (ids.length > 50) errors.push('ids permite no máximo 50 lançamentos por lote');
  if (!banco) errors.push('banco é obrigatório');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataPagamento || '')) errors.push('data_pagamento deve estar no formato YYYY-MM-DD');
  if (hasValorEsperado && (!Number.isFinite(valorEsperadoLote) || valorEsperadoLote <= 0)) {
    errors.push('valor_esperado_lote deve ser um número positivo');
  }
  if (confirmacao && !codigoConfirmacao) {
    errors.push('codigo_confirmacao é obrigatório quando confirmacao=true');
  }
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return {
    ok: true,
    data: {
      ids,
      banco,
      dataPagamento,
      descricaoLote,
      valorEsperadoLote,
      agruparNoExtrato,
      incluirJaPagos,
      confirmacao,
      codigoConfirmacao,
    },
  };
}

export async function handleMuseBaixaLote(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseBaixaLoteInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    // 1. Resolve banco ativo
    const bancoResolvido = await resolveBankNameMuse(d.banco, uid);
    if (!bancoResolvido) {
      const bancosAtivos = await sql`SELECT nome FROM banks WHERE uid = ${uid} AND ativo = true ORDER BY nome ASC`;
      return res.status(400).json({
        error: 'Banco não encontrado. Use um banco ativo cadastrado.',
        banco_informado: d.banco,
        bancos_ativos: bancosAtivos.map((b) => b.nome),
      });
    }

    // 2. Carrega todos os lançamentos solicitados
    const targets = [];
    const naoEncontrados = [];
    for (const tid of d.ids) {
      const rows = await sql`
        SELECT id, fornecedor, descricao, empresa, tipo, status, banco,
               valor::numeric AS valor,
               TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento,
               TO_CHAR(pagamento, 'YYYY-MM-DD') AS pagamento,
               lote_pagamento_id
        FROM transactions
        WHERE uid = ${uid} AND id = ${tid} AND deleted_at IS NULL AND tipo != 'TRANSFERENCIA'
        LIMIT 1
      `;
      if (rows.length > 0) targets.push(rows[0]);
      else naoEncontrados.push(tid);
    }

    if (naoEncontrados.length > 0) {
      return res.status(404).json({
        error: 'Um ou mais lançamentos não foram encontrados (ou já foram excluídos).',
        ids_nao_encontrados: naoEncontrados,
      });
    }

    // 3. Evita baixar duplicado caso algum já esteja PAGO (a menos que incluir_ja_pagos=true para agrupar no extrato)
    const jaPagos = targets.filter((t) => t.status === 'PAGO' || t.pagamento);
    if (jaPagos.length > 0 && !d.incluirJaPagos) {
      return res.status(409).json({
        error: 'Um ou mais lançamentos já estão marcados como PAGO. Para apenas agrupá-los em 1 linha no extrato sem duplicar, reenvie com incluir_ja_pagos=true.',
        ja_pagos: jaPagos.map((t) => ({
          id: t.id,
          fornecedor: t.fornecedor,
          valor: Number(t.valor),
          status: t.status,
          banco: t.banco,
          pagamento: t.pagamento,
          lote_pagamento_id: t.lote_pagamento_id,
        })),
      });
    }

    // 4. Não mistura RECEITA e DESPESA no mesmo lote
    const tipos = [...new Set(targets.map((t) => t.tipo))];
    if (tipos.length > 1) {
      return res.status(400).json({
        error: 'Não é permitido misturar RECEITA e DESPESA no mesmo lote de pagamento.',
        tipos_encontrados: tipos,
      });
    }

    // 5. Confere soma exata contra valor_esperado_lote (se informado)
    const totalLote = Math.round(targets.reduce((acc, t) => acc + Number(t.valor || 0), 0) * 100) / 100;
    if (d.valorEsperadoLote !== null && Math.abs(totalLote - d.valorEsperadoLote) > 0.01) {
      const diff = Math.round((d.valorEsperadoLote - totalLote) * 100) / 100;
      return res.status(400).json({
        ok: false,
        valor_nao_bate: true,
        error: `Soma dos ${targets.length} lançamentos (R$ ${totalLote.toFixed(2)}) não bate com valor_esperado_lote (R$ ${d.valorEsperadoLote.toFixed(2)}). Diferença: R$ ${diff.toFixed(2)}.`,
        soma_real: totalLote,
        valor_esperado: d.valorEsperadoLote,
        diferenca: diff,
        alvos: targets.map((t) => ({ id: t.id, fornecedor: t.fornecedor, valor: Number(t.valor), vencimento: t.vencimento, status: t.status })),
      });
    }

    const descLote = d.descricaoLote || `Pagamento em lote (${targets.length} itens)`;
    const idem = await checkMuseIdempotency(req, 'muse-baixar-lote');
    if (idem?.hit) return res.status(idem.hit.status_code).json(idem.hit.response_body);

    const payloadHash = computePayloadHash({
      ids: [...targets.map((t) => t.id)].sort(),
      banco: bancoResolvido,
      data_pagamento: d.dataPagamento,
      total_lote: totalLote,
      agrupar_no_extrato: d.agruparNoExtrato,
    });

    // 6. Confirmação em 2 etapas (etapa 1: gera código pendente amarrado ao hash exato)
    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      const resumoAlvo = {
        ids: targets.map((t) => t.id),
        qtd: targets.length,
        total_lote: totalLote,
        banco: bancoResolvido,
        data_pagamento: d.dataPagamento,
        descricao_lote: d.agruparNoExtrato ? descLote : null,
        agrupar_no_extrato: d.agruparNoExtrato,
        incluir_ja_pagos: d.incluirJaPagos,
        itens: targets.map((t) => ({
          id: t.id,
          fornecedor: t.fornecedor,
          descricao: t.descricao,
          empresa: t.empresa,
          valor: Number(t.valor),
          vencimento: t.vencimento,
          status: t.status,
        })),
      };
      await salvarAcaoPendente(
        codigo,
        'muse-baixar-lote',
        resumoAlvo,
        targets.map((t) => ({ id: t.id, status: t.status, banco: t.banco, pagamento: t.pagamento, lote_pagamento_id: t.lote_pagamento_id })),
        payloadHash
      );
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme a baixa em lote antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: resumoAlvo,
      });
    }

    // 7. Etapa 2: exige e consome código de confirmação válido com hash idêntico
    const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao, payloadHash);
    if (pendente?.mismatch) {
      return res.status(400).json({ error: 'Os dados do lote mudaram desde a prévia. Gere uma nova confirmação.' });
    }
    if (!pendente || pendente.acao !== 'muse-baixar-lote') {
      return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
    }

    // 8. Executa baixa agrupada em lote
    const loteId = d.agruparNoExtrato ? crypto.randomUUID() : null;
    const baixados = [];
    for (const t of targets) {
      const upd = await sql`
        UPDATE transactions
        SET status = 'PAGO',
            pagamento = ${d.dataPagamento},
            banco = ${bancoResolvido},
            lote_pagamento_id = ${loteId},
            lote_pagamento_descricao = ${d.agruparNoExtrato ? descLote : null},
            paid_at = COALESCE(paid_at, NOW()),
            updated_at = NOW(),
            updated_by = ${uid}
        WHERE id = ${t.id} AND uid = ${uid} AND deleted_at IS NULL
        RETURNING id, fornecedor, descricao, empresa, valor::numeric AS valor, status, banco,
                  lote_pagamento_id, lote_pagamento_descricao, TO_CHAR(pagamento, 'DD/MM/YYYY') AS pagamento
      `;
      if (upd.length > 0) baixados.push(upd[0]);
    }

    // 9. Registra auditoria
    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (
          ${uid},
          'MUSE_BAIXA_LOTE',
          'transactions',
          ${String(loteId || baixados[0]?.id || 'lote')},
          ${JSON.stringify(targets)},
          ${JSON.stringify({
            lote_pagamento_id: loteId,
            descricao_lote: d.agruparNoExtrato ? descLote : null,
            total_lote: totalLote,
            banco: bancoResolvido,
            data_pagamento: d.dataPagamento,
            qtd: baixados.length,
            ids: baixados.map((b) => b.id),
          })}
        )
      `;
    } catch (auditErr) {
      console.warn('[muse-baixar-lote] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    const responsePayload = {
      ok: true,
      lote_pagamento_id: loteId,
      descricao_lote: d.agruparNoExtrato ? descLote : null,
      banco: bancoResolvido,
      data_pagamento: d.dataPagamento,
      total_lote: totalLote,
      qtd: baixados.length,
      baixados,
    };
    await saveMuseIdempotency(idem?.key, 'muse-baixar-lote', uid, 200, responsePayload);
    return res.status(200).json(responsePayload);
  } catch (e) {
    if (String(e?.message || '').includes('PERIODO_FECHADO')) {
      return res.status(409).json({ error: e.message });
    }
    console.error('[muse-baixar-lote] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao dar baixa em lote.' });
  }
}

// ─── POST /api?route=muse-estornar-baixa ────────────────────────────────────
// Corpo JSON: { id, motivo, confirmacao?, codigo_confirmacao?, idempotency_key? }
// Estorna um lançamento PAGO de volta para PENDENTE, exigindo motivo, confirmação travada e auditoria.
export function parseEstornarBaixaInput(body = {}) {
  const id = String(body.id || '').trim();
  const motivo = String(body.motivo || '').trim().slice(0, 240);
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!UUID_RE.test(id)) errors.push('id deve ser um UUID válido');
  if (!motivo || motivo.length < 3) errors.push('motivo é obrigatório (mínimo 3 caracteres)');
  if (confirmacao && !codigoConfirmacao) errors.push('codigo_confirmacao é obrigatório quando confirmacao=true');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { id, motivo, confirmacao, codigoConfirmacao } };
}

export async function handleMuseEstornarBaixa(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseEstornarBaixaInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    const idem = await checkMuseIdempotency(req, 'muse-estornar-baixa');
    if (idem?.hit) return res.status(idem.hit.status_code).json(idem.hit.response_body);

    const rows = await sql`
      SELECT id, fornecedor, descricao, empresa, tipo, status, banco,
             valor::numeric AS valor, juros::numeric AS juros,
             TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento,
             TO_CHAR(pagamento, 'YYYY-MM-DD') AS pagamento,
             lote_pagamento_id
      FROM transactions
      WHERE uid = ${uid} AND id = ${d.id} AND deleted_at IS NULL AND tipo != 'TRANSFERENCIA'
      LIMIT 1
    `;
    if (rows.length === 0) return res.status(404).json({ error: 'Lançamento não encontrado.' });
    const target = rows[0];
    if (target.status !== 'PAGO') {
      return res.status(409).json({ error: `Este lançamento não está PAGO (status atual: ${target.status}).` });
    }

    const payloadHash = computePayloadHash({ id: target.id, valor: Number(target.valor), banco: target.banco, pagamento: target.pagamento });
    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(
        codigo,
        'muse-estornar-baixa',
        { id: target.id, motivo: d.motivo },
        target,
        payloadHash
      );
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: 'Confirme o estorno antes de gravar. Reenvie com confirmacao=true e codigo_confirmacao.',
        codigo_confirmacao: codigo,
        alvo: { ...target, valor: Number(target.valor), motivo: d.motivo },
      });
    }

    const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao, payloadHash);
    if (pendente?.mismatch) {
      return res.status(400).json({ error: 'Os dados do lançamento mudaram desde a prévia. Gere uma nova confirmação.' });
    }
    if (!pendente || pendente.acao !== 'muse-estornar-baixa') {
      return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
    }

    const updated = await sql`
      UPDATE transactions
      SET status = 'PENDENTE',
          pagamento = NULL,
          banco = NULL,
          paid_at = NULL,
          lote_pagamento_id = NULL,
          lote_pagamento_descricao = NULL,
          ofx_fitid = NULL,
          ordem_extrato = NULL,
          conciliado_ofx = false,
          updated_at = NOW(),
          updated_by = ${uid}
      WHERE id = ${target.id} AND uid = ${uid} AND deleted_at IS NULL AND status = 'PAGO'
      RETURNING id, fornecedor, descricao, empresa, valor::numeric AS valor, status, TO_CHAR(vencimento, 'DD/MM/YYYY') AS vencimento
    `;

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_ESTORNO', 'transactions', ${String(target.id)}, ${JSON.stringify(target)}, ${JSON.stringify({ ...updated[0], motivo: d.motivo })})
      `;
    } catch (auditErr) {
      console.warn('[muse-estornar-baixa] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    const resp = { ok: true, estornado: updated[0], motivo: d.motivo };
    await saveMuseIdempotency(idem?.key, 'muse-estornar-baixa', uid, 200, resp);
    return res.status(200).json(resp);
  } catch (e) {
    if (String(e?.message || '').includes('PERIODO_FECHADO')) {
      return res.status(409).json({ error: e.message });
    }
    console.error('[muse-estornar-baixa] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao estornar baixa.' });
  }
}

// ─── Helper compartilhado: calcula saldo do banco até uma data de corte ──────
async function calcularSaldoBancoAte(uid, bancoNome, dataCorte = null) {
  const bankNorm = String(bancoNome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const bRows = await sql`
    SELECT id, nome, COALESCE(saldo, 0)::numeric AS saldo_inicial, COALESCE(limite, 0)::numeric AS limite
    FROM banks
    WHERE uid = ${uid} AND REGEXP_REPLACE(UPPER(COALESCE(nome, '')), '[^A-Z0-9]', '', 'g') = ${bankNorm}
    LIMIT 1
  `;
  if (bRows.length === 0) return null;
  const b = bRows[0];
  const dateFilter = dataCorte ? sql`AND COALESCE(t.pagamento, t.vencimento) <= ${dataCorte}` : sql``;
  const movRows = await sql`
    SELECT COALESCE(SUM(
      CASE
        WHEN t.valor = 'NaN'::numeric THEN 0
        WHEN t.tipo = 'RECEITA' THEN (t.valor + COALESCE(t.juros, 0))
        WHEN t.tipo = 'DESPESA' THEN -(t.valor + COALESCE(t.juros, 0))
        WHEN t.tipo = 'TRANSFERENCIA' THEN t.valor
        ELSE -(t.valor + COALESCE(t.juros, 0))
      END
    ), 0)::numeric AS mov_paga,
    COUNT(*)::int AS qtd_pagos
    FROM transactions t
    WHERE t.uid = ${uid}
      AND t.deleted_at IS NULL
      AND t.status = 'PAGO'
      AND REGEXP_REPLACE(UPPER(COALESCE(t.banco, '')), '[^A-Z0-9]', '', 'g') = ${bankNorm}
      ${dateFilter}
  `;
  const saldoInicial = Number(b.saldo_inicial || 0);
  const movPaga = Number(movRows[0]?.mov_paga || 0);
  return {
    banco_id: b.id,
    banco_nome: b.nome,
    banco_norm: bankNorm,
    saldo_inicial: saldoInicial,
    movimentacao_paga: Math.round(movPaga * 100) / 100,
    saldo_sistema: Math.round((saldoInicial + movPaga) * 100) / 100,
    limite: Number(b.limite || 0),
    qtd_pagos: Number(movRows[0]?.qtd_pagos || 0),
  };
}

// ─── POST /api?route=muse-auditar-saldo ─────────────────────────────────────
// Corpo JSON: { banco, saldo_banco?, data_corte? }
// Audita o saldo do banco dia a dia sem alterar nada (nunca lança ajuste silencioso).
export function parseAuditarSaldoInput(body = {}) {
  const banco = String(body.banco || '').trim() || null;
  const dataCorte = body.data_corte ? String(body.data_corte).trim() : null;
  const hasSaldoBanco = body.saldo_banco !== undefined && body.saldo_banco !== null && body.saldo_banco !== '';
  const saldoBanco = hasSaldoBanco ? Math.round(Number(body.saldo_banco) * 100) / 100 : null;

  const errors = [];
  if (!banco) errors.push('banco é obrigatório');
  if (dataCorte && !/^\d{4}-\d{2}-\d{2}$/.test(dataCorte)) errors.push('data_corte deve estar no formato YYYY-MM-DD');
  if (hasSaldoBanco && !Number.isFinite(saldoBanco)) errors.push('saldo_banco deve ser um número válido');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { banco, dataCorte, saldoBanco } };
}

export async function handleMuseAuditarSaldo(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseAuditarSaldoInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    const bancoResolvido = await resolveBankNameMuse(d.banco, uid);
    if (!bancoResolvido) return res.status(400).json({ error: 'Banco não encontrado.', banco_informado: d.banco });

    const calc = await calcularSaldoBancoAte(uid, bancoResolvido, d.dataCorte);
    if (!calc) return res.status(404).json({ error: 'Conta bancária não encontrada.' });

    const dateFilter = d.dataCorte ? sql`AND COALESCE(pagamento, vencimento) <= ${d.dataCorte}` : sql``;
    const [diario, semConta, fechamentoAtivo] = await Promise.all([
      sql`
        SELECT
          TO_CHAR(COALESCE(pagamento, vencimento), 'YYYY-MM-DD') AS data,
          ROUND(SUM(CASE
            WHEN tipo = 'RECEITA' THEN (valor + COALESCE(juros, 0))
            WHEN tipo = 'DESPESA' THEN -(valor + COALESCE(juros, 0))
            WHEN tipo = 'TRANSFERENCIA' THEN valor
            ELSE -(valor + COALESCE(juros, 0))
          END)::numeric, 2) AS liquido_dia,
          COUNT(*)::int AS qtd
        FROM transactions
        WHERE uid = ${uid} AND deleted_at IS NULL AND status = 'PAGO'
          AND REGEXP_REPLACE(UPPER(COALESCE(banco, '')), '[^A-Z0-9]', '', 'g') = ${calc.banco_norm}
          ${dateFilter}
        GROUP BY 1
        ORDER BY 1 DESC
        LIMIT 31
      `,
      sql`
        SELECT COUNT(*)::int AS qtd
        FROM transactions
        WHERE uid = ${uid} AND deleted_at IS NULL AND status = 'PAGO' AND tipo != 'TRANSFERENCIA'
          AND conta_contabil_id IS NULL
          AND REGEXP_REPLACE(UPPER(COALESCE(banco, '')), '[^A-Z0-9]', '', 'g') = ${calc.banco_norm}
          ${dateFilter}
      `,
      sql`
        SELECT id, TO_CHAR(data_corte, 'YYYY-MM-DD') AS data_corte, saldo_banco::numeric, saldo_sistema::numeric, diferenca::numeric, fechado_por, fechado_em
        FROM fechamentos_bancarios
        WHERE banco_norm = ${calc.banco_norm} AND status = 'FECHADO'
        ORDER BY data_corte DESC
        LIMIT 1
      `,
    ]);

    const diferenca = d.saldoBanco !== null
      ? Math.round((d.saldoBanco - calc.saldo_sistema) * 100) / 100
      : null;

    return res.status(200).json({
      ok: true,
      banco: calc.banco_nome,
      data_referencia: d.dataCorte || new Date().toISOString().slice(0, 10),
      saldo_sistema: calc.saldo_sistema,
      saldo_banco_informado: d.saldoBanco,
      diferenca,
      bateu: diferenca !== null ? Math.abs(diferenca) <= 0.01 : null,
      qtd_lancamentos_pagos: calc.qtd_pagos,
      sem_conta_contabil: Number(semConta[0]?.qtd || 0),
      fechamento_ativo: fechamentoAtivo[0] || null,
      movimentacao_diaria: diario.reverse(),
    });
  } catch (e) {
    console.error('[muse-auditar-saldo] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao auditar saldo do banco.' });
  }
}

// ─── POST /api?route=muse-fechar-banco ──────────────────────────────────────
// Corpo JSON: { banco, data_corte, saldo_banco, observacao?, confirmacao?, codigo_confirmacao? }
// Fecha o banco até data_corte com trava real no Postgres (bloqueia retroativos em Site, Muse e Telegram).
export function parseFecharBancoInput(body = {}) {
  const banco = String(body.banco || '').trim() || null;
  const dataCorte = String(body.data_corte || '').trim() || null;
  const saldoBanco = body.saldo_banco !== undefined && body.saldo_banco !== null && body.saldo_banco !== ''
    ? Math.round(Number(body.saldo_banco) * 100) / 100
    : null;
  const observacao = body.observacao ? String(body.observacao).trim().slice(0, 300) : null;
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!banco) errors.push('banco é obrigatório');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataCorte || '')) errors.push('data_corte deve estar no formato YYYY-MM-DD');
  if (saldoBanco === null || !Number.isFinite(saldoBanco)) errors.push('saldo_banco é obrigatório (número)');
  if (confirmacao && !codigoConfirmacao) errors.push('codigo_confirmacao é obrigatório quando confirmacao=true');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { banco, dataCorte, saldoBanco, observacao, confirmacao, codigoConfirmacao } };
}

export async function handleMuseFecharBanco(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseFecharBancoInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    const bancoResolvido = await resolveBankNameMuse(d.banco, uid);
    if (!bancoResolvido) return res.status(400).json({ error: 'Banco não encontrado.', banco_informado: d.banco });

    const calc = await calcularSaldoBancoAte(uid, bancoResolvido, d.dataCorte);
    if (!calc) return res.status(404).json({ error: 'Conta bancária não encontrada.' });

    const diferenca = Math.round((d.saldoBanco - calc.saldo_sistema) * 100) / 100;
    const payloadHash = computePayloadHash({
      banco: calc.banco_nome,
      data_corte: d.dataCorte,
      saldo_banco: d.saldoBanco,
      saldo_sistema: calc.saldo_sistema,
    });

    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      const alvo = {
        banco: calc.banco_nome,
        data_corte: d.dataCorte,
        saldo_banco: d.saldoBanco,
        saldo_sistema: calc.saldo_sistema,
        diferenca,
        observacao: d.observacao,
      };
      await salvarAcaoPendente(codigo, 'muse-fechar-banco', alvo, null, payloadHash);
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: Math.abs(diferenca) > 0.01
          ? `Atenção: há diferença de R$ ${diferenca.toFixed(2)} entre o banco e o sistema. Confirme apenas se deseja fechar assim mesmo.`
          : 'Saldo conferido no centavo! Confirme o fechamento para travar alterações retroativas neste banco.',
        codigo_confirmacao: codigo,
        alvo,
      });
    }

    const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao, payloadHash);
    if (pendente?.mismatch) {
      return res.status(400).json({ error: 'O saldo ou a data mudaram desde a prévia. Gere uma nova confirmação.' });
    }
    if (!pendente || pendente.acao !== 'muse-fechar-banco') {
      return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
    }

    const ins = await sql`
      INSERT INTO fechamentos_bancarios (uid, banco_nome, banco_norm, data_corte, saldo_banco, saldo_sistema, diferenca, status, fechado_por, observacao)
      VALUES (${uid}, ${calc.banco_nome}, ${calc.banco_norm}, ${d.dataCorte}, ${d.saldoBanco}, ${calc.saldo_sistema}, ${diferenca}, 'FECHADO', ${req.isMuseAuth ? 'muse' : uid}, ${d.observacao})
      RETURNING id, banco_nome, TO_CHAR(data_corte, 'YYYY-MM-DD') AS data_corte, saldo_banco::numeric, saldo_sistema::numeric, diferenca::numeric, status, fechado_por, fechado_em
    `;

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_novos)
        VALUES (${uid}, 'MUSE_FECHAR_BANCO', 'fechamentos_bancarios', ${String(ins[0].id)}, ${JSON.stringify(ins[0])})
      `;
    } catch (auditErr) {
      console.warn('[muse-fechar-banco] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(201).json({ ok: true, fechamento: ins[0] });
  } catch (e) {
    console.error('[muse-fechar-banco] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao fechar período bancário.' });
  }
}

// ─── POST /api?route=muse-reabrir-banco ─────────────────────────────────────
// Corpo JSON: { banco, motivo, confirmacao?, codigo_confirmacao? }
// Reabre o fechamento ativo de um banco, exigindo motivo e auditoria.
export function parseReabrirBancoInput(body = {}) {
  const banco = String(body.banco || '').trim() || null;
  const motivo = String(body.motivo || '').trim().slice(0, 300);
  const confirmacao = body.confirmacao === true || body.confirmacao === 'true' || body.confirmacao === '1';
  const codigoConfirmacao = String(body.codigo_confirmacao || '').trim() || null;

  const errors = [];
  if (!banco) errors.push('banco é obrigatório');
  if (!motivo || motivo.length < 5) errors.push('motivo é obrigatório (mínimo 5 caracteres)');
  if (confirmacao && !codigoConfirmacao) errors.push('codigo_confirmacao é obrigatório quando confirmacao=true');
  if (errors.length > 0) return { ok: false, error: errors.join('; ') };

  return { ok: true, data: { banco, motivo, confirmacao, codigoConfirmacao } };
}

export async function handleMuseReabrirBanco(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const parsed = parseReabrirBancoInput(req.body || {});
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const d = parsed.data;

  try {
    const bancoResolvido = await resolveBankNameMuse(d.banco, uid);
    if (!bancoResolvido) return res.status(400).json({ error: 'Banco não encontrado.', banco_informado: d.banco });
    const bankNorm = bancoResolvido.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');

    const ativos = await sql`
      SELECT id, banco_nome, TO_CHAR(data_corte, 'YYYY-MM-DD') AS data_corte, saldo_banco::numeric, status
      FROM fechamentos_bancarios
      WHERE banco_norm = ${bankNorm} AND status = 'FECHADO'
      ORDER BY data_corte DESC
    `;
    if (ativos.length === 0) {
      return res.status(404).json({ error: `O banco ${bancoResolvido} não possui período fechado ativo.` });
    }

    const payloadHash = computePayloadHash({ banco: bancoResolvido, ids: ativos.map((a) => a.id), motivo: d.motivo });
    if (!d.confirmacao) {
      const codigo = gerarCodigoConfirmacao();
      await salvarAcaoPendente(codigo, 'muse-reabrir-banco', { banco: bancoResolvido, motivo: d.motivo, fechamentos: ativos }, ativos, payloadHash);
      return res.status(200).json({
        ok: false,
        bloqueado_por_guarda: true,
        mensagem: `Confirme a reabertura do banco ${bancoResolvido} (fechado até ${ativos[0].data_corte}). Reenvie com confirmacao=true e codigo_confirmacao.`,
        codigo_confirmacao: codigo,
        alvo: { banco: bancoResolvido, fechado_ate: ativos[0].data_corte, motivo: d.motivo },
      });
    }

    const pendente = await buscarEConsumirAcaoPendente(d.codigoConfirmacao, payloadHash);
    if (pendente?.mismatch) {
      return res.status(400).json({ error: 'Os dados de reabertura mudaram desde a prévia. Gere uma nova confirmação.' });
    }
    if (!pendente || pendente.acao !== 'muse-reabrir-banco') {
      return res.status(400).json({ error: 'Código de confirmação inválido ou expirado.' });
    }

    const upd = await sql`
      UPDATE fechamentos_bancarios
      SET status = 'REABERTO',
          reaberto_por = ${req.isMuseAuth ? 'muse' : uid},
          reaberto_em = NOW(),
          motivo_reabertura = ${d.motivo}
      WHERE banco_norm = ${bankNorm} AND status = 'FECHADO'
      RETURNING id, banco_nome, TO_CHAR(data_corte, 'YYYY-MM-DD') AS data_corte, status, reaberto_por, reaberto_em, motivo_reabertura
    `;

    try {
      await sql`
        INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
        VALUES (${uid}, 'MUSE_REABRIR_BANCO', 'fechamentos_bancarios', ${String(upd[0]?.id || bankNorm)}, ${JSON.stringify(ativos)}, ${JSON.stringify(upd)})
      `;
    } catch (auditErr) {
      console.warn('[muse-reabrir-banco] falha ao registrar auditoria:', auditErr?.message || auditErr);
    }

    return res.status(200).json({ ok: true, reabertos: upd });
  } catch (e) {
    console.error('[muse-reabrir-banco] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao reabrir período bancário.' });
  }
}

// ─── GET /api?route=muse-dre (Fase 4 — Paridade gerencial do Muse) ──────────
// Query: ano?, mes?, empresa?, regime? (caixa|competencia, default caixa)
export async function handleMuseDre(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const now = new Date();
  const ano = Number.parseInt(req.query?.ano, 10) || now.getFullYear();
  const mes = req.query?.mes ? Number.parseInt(req.query.mes, 10) : null;
  const empresa = String(req.query?.empresa || '').trim() || null;
  const regime = String(req.query?.regime || 'caixa').toLowerCase() === 'competencia' ? 'competencia' : 'caixa';

  if (ano < 2020 || ano > 2100) return res.status(400).json({ error: 'ano inválido.' });
  if (mes !== null && (mes < 1 || mes > 12)) return res.status(400).json({ error: 'mes inválido (1..12).' });

  const dtInicio = mes ? `${ano}-${String(mes).padStart(2, '0')}-01` : `${ano}-01-01`;
  const lastDay = mes ? new Date(ano, mes, 0).getDate() : 31;
  const dtFim = mes ? `${ano}-${String(mes).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}` : `${ano}-12-31`;

  try {
    let where = sql`t.uid = ${uid} AND t.deleted_at IS NULL AND t.tipo != 'TRANSFERENCIA'`;
    if (regime === 'caixa') {
      where = sql`${where} AND t.status = 'PAGO' AND COALESCE(t.pagamento, t.vencimento) >= ${dtInicio} AND COALESCE(t.pagamento, t.vencimento) <= ${dtFim}`;
    } else {
      where = sql`${where} AND t.vencimento >= ${dtInicio} AND t.vencimento <= ${dtFim}`;
    }
    if (empresa) where = sql`${where} AND t.empresa = ${empresa}`;

    const rows = await sql`
      SELECT
        t.tipo,
        COALESCE(c.codigo, 'SEM') AS codigo,
        COALESCE(c.nome, 'Sem Conta Contábil') AS conta_nome,
        ROUND(SUM(t.valor + COALESCE(t.juros, 0))::numeric, 2) AS total,
        COUNT(*)::int AS qtd
      FROM transactions t
      LEFT JOIN contas_contabeis c ON c.id = t.conta_contabil_id
      WHERE ${where}
      GROUP BY 1, 2, 3
      ORDER BY t.tipo DESC, total DESC
    `;

    const receitas = rows.filter((r) => r.tipo === 'RECEITA');
    const despesas = rows.filter((r) => r.tipo !== 'RECEITA');
    const totalReceitas = Math.round(receitas.reduce((a, b) => a + Number(b.total || 0), 0) * 100) / 100;
    const totalDespesas = Math.round(despesas.reduce((a, b) => a + Number(b.total || 0), 0) * 100) / 100;

    return res.json({
      ok: true,
      regime,
      periodo: { ano, mes, inicio: dtInicio, fim: dtFim },
      empresa: empresa || 'TODAS',
      data_referencia: new Date().toISOString().slice(0, 10),
      resumo: {
        total_receitas: totalReceitas,
        total_despesas: totalDespesas,
        resultado: Math.round((totalReceitas - totalDespesas) * 100) / 100,
      },
      receitas,
      despesas,
    });
  } catch (e) {
    console.error('[muse-dre] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao calcular DRE.' });
  }
}

// ─── GET /api?route=muse-projecao-caixa (Fase 4 — Paridade gerencial do Muse) ─
// Query: dias? (7..90, default 30), empresa?
export async function handleMuseProjecaoCaixa(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const dias = Math.min(90, Math.max(7, Number.parseInt(req.query?.dias, 10) || 30));
  const empresa = String(req.query?.empresa || '').trim() || null;

  try {
    const hoje = new Date();
    const dtHoje = hoje.toISOString().slice(0, 10);
    const dtFim = new Date(hoje.getTime() + dias * 86_400_000).toISOString().slice(0, 10);

    const [saldosRows, abertosRows] = await Promise.all([
      sql`
        SELECT b.nome, COALESCE(b.limite, 0)::numeric AS limite,
          ROUND((COALESCE(b.saldo, 0) + COALESCE((
            SELECT SUM(CASE
              WHEN t.tipo = 'RECEITA' THEN (t.valor + COALESCE(t.juros, 0))
              WHEN t.tipo = 'DESPESA' THEN -(t.valor + COALESCE(t.juros, 0))
              WHEN t.tipo = 'TRANSFERENCIA' THEN t.valor
              ELSE -(t.valor + COALESCE(t.juros, 0))
            END)
            FROM transactions t
            WHERE t.uid = b.uid AND t.deleted_at IS NULL AND t.status = 'PAGO'
              AND REGEXP_REPLACE(UPPER(COALESCE(t.banco, '')), '[^A-Z0-9]', '', 'g') = REGEXP_REPLACE(UPPER(COALESCE(b.nome, '')), '[^A-Z0-9]', '', 'g')
          ), 0))::numeric, 2) AS saldo_atual
        FROM banks b
        WHERE b.uid = ${uid} AND b.ativo = true
        ORDER BY b.nome ASC
      `,
      empresa
        ? sql`
            SELECT tipo, ROUND(SUM(valor)::numeric, 2) AS total, COUNT(*)::int AS qtd
            FROM transactions
            WHERE uid = ${uid} AND deleted_at IS NULL AND status != 'PAGO' AND pagamento IS NULL
              AND tipo != 'TRANSFERENCIA' AND empresa = ${empresa}
              AND vencimento >= ${dtHoje} AND vencimento <= ${dtFim}
            GROUP BY tipo
          `
        : sql`
            SELECT tipo, ROUND(SUM(valor)::numeric, 2) AS total, COUNT(*)::int AS qtd
            FROM transactions
            WHERE uid = ${uid} AND deleted_at IS NULL AND status != 'PAGO' AND pagamento IS NULL
              AND tipo != 'TRANSFERENCIA'
              AND vencimento >= ${dtHoje} AND vencimento <= ${dtFim}
            GROUP BY tipo
          `,
    ]);

    const saldoAtualTotal = Math.round(saldosRows.reduce((a, b) => a + Number(b.saldo_atual || 0), 0) * 100) / 100;
    const receitasPrevistas = Number(abertosRows.find((r) => r.tipo === 'RECEITA')?.total || 0);
    const despesasPrevistas = Number(abertosRows.find((r) => r.tipo === 'DESPESA')?.total || 0);
    const saldoProjetado = Math.round((saldoAtualTotal + receitasPrevistas - despesasPrevistas) * 100) / 100;

    return res.json({
      ok: true,
      data_referencia: dtHoje,
      horizonte_dias: dias,
      ate_data: dtFim,
      empresa: empresa || 'TODAS',
      saldo_atual_consolidado: saldoAtualTotal,
      receitas_previstas: receitasPrevistas,
      despesas_previstas: despesasPrevistas,
      saldo_projetado: saldoProjetado,
      bancos_considerados: saldosRows.map((b) => ({
        nome: b.nome,
        saldo_atual: Number(b.saldo_atual || 0),
        limite: Number(b.limite || 0),
      })),
    });
  } catch (e) {
    console.error('[muse-projecao-caixa] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao calcular projeção de caixa.' });
  }
}

// GET /api?route=muse-atividade-recente
// Consulta ações recentes em audit_logs (Telegram IA, Muse ou Sistema) para visibilidade compartilhada.
// Filtros: origem (TODOS|TELEGRAM|MUSE|SISTEMA, padrão TODOS), dias (1..90, padrão 7),
// limit (1..50, padrão 20), tabela (opcional: transactions, suppliers, banks, etc.).
export async function handleMuseAtividadeRecente(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária.' });

  const origem = String(req.query?.origem || 'TODOS').trim().toUpperCase();
  const dias = Math.min(90, Math.max(1, toInt(req.query?.dias, 7)));
  const limite = Math.min(50, Math.max(1, toInt(req.query?.limit ?? req.query?.limite, 20)));
  const tabela = String(req.query?.tabela || '').trim();

  try {
    const conditions = [sql`created_at >= NOW() - (${dias}::int * INTERVAL '1 day')`];
    if (origem === 'MUSE') {
      conditions.push(sql`action LIKE 'MUSE_%'`);
    } else if (origem === 'TELEGRAM' || origem === 'TELEGRAM_IA') {
      conditions.push(sql`action LIKE 'AI_%'`);
    } else if (origem === 'SISTEMA') {
      conditions.push(sql`action NOT LIKE 'MUSE_%' AND action NOT LIKE 'AI_%'`);
    }
    if (tabela) {
      conditions.push(sql`tabela = ${tabela}`);
    }

    const whereClause = sql.join(conditions, sql` AND `);
    const rows = await sql`
      SELECT id, user_uid, action, tabela, record_id, dados_novos, created_at
      FROM audit_logs
      WHERE ${whereClause}
      ORDER BY created_at DESC
      LIMIT ${limite}
    `;

    return res.json({
      ok: true,
      filtro: { origem, dias, limite, tabela: tabela || null },
      total: rows.length,
      atividades: rows.map(summarizeAuditRow),
    });
  } catch (e) {
    console.error('[muse-atividade-recente] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao consultar atividade recente.' });
  }
}
