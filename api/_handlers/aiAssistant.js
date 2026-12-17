import { GoogleGenAI } from '@google/genai';
import { sql } from '../_db.js';
import { handleError } from '../_utils.js';

const fmtBRL = (n) =>
  Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

async function buildFinancialSnapshot(uid, isAdmin, question) {
  const scope = isAdmin
    ? sql`(uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL`
    : sql`uid = ${uid} AND deleted_at IS NULL`;

  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const monthStart = `${year}-${month}-01`;
  const nextMonthDate = new Date(Date.UTC(year, now.getUTCMonth() + 1, 1));
  const nextMonthStart = nextMonthDate.toISOString().slice(0, 10);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;

  const [
    monthSummary,
    yearSummary,
    overdueList,
    next7Days,
    topSuppliers,
    topContas,
    centrosResumo,
    banksResumo,
    recorrenciasResumo,
  ] = await Promise.all([
    sql`
      SELECT
        COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN valor + COALESCE(juros, 0) ELSE 0 END), 0)::numeric AS receitas,
        COALESCE(SUM(CASE WHEN tipo = 'DESPESA' THEN valor + COALESCE(juros, 0) ELSE 0 END), 0)::numeric AS despesas,
        COALESCE(SUM(CASE WHEN tipo = 'DESPESA' AND status = 'PAGO' THEN valor + COALESCE(juros, 0) ELSE 0 END), 0)::numeric AS despesas_pagas,
        COALESCE(SUM(CASE WHEN tipo = 'DESPESA' AND status != 'PAGO' THEN valor ELSE 0 END), 0)::numeric AS despesas_abertas,
        COUNT(*)::int AS total_registros
      FROM transactions
      WHERE ${scope} AND tipo != 'TRANSFERENCIA' AND vencimento >= ${monthStart} AND vencimento < ${nextMonthStart}
    `,
    sql`
      SELECT
        COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN valor + COALESCE(juros, 0) ELSE 0 END), 0)::numeric AS receitas,
        COALESCE(SUM(CASE WHEN tipo = 'DESPESA' THEN valor + COALESCE(juros, 0) ELSE 0 END), 0)::numeric AS despesas,
        COUNT(*)::int AS total_registros
      FROM transactions
      WHERE ${scope} AND tipo != 'TRANSFERENCIA' AND vencimento >= ${yearStart} AND vencimento <= ${yearEnd}
    `,
    sql`
      SELECT fornecedor, descricao, empresa, TO_CHAR(vencimento, 'DD/MM/YYYY') AS vencimento, valor::numeric AS valor, tipo
      FROM transactions
      WHERE ${scope}
        AND tipo != 'TRANSFERENCIA'
        AND status != 'PAGO'
        AND pagamento IS NULL
        AND vencimento < CURRENT_DATE
      ORDER BY valor DESC
      LIMIT 10
    `,
    sql`
      SELECT fornecedor, descricao, empresa, TO_CHAR(vencimento, 'DD/MM/YYYY') AS vencimento, valor::numeric AS valor, tipo
      FROM transactions
      WHERE ${scope}
        AND tipo != 'TRANSFERENCIA'
        AND status != 'PAGO'
        AND pagamento IS NULL
        AND vencimento >= CURRENT_DATE
        AND vencimento <= CURRENT_DATE + INTERVAL '7 days'
      ORDER BY vencimento ASC, valor DESC
      LIMIT 15
    `,
    sql`
      SELECT fornecedor, COUNT(*)::int AS qtd, SUM(valor + COALESCE(juros, 0))::numeric AS total
      FROM transactions
      WHERE ${scope} AND tipo = 'DESPESA' AND vencimento >= ${yearStart} AND vencimento <= ${yearEnd}
      GROUP BY fornecedor
      ORDER BY total DESC
      LIMIT 10
    `,
    sql`
      SELECT c.codigo, c.nome, c.tipo, SUM(t.valor + COALESCE(t.juros, 0))::numeric AS total
      FROM transactions t
      JOIN contas_contabeis c ON c.id = t.conta_contabil_id
      WHERE ${isAdmin ? sql`(t.uid = ${uid} OR t.uid IS NULL)` : sql`t.uid = ${uid}`}
        AND t.deleted_at IS NULL
        AND t.vencimento >= ${yearStart} AND t.vencimento <= ${yearEnd}
      GROUP BY c.codigo, c.nome, c.tipo
      ORDER BY total DESC
      LIMIT 12
    `,
    sql`
      SELECT cc.codigo, cc.nome,
        COALESCE(SUM(CASE WHEN t.tipo = 'RECEITA' THEN t.valor + COALESCE(t.juros, 0) ELSE 0 END), 0)::numeric AS receitas,
        COALESCE(SUM(CASE WHEN t.tipo = 'DESPESA' THEN t.valor + COALESCE(t.juros, 0) ELSE 0 END), 0)::numeric AS despesas
      FROM transactions t
      JOIN centros_custo cc ON cc.id = t.centro_custo_id
      WHERE ${isAdmin ? sql`(t.uid = ${uid} OR t.uid IS NULL)` : sql`t.uid = ${uid}`}
        AND t.deleted_at IS NULL
        AND t.vencimento >= ${yearStart} AND t.vencimento <= ${yearEnd}
      GROUP BY cc.codigo, cc.nome
      ORDER BY despesas DESC
      LIMIT 10
    `,
    sql`
      SELECT nome, saldo::numeric AS saldo_inicial, limite::numeric AS limite
      FROM banks
      WHERE uid = ${uid} AND ativo = true
      ORDER BY nome ASC
    `,
    sql`
      SELECT COUNT(*)::int AS qtd, COALESCE(SUM(valor), 0)::numeric AS total_mensal
      FROM recorrencias
      WHERE ${isAdmin ? sql`(uid = ${uid} OR uid IS NULL)` : sql`uid = ${uid}`} AND ativo = true
    `.catch(() => [{ qtd: 0, total_mensal: 0 }]),
  ]);

  // Totais gerais de vencidos
  const overdueTotals = await sql`
    SELECT
      COUNT(*)::int AS qtd,
      COALESCE(SUM(CASE WHEN tipo = 'DESPESA' THEN valor ELSE 0 END), 0)::numeric AS total_pagar_vencido,
      COALESCE(SUM(CASE WHEN tipo = 'RECEITA' THEN valor ELSE 0 END), 0)::numeric AS total_receber_vencido
    FROM transactions
    WHERE ${scope}
      AND tipo != 'TRANSFERENCIA'
      AND status != 'PAGO'
      AND pagamento IS NULL
      AND vencimento < CURRENT_DATE
  `;

  // Busca específica se o usuário citou algum termo/fornecedor (palavras >= 4 letras)
  const stopwords = new Set(['qual', 'quais', 'quanto', 'gastamos', 'gasto', 'gastos', 'mes', 'ano', 'hoje', 'agora', 'sobre', 'como', 'esta', 'estao', 'vencido', 'vencidos', 'pagar', 'receber', 'resumo', 'conta', 'contas', 'banco', 'bancos', 'saldo', 'fluxo', 'caixa', 'dias', 'proximos', 'maior', 'maiores', 'mais']);
  const tokens = String(question || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stopwords.has(w))
    .slice(0, 2);

  let specificMatches = [];
  if (tokens.length > 0) {
    const term = `%${tokens[0]}%`;
    specificMatches = await sql`
      SELECT fornecedor, descricao, empresa, tipo, status, TO_CHAR(vencimento, 'DD/MM/YYYY') AS vencimento, valor::numeric AS valor
      FROM transactions
      WHERE ${scope}
        AND (immutable_unaccent(fornecedor) ILIKE immutable_unaccent(${term}) OR immutable_unaccent(coalesce(descricao, '')) ILIKE immutable_unaccent(${term}))
      ORDER BY vencimento DESC
      LIMIT 15
    `.catch(() => []);
  }

  return {
    referencia: `${year}-${month}`,
    mesAtual: monthSummary[0] || {},
    anoAtual: yearSummary[0] || {},
    vencidosResumo: overdueTotals[0] || {},
    topVencidos: overdueList,
    proximos7Dias: next7Days,
    topFornecedoresAno: topSuppliers,
    topContasContabeisAno: topContas,
    centrosCustoAno: centrosResumo,
    bancosAtivos: banksResumo,
    recorrenciasAtivas: recorrenciasResumo[0] || { qtd: 0, total_mensal: 0 },
    buscaEspecifica: specificMatches,
  };
}

function buildFallbackAnswer(snapshot) {
  const m = snapshot.mesAtual || {};
  const v = snapshot.vencidosResumo || {};
  const rec = Number(m.receitas || 0);
  const desp = Number(m.despesas || 0);
  const resMes = rec - desp;

  return [
    `**Resumo Financeiro Real (${snapshot.referencia})**`,
    `- **Receitas do mês:** ${fmtBRL(rec)}`,
    `- **Despesas do mês:** ${fmtBRL(desp)} (Pagas: ${fmtBRL(m.despesas_pagas)} | Em aberto: ${fmtBRL(m.despesas_abertas)})`,
    `- **Resultado previsto do mês:** ${fmtBRL(resMes)}`,
    `- **Vencidos em aberto:** ${v.qtd || 0} título(s) — A Pagar: ${fmtBRL(v.total_pagar_vencido)} | A Receber: ${fmtBRL(v.total_receber_vencido)}`,
    `- **Próximos 7 dias:** ${snapshot.proximos7Dias.length} título(s) programado(s)`,
    `- **Recorrências ativas:** ${snapshot.recorrenciasAtivas?.qtd || 0} modelo(s) (${fmtBRL(snapshot.recorrenciasAtivas?.total_mensal)}/mês)`,
    '',
    '_Nota: GEMINI_API_KEY não encontrada no ambiente local; exibindo resumo direto do banco de dados._',
  ].join('\n');
}

// POST /api?route=ai-assistant
export async function handleAiAssistant(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const uid = req.authUid;
  const isAdmin = req.authRole === 'admin';
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });

  try {
    const { question, history } = req.body || {};
    const cleanQuestion = String(question || '').trim();
    if (!cleanQuestion) {
      return res.status(400).json({ error: 'Digite uma pergunta para o assistente.' });
    }

    const snapshot = await buildFinancialSnapshot(uid, isAdmin, cleanQuestion);
    const apiKey = String(process.env.GEMINI_API_KEY || '').trim();

    if (!apiKey) {
      return res.json({
        answer: buildFallbackAnswer(snapshot),
        model: 'local-sql-fallback',
        snapshotMeta: { referencia: snapshot.referencia, vencidos: snapshot.vencidosResumo?.qtd || 0 },
      });
    }

    const ai = new GoogleGenAI({ apiKey });
    const historyText = Array.isArray(history)
      ? history
          .slice(-6)
          .map((h) => `${h.role === 'user' ? 'Usuário' : 'Assistente'}: ${String(h.text || '').slice(0, 500)}`)
          .join('\n')
      : '';

    const systemInstruction = [
      'Você é o Assistente Financeiro IA do sistema CN Financeiro (Grupo CN).',
      'Responda SEMPRE em português do Brasil, de forma executiva, clara, objetiva e acionável.',
      'Regras rígidas:',
      '1. Use EXCLUSIVAMENTE os números reais fornecidos no JSON de dados do banco abaixo. Nunca invente valores.',
      '2. Formate valores monetários no padrão brasileiro (R$ 1.234,56).',
      '3. Destaque alertas importantes (contas vencidas, concentração de gastos, risco de caixa) quando relevante.',
      '4. Se o usuário perguntar sobre algo que não está no snapshot, diga claramente o que encontrou e sugira filtrar na aba Relatórios ou DRE.',
    ].join('\n');

    const prompt = [
      `DADOS REAIS DO BANCO (SNAPSHOT ATUAL):`,
      JSON.stringify(snapshot),
      historyText ? `\nHISTÓRICO RECENTE:\n${historyText}` : '',
      `\nPERGUNTA DO USUÁRIO:\n${cleanQuestion}`,
    ].join('\n');

    const models = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
    let answer = '';
    let usedModel = '';

    for (const modelName of models) {
      try {
        const resp = await ai.models.generateContent({
          model: modelName,
          contents: prompt,
          config: {
            systemInstruction,
            temperature: 0.2,
            thinkingConfig: { thinkingBudget: 0 },
            httpOptions: { timeout: 15000 },
          },
        });
        answer = String(resp?.text || '').trim();
        if (answer) {
          usedModel = modelName;
          break;
        }
      } catch (err) {
        console.warn(`[ai-assistant] Modelo ${modelName} falhou:`, err?.message || err);
      }
    }

    if (!answer) {
      answer = buildFallbackAnswer(snapshot);
      usedModel = 'local-sql-fallback';
    }

    return res.json({
      answer,
      model: usedModel,
      snapshotMeta: {
        referencia: snapshot.referencia,
        vencidos: snapshot.vencidosResumo?.qtd || 0,
      },
    });
  } catch (e) {
    return handleError(res, e, 'aiAssistant.js handleAiAssistant');
  }
}
