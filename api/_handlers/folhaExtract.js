import { GoogleGenAI } from '@google/genai';
import { handleError } from '../_utils.js';
import { ExtractFolhaSchema } from '../_schemas.js';

// POST /api?route=extract-folha
// Extração via Gemini Vision para prints/imagens ou PDFs escaneados/tabulares de folha de pagamento
export async function handleExtractFolha(req, res) {
  const uid = req.authUid;
  if (!uid) return res.status(401).json({ error: 'Autenticação necessária' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const parsedBody = ExtractFolhaSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({ error: 'Arquivo inválido para leitura de folha.', details: parsedBody.error.flatten().fieldErrors });
    }

    const { fileBase64, mimeType, fileName } = parsedBody.data;
    const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return res.status(503).json({
        error: 'IA não configurada no servidor (GEMINI_API_KEY ausente).',
        code: 'AI_NOT_CONFIGURED',
      });
    }

    const ai = new GoogleGenAI({ apiKey });
    // Ordem priorizada pelos modelos mais rápidos de visão (~1.5-3s em imagem comprimida)
    const modelsToTry = [...new Set([
      process.env.GEMINI_MODEL,
      'gemini-2.5-flash',
      'gemini-flash-lite-latest',
      'gemini-3.8-flash',
      'gemini-3.5-flash',
    ].filter(Boolean))];

    const prompt = `Você é um especialista em folha de pagamento brasileira.
Analise a imagem ou PDF anexado (arquivo: "${fileName || 'folha'}") e extraia TODOS os funcionários/colaboradores e seus respectivos valores líquidos a pagar.

REGRAS OBRIGATÓRIAS:
1. Extraia o nome completo de cada funcionário exatamente como aparece (em MAIÚSCULAS), sem incluir banco, agência, conta ou CPF no nome.
2. Extraia o valor líquido numérico em reais (ex: 1262.85). NUNCA confunda CPF, agência, conta ou número de linha com valor.
3. Se houver coluna de CPF, extraia no campo "cpf". Se houver coluna de observação/setor (ex: LABORATÓRIO), extraia no campo "obs".
4. NÃO inclua linhas de cabeçalho nem a linha de "TOTAL" dentro de "itens". Coloque o valor da linha de TOTAL em "totalInformado".
5. Se o PDF tiver uma tabela resumo no início seguida de recibos individuais nas páginas seguintes, extraia APENAS os funcionários da tabela resumo (não duplique com os recibos).
6. Se houver data de pagamento no título (ex: "PAGAR ATÉ 18/12/2026"), informe "vencimentoSugerido" no formato "YYYY-MM-DD".
7. Retorne SOMENTE JSON válido seguindo exatamente este formato:
{
  "empresaPdf": "Nome da empresa ou unidade (ex: FACEMS, COLEGIO NAVIRAI, CEI)",
  "calculo": "Tipo de pagamento (ex: 2ª Parcela 13º Salário, Férias, 13o. Integral, Folha Mensal)",
  "competencia": "MM/AAAA se visível, senão vazio",
  "vencimentoSugerido": "YYYY-MM-DD se houver data de pagamento/vencimento no cabeçalho, senão null",
  "totalInformado": 7491.41,
  "itens": [
    { "codigo": "1", "nome": "CAIO SANTOS DORCE", "cpf": "050.442.051-84", "obs": "", "valor": 1262.85 }
  ]
}`;

    const contents = [
      {
        role: 'user',
        parts: [
          { inlineData: { data: fileBase64, mimeType } },
          { text: prompt },
        ],
      },
    ];

    const callModel = async (modelName, timeoutMs = 15000) => {
      const startedAt = Date.now();
      let timer;
      try {
        const config = {
          responseMimeType: 'application/json',
          temperature: 0,
        };
        if (/^gemini-2\.5-(flash|flash-lite)$/.test(modelName)) {
          config.thinkingConfig = { thinkingBudget: 0 };
        }
        const callPromise = ai.models.generateContent({ model: modelName, contents, config });
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Timeout no modelo ${modelName}`)), timeoutMs);
        });
        const response = await Promise.race([callPromise, timeoutPromise]);
        const text = (typeof response?.text === 'string' ? response.text : '') || response?.response?.text?.() || '';
        if (!text.trim()) throw new Error('resposta vazia');
        console.log(`[extract-folha] IA OK modelo=${modelName} em ${Date.now() - startedAt}ms`);
        return text;
      } finally {
        clearTimeout(timer);
      }
    };

    let responseText = '';
    const modelErrors = [];

    // Corrida entre os 2 primeiros modelos para resposta rápida e imune a instabilidade
    const topTwo = modelsToTry.slice(0, 2);
    if (topTwo.length > 0) {
      try {
        responseText = await Promise.any(topTwo.map((m) => callModel(m, 15000)));
      } catch (aggErr) {
        const errs = Array.isArray(aggErr?.errors) ? aggErr.errors : [aggErr];
        errs.forEach((e, idx) => {
          const msg = e?.message || String(e);
          modelErrors.push(`${topTwo[idx] || 'modelo'}: ${msg.slice(0, 140)}`);
          console.warn(`[extract-folha] Modelo ${topTwo[idx]} falhou:`, msg);
        });
      }
    }

    if (!responseText.trim()) {
      for (const modelName of modelsToTry.slice(2)) {
        try {
          responseText = await callModel(modelName, 15000);
          if (responseText.trim()) break;
        } catch (err) {
          const msg = err?.message || String(err);
          modelErrors.push(`${modelName}: ${msg.slice(0, 140)}`);
          console.warn(`[extract-folha] Modelo ${modelName} falhou:`, msg);
        }
      }
    }

    if (!responseText.trim()) {
      return res.status(502).json({
        error: `Não foi possível ler o arquivo com IA (${modelErrors.join(' | ').slice(0, 320) || 'modelos indisponíveis'}).`,
      });
    }

    const cleanedJson = responseText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    const raw = JSON.parse(cleanedJson);

    const rawItens = Array.isArray(raw?.itens) ? raw.itens : [];
    const itens = [];
    for (let i = 0; i < rawItens.length; i++) {
      const it = rawItens[i] || {};
      const nome = String(it.nome || '').replace(/\s+/g, ' ').trim().toUpperCase();
      const valorNum = typeof it.valor === 'number'
        ? it.valor
        : Number(String(it.valor || '').replace(/R\$/gi, '').replace(/\./g, '').replace(',', '.').trim());
      if (!nome || nome.length < 3 || !Number.isFinite(valorNum) || valorNum <= 0) continue;
      itens.push({
        codigo: String(it.codigo || i + 1).trim(),
        nome,
        cpf: it.cpf ? String(it.cpf).trim() : undefined,
        obs: it.obs ? String(it.obs).trim() : undefined,
        valor: Math.round(valorNum * 100) / 100,
      });
    }

    const somaCentavos = itens.reduce((acc, it) => acc + Math.round(it.valor * 100), 0);
    const somaItens = somaCentavos / 100;
    const rawTot = raw?.totalInformado;
    const totalNum = rawTot === null || rawTot === undefined || rawTot === ''
      ? null
      : (typeof rawTot === 'number' ? rawTot : Number(String(rawTot).replace(/R\$/gi, '').replace(/\./g, '').replace(',', '.').trim()));
    const totalInformado = totalNum !== null && Number.isFinite(totalNum) && totalNum > 0
      ? Math.round(totalNum * 100) / 100
      : null;

    const vencRaw = typeof raw?.vencimentoSugerido === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.vencimentoSugerido.trim())
      ? raw.vencimentoSugerido.trim()
      : undefined;

    return res.json({
      empresaPdf: String(raw?.empresaPdf || '').trim(),
      calculo: String(raw?.calculo || 'Folha de Pagamento').trim(),
      competencia: String(raw?.competencia || '').trim(),
      vencimentoSugerido: vencRaw,
      totalInformado,
      somaItens,
      confereTotal: totalInformado !== null ? Math.abs(somaItens - totalInformado) < 0.01 : itens.length > 0,
      itens,
    });
  } catch (e) {
    return handleError(res, e, 'folhaExtract.js handleExtractFolha');
  }
}
