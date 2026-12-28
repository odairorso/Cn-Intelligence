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

// ─── Escrita: criar lançamento (boleto) ──────────────────────────────────────

const normKey = (s) => String(s || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[^A-Z0-9]/g, '');

// Valida/normaliza o corpo da requisição de criação. Pura (testável).
export function parseCriarLancamentoInput(body = {}) {
  const fornecedor = String(body.fornecedor || '').trim();
  const descricao = String(body.descricao || '').trim();
  const empresa = String(body.empresa || '').trim();
  const valor = Number(body.valor);
  const vencimento = String(body.vencimento || '').trim();
  const contaContabil = body.conta_contabil ?? body.conta_contabil_id;
  const numeroBoleto = String(body.numero_boleto || '').trim();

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
    },
  };
}

// Resolve a empresa contra as existentes (sem fantasma, sem padrão silencioso).
// Escolhe a GRAFIA MAIS USADA (canônica) de cada empresa — ex.: "cn"/"CN"/"Cn" → "CN".
async function resolveMuseEmpresa(term, uid) {
  const raw = String(term || '').trim();
  if (!raw) return null;
  const rows = await sql`
    SELECT TRIM(empresa) AS empresa, COUNT(*)::int AS qtd
    FROM transactions
    WHERE uid = ${uid} AND deleted_at IS NULL AND empresa IS NOT NULL AND TRIM(empresa) != ''
    GROUP BY TRIM(empresa)
    ORDER BY qtd DESC, empresa ASC
  `;
  if (rows.length === 0) return null;
  const target = normKey(raw);

  // Primeira ocorrência por chave normalizada = variante mais usada (canônica).
  const canonico = new Map();
  for (const r of rows) {
    const k = normKey(r.empresa);
    if (!canonico.has(k)) canonico.set(k, r.empresa);
  }

  const exact = canonico.get(target);
  if (exact) return exact;

  const contains = [...canonico.values()].filter((e) => normKey(e).includes(target) || target.includes(normKey(e)));
  if (contains.length === 1) return contains[0];
  return null;
}

// Resolve a conta contábil por id, código ("3.2") ou nome ("Aluguel").
async function resolveMuseContaContabil(term) {
  const raw = String(term ?? '').trim();
  if (!raw) return null;
  const asNum = Number(raw);
  if (Number.isInteger(asNum) && asNum > 0) {
    const byId = await sql`SELECT id, codigo, nome, tipo FROM contas_contabeis WHERE id = ${asNum}`;
    if (byId.length > 0) return byId[0];
  }
  const contas = await sql`SELECT id, codigo, nome, tipo FROM contas_contabeis WHERE ativo = true ORDER BY codigo ASC`;
  if (contas.length === 0) return null;
  const target = normKey(raw);
  const byCode = contas.find((c) => normKey(c.codigo) === target);
  if (byCode) return byCode;
  const byName = contas.find((c) => normKey(c.nome) === target);
  if (byName) return byName;
  const byContains = contas.filter((c) => normKey(c.nome).includes(target) || target.includes(normKey(c.nome)));
  if (byContains.length === 1) return byContains[0];
  return null;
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
    const empresa = await resolveMuseEmpresa(d.empresa, uid);
    if (!empresa) {
      const existentes = await sql`SELECT DISTINCT TRIM(empresa) AS empresa FROM transactions WHERE uid = ${uid} AND deleted_at IS NULL AND empresa IS NOT NULL AND TRIM(empresa) != '' ORDER BY empresa ASC`;
      const lista = existentes.map((r) => r.empresa).filter(Boolean);
      return res.status(400).json({
        error: 'Empresa não reconhecida. Use uma empresa já existente.',
        empresa_informada: d.empresa,
        empresas_existentes: lista,
      });
    }

    // 2. Conta contábil: resolve no servidor (código ou nome).
    let contaContabilId = null;
    if (d.contaContabil) {
      const cc = await resolveMuseContaContabil(d.contaContabil);
      if (!cc) {
        return res.status(400).json({ error: 'Conta contábil não encontrada (informe o código ou o nome exato).', conta_informada: d.contaContabil });
      }
      contaContabilId = cc.id;
    }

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

    // 4. Grava (marcando que foi o Muse) e registra auditoria.
    const rows = await sql`
      INSERT INTO transactions (uid, fornecedor, descricao, empresa, vencimento, valor, status, tipo, conta_contabil_id, numero_boleto, created_by)
      VALUES (${uid}, ${d.fornecedor}, ${d.descricao}, ${empresa}, ${d.vencimento}, ROUND(${d.valor}::numeric, 2), 'PENDENTE', 'DESPESA', ${contaContabilId}, ${d.numeroBoleto}, 'muse')
      RETURNING id, fornecedor, descricao, empresa, valor::numeric AS valor, status, tipo, conta_contabil_id, numero_boleto, TO_CHAR(vencimento, 'YYYY-MM-DD') AS vencimento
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
