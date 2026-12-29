/**
 * Motor determinístico de conciliação e prévia de extratos bancários (PRD Seções 5, 6, 7 e 8).
 * - 100% puro e reutilizável (mesma lógica para Muse/WhatsApp e Agente Telegram).
 * - Não grava nada no banco: produz a prévia estruturada com situação de cada linha.
 *
 * Situações possíveis por linha:
 *   - JA_PAGO            -> Já existe no banco (por FITID, lote agrupado ou contagem data+valor)
 *   - PROPOR_BAIXA       -> Existe como PENDENTE/VENCIDO (propõe baixa sem criar outro)
 *   - TRANSFERENCIA      -> Movimento entre contas cadastradas do Grupo CN (Seção 7)
 *   - PROPOR_NOVO        -> Não existe e fornecedor + histórico são claros
 *   - DUVIDA             -> Fornecedor desconhecido, múltiplos padrões, múltiplos boletos ou Pix rejeitado
 */

import { normalizeText } from './extratoOfx.js';

const normalizeDigits = (s) => String(s || '').replace(/\D/g, '');
const centsKey = (v) => Math.round(Math.abs(Number(v || 0)) * 100);

/**
 * Busca subconjunto único de 2..maxItems candidatos cuja soma em centavos bate
 * exatamente com targetCents. Retorna null se não houver ou se for ambíguo (>1 combinação).
 */
function findUniqueSubsetSum(candidates, targetCents, maxItems = 8) {
  const pool = candidates.slice(0, 18);
  if (pool.length < 2) return null;
  const matches = [];

  function dfs(startIdx, chosen, sum) {
    if (matches.length > 1) return;
    if (sum === targetCents && chosen.length >= 2) {
      matches.push([...chosen]);
      return;
    }
    if (sum >= targetCents || chosen.length >= maxItems) return;
    for (let i = startIdx; i < pool.length; i += 1) {
      const item = pool[i];
      const nextSum = sum + item._cents;
      if (nextSum > targetCents) continue;
      chosen.push(item);
      dfs(i + 1, chosen, nextSum);
      chosen.pop();
      if (matches.length > 1) return;
    }
  }

  dfs(0, [], 0);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Assinaturas das contas cadastradas do Grupo CN para detecção de Transferências (PRD Seção 7).
 * Pessoas físicas (ex: Maria SC Camacho, Elaine Cristina) NUNCA entram aqui.
 */
const GROUP_ACCOUNT_PATTERNS = [
  {
    bancoNome: 'BB Cei',
    cnpjs: ['04571721000102'],
    contaFragmentos: ['000042617', '42617'],
    nomes: [
      'CENTRO EDUCACIONAL DE ITAQUIRAI',
      'CENTRO E ITAQUIRAI',
      'CENTRO EDUCACIONAL',
      'CENTRO E ITAQUIRA',
    ],
  },
  {
    bancoNome: 'BB FACEMS',
    cnpjs: ['08645287000119'],
    contaFragmentos: ['000040151', '40151'],
    nomes: [
      'FACULDADE CONESUL DO ESTADO DO MATO GROSSO DO SUL',
      'FACULDADE CONESUL',
      'FACULDADE C E M G',
      'FACULDADE CEMG',
      'FACEMS',
    ],
  },
  {
    bancoNome: 'BB UNOPAR',
    cnpjs: ['36167869000172'],
    contaFragmentos: ['000045893', '45893'],
    nomes: [
      'INSTITUTO CAMACHO DE EDUCACAO',
      'INSTITUTO C EDUCACAO',
      'INSTITUTO C EDUCA',
    ],
  },
  {
    bancoNome: 'Sicredi CN',
    cnpjs: ['24227497000143'],
    contaFragmentos: ['000034429', '34429'],
    nomes: [
      'COLEGIO NAVIRAI LTDA',
      'COLEGIO NAVIRAI',
    ],
  },
];

/**
 * Detecta se a linha é uma transferência entre duas contas cadastradas do Grupo CN.
 * Segue estritamente a Seção 7 do PRD:
 * - Maria SC Camacho ("Transferido da poupança") NÃO é transferência entre contas do grupo.
 * - Recebimentos pequenos no Sicredi CN vindos do CNPJ do próprio Colégio (24227497000143)
 *   sem par em outra conta NÃO são transferência (mesmo banco origem/destino).
 * - Compras com cartão no Colégio Naviraí (ex: R$ 5,00) NÃO são transferência.
 */
export function detectGroupTransferTarget(mov, currentBankName) {
  const txt = normalizeText(mov.textoBanco);
  const currentNorm = normalizeText(currentBankName);

  // Nunca tratar compra com cartão ou pessoa física como transferência entre contas do grupo
  if (/\bCOMPRA\s+COM\s+CARTAO\b/.test(txt)) return null;
  if (/\bMARIA\s+SC\s+CAMACHO\b|\bMARIA\s+DO\s+SOCORRO\b|\bELAINE\s+CRISTINA\b/.test(txt)) return null;

  const isTransferLike = /\b(TRANSFERENCIA|PIX\s*[-–]?\s*(ENVIADO|RECEBIDO)|PAGAMENTO\s+PIX|RECEBIMENTO\s+PIX|TRANSF\s+ENTRE\s+CONTAS)\b/.test(txt);
  if (!isTransferLike) return null;

  const cpfCnpj = mov.cpfCnpj || '';
  const checknumDigits = normalizeDigits(mov.checknum);

  for (const grp of GROUP_ACCOUNT_PATTERNS) {
    // Nunca é transferência da conta para ela mesma (ex: recebimentos pequenos do CNPJ do próprio Colégio no Sicredi CN)
    if (normalizeText(grp.bancoNome) === currentNorm) continue;

    const hitCnpj = cpfCnpj && grp.cnpjs.includes(cpfCnpj);
    const hitConta = checknumDigits && grp.contaFragmentos.some((frag) => checknumDigits.endsWith(frag));
    const hitNome = grp.nomes.some((n) => txt.includes(n));

    if (hitCnpj || hitConta || hitNome) {
      // Valores irrisórios (< R$ 50) no Colégio Naviraí (ex: Pix R$ 5,00 teste/cantina) não são transferência entre contas
      if (grp.bancoNome === 'Sicredi CN' && mov.valorAbs < 50) continue;
      return {
        contaParceira: grp.bancoNome,
        contaOrigem: mov.direcao === 'DEBITO' ? currentBankName : grp.bancoNome,
        contaDestino: mov.direcao === 'DEBITO' ? grp.bancoNome : currentBankName,
      };
    }
  }
  return null;
}

/**
 * Extrai o "nome limpo" do favorecido/pagador de um texto bancário BB ou Sicredi
 * para facilitar o cruzamento com fornecedores e apelidos.
 */
export function extractCounterpartyHint(mov) {
  let raw = String(mov.memo || mov.name || '').trim();
  // Remove prefixos comuns do BB/Sicredi: data/hora "01/12 14:39 ", tipo PIX, CPF/CNPJ
  raw = raw
    .replace(/^(RECEBIMENTO|PAGAMENTO)\s+PIX\s*[-–]?\s*(PIX_CRED|PIX_DEB|PIX_CRE)?\s*/i, '')
    .replace(/^(LIQUIDACAO\s+BOLETO(\s+SICREDI)?|DEBITO\s+CONVENIOS|TRANSF\s+ENTRE\s+CONTAS|COMPRAS\s+NACIONAIS)\s*/i, '')
    .replace(/^\d{2}\/\d{2}\s+\d{2}:\d{2}\s+/, '')
    .replace(/^\d{2}\.\d{3}\.\d{3}\s+/, '') // MEI prefix "54.155.298 LUCAS ANTONIO"
    .replace(/^\d{11,14}\s+/, '')
    .replace(/\s+(NAVIRAI\s+BR|PIX_CRED|PIX_DEB)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!raw && mov.name) raw = String(mov.name).trim();
  return raw;
}

/**
 * Resolve fornecedor existente (NUNCA cria) seguindo a ordem da Seção 6 do PRD:
 * 1) CPF/CNPJ exato em suppliers
 * 2) Apelido confirmado em apelidosFornecedores
 * 3) Nome exato ou prefixo forte (>= 8 chars) em suppliers
 */
export function matchExistingSupplier(mov, fornecedores = [], apelidos = []) {
  const cpfCnpj = mov.cpfCnpj ? normalizeDigits(mov.cpfCnpj) : '';
  if (cpfCnpj) {
    const byDoc = fornecedores.find((f) => {
      const fDoc = normalizeDigits(f.cnpj);
      return fDoc && (fDoc === cpfCnpj || (fDoc.length === 14 && cpfCnpj.length === 14 && fDoc === cpfCnpj));
    });
    if (byDoc) return { fornecedor: byDoc.nome, supplierId: byDoc.id, origem: 'CNPJ/CPF' };
  }

  const hint = normalizeText(extractCounterpartyHint(mov));
  const fullTxt = normalizeText(mov.textoBanco);

  // 1b) Tarifas bancárias / IOF / Cesta / Seguro do próprio banco -> mapeia direto para Banco do Brasil ou Sicredi cadastrados
  if (/\b(COBRANCA\s+DE\s+I\.?O\.?F\.?|TARIFA\s+PIX|DEBITO\s+SERVICO\s+COBRANCA|BB\s+GIRO|BB\s+SEGURO|SEG\s+CRED\s+PROTEG)\b/.test(fullTxt)) {
    const bb = fornecedores.find((f) => normalizeText(f.nome) === 'BANCO DO BRASIL');
    if (bb) return { fornecedor: bb.nome, supplierId: bb.id, origem: 'TARIFA_BANCO' };
  }
  if (/\b(CESTA\s+DE\s+RELACIONAMENTO|TARIFA\s+COM\s+R\s+LIQUIDACAO|TARIFA\s+BAIXA\s+DE\s+TITULOS|DEB\s+TARIFA\s+FOLHA|PLANO\s+INT\s+CAPITAL|SEGURO\s+PRESTAMISTA)\b/.test(fullTxt)) {
    const sic = fornecedores.find((f) => normalizeText(f.nome) === 'SICREDI');
    if (sic) return { fornecedor: sic.nome, supplierId: sic.id, origem: 'TARIFA_BANCO' };
  }

  // 2) Apelidos confirmados (compartilhados entre Muse e Telegram)
  for (const ap of apelidos) {
    const key = normalizeText(ap.apelido || ap.fornecedor_normalizado || '');
    if (!key || key.length < 4) continue;
    if (hint === key || (hint.length >= 6 && (hint.includes(key) || key.includes(hint))) || fullTxt.includes(key)) {
      const targetName = ap.fornecedor_canonico || ap.fornecedor;
      if (targetName) {
        return {
          fornecedor: targetName,
          supplierId: ap.supplier_id || null,
          origem: 'APELIDO',
          apelidoEmpresa: ap.empresa || null,
          apelidoContaContabilId: ap.conta_contabil_id || null,
        };
      }
    }
  }

  if (!hint || hint.length < 4) return null;

  // 3) Nome exato em suppliers
  const exact = fornecedores.find((f) => normalizeText(f.nome) === hint);
  if (exact) return { fornecedor: exact.nome, supplierId: exact.id, origem: 'NOME_EXATO' };

  // 4) Prefixo/substring forte (ex: "ECONTEL MATERIAIS EL" -> "Econtel Materiais Eletricos", "EDITORA E DISTR" -> "EDITORA E DISTRIBUIDORA EDUCACIONAL SA")
  const cleanTokens = (s) => normalizeText(s).replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((t) => t.length >= 3);
  const hintTokens = cleanTokens(hint);
  if (hintTokens.length > 0) {
    const candidates = [];
    for (const f of fornecedores) {
      const fn = normalizeText(f.nome);
      if (fn.startsWith(hint) && hint.length >= 8) {
        candidates.push({ f, score: 100 });
        continue;
      }
      if (hint.startsWith(fn) && fn.length >= 8) {
        candidates.push({ f, score: 95 });
        continue;
      }
      const fTokens = cleanTokens(f.nome);
      if (fTokens.length >= 2 && hintTokens.length >= 2) {
        const matched = hintTokens.filter((t) => fTokens.some((ft) => ft === t || (t.length >= 4 && ft.startsWith(t))));
        if (matched.length >= 2 && matched.length / hintTokens.length >= 0.75) {
          candidates.push({ f, score: 80 + matched.length });
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    if (candidates.length === 1 || (candidates.length > 1 && candidates[0].score > candidates[1].score + 10)) {
      return { fornecedor: candidates[0].f.nome, supplierId: candidates[0].f.id, origem: 'NOME_PARCIAL' };
    }
  }

  return null;
}

/**
 * Analisa o histórico de lançamentos de um fornecedor para propor conta contábil, empresa,
 * centro de custo, tipo e descrição — ou sinalizar dúvida quando houver múltiplos padrões
 * (ex.: PIX Marketplace, PRD Seção 6).
 */
export function inferFromSupplierHistory(fornecedorNome, direcao, historicoRows = []) {
  const normF = normalizeText(fornecedorNome);
  const tipoEsperado = direcao === 'CREDITO' ? 'RECEITA' : 'DESPESA';
  const rows = historicoRows.filter((r) => normalizeText(r.fornecedor) === normF && r.tipo === tipoEsperado);
  if (rows.length === 0) return { consistente: false, totalHistorico: 0, opcoes: [] };

  // Agrupa por (conta_contabil_id, empresa, centro_custo_id)
  const buckets = new Map();
  for (const r of rows) {
    const key = `${r.conta_contabil_id || ''}|${normalizeText(r.empresa)}|${r.centro_custo_id || ''}`;
    const curr = buckets.get(key) || {
      count: 0,
      conta_contabil_id: r.conta_contabil_id || null,
      conta_contabil_nome: r.conta_contabil_nome || null,
      empresa: r.empresa || null,
      centro_custo_id: r.centro_custo_id || null,
      descricaoExemplo: r.descricao || null,
    };
    curr.count += 1;
    if (!curr.descricaoExemplo && r.descricao) curr.descricaoExemplo = r.descricao;
    buckets.set(key, curr);
  }

  const ranked = [...buckets.values()].sort((a, b) => b.count - a.count);
  const top = ranked[0];
  const ratio = top.count / rows.length;

  // Consistente se houver um padrão claro (>= 80% das ocorrências ou padrão único)
  // e o fornecedor não for notoriamente multiuso (PIX Marketplace)
  const isMultiUso = /\b(PIX\s+MARKETPLACE|MERCADO\s+PAGO|MERCADO\s+LIVRE)\b/.test(normF);
  const consistente = !isMultiUso && (ranked.length === 1 || (ratio >= 0.85 && rows.length >= 2));

  return {
    consistente,
    totalHistorico: rows.length,
    sugestao: top,
    opcoes: ranked.slice(0, 4),
  };
}

/**
 * Concilia todos os movimentos reais de um OFX já parseado contra os dados atuais do banco.
 * Somente leitura: retorna a prévia pronta para apresentação e aprovação.
 */
export function conciliarExtratoOfx({
  parsedOfx,
  pagosNoBanco = [],
  pendentesAbertos = [],
  fornecedores = [],
  historicoFornecedores = [],
  apelidosFornecedores = [],
  regrasClassificacao = [],
}) {
  const bancoNome = parsedOfx.contaSistema?.nome || `Conta ${parsedOfx.acctId}`;

  // 1) Índices de lançamentos já PAGOS no banco
  const fitidSet = new Set();
  const lotesMap = new Map(); // lote_pagamento_id -> { data, valorCents, direcao, qtd, descricao, ids }
  const avulsosPool = new Map(); // `${data}|${direcao}|${cents}` -> array de txs disponíveis para consumo 1-para-1
  const avulsosByDayDir = new Map(); // `${data}|${direcao}` -> array de txs avulsas para soma de lote já pago sem lote_id

  for (const tx of pagosNoBanco) {
    if (tx.ofx_fitid) fitidSet.add(String(tx.ofx_fitid).trim());
    const dt = String(tx.pagamento || tx.vencimento || '').slice(0, 10);
    const val = Math.abs(Number(tx.valor || 0)) + Number(tx.juros || 0);
    const isEntrada = tx.tipo === 'RECEITA' || (tx.tipo === 'TRANSFERENCIA' && Number(tx.valor || 0) > 0);
    const direcao = isEntrada ? 'CREDITO' : 'DEBITO';

    if (tx.lote_pagamento_id) {
      const lid = String(tx.lote_pagamento_id);
      const curr = lotesMap.get(lid) || {
        loteId: lid,
        data: dt,
        direcao,
        valorTotal: 0,
        qtd: 0,
        descricao: tx.lote_pagamento_descricao || tx.descricao || 'Lote agrupado',
        ids: [],
        usado: false,
      };
      curr.valorTotal = Math.round((curr.valorTotal + val) * 100) / 100;
      curr.qtd += 1;
      curr.ids.push(tx.id);
      lotesMap.set(lid, curr);
    } else if (!tx.ofx_fitid) {
      // Apenas lançamentos antigos SEM ofx_fitid entram no pool de contagem data+valor
      // (títulos com FITID são casados exclusivamente pelo fitidSet, evitando contagem dupla)
      const itemObj = { ...tx, _used: false, _valAbs: Math.round(val * 100) / 100, _cents: centsKey(val) };
      const key = `${dt}|${direcao}|${itemObj._cents}`;
      const list = avulsosPool.get(key) || [];
      list.push(itemObj);
      avulsosPool.set(key, list);

      const dayKey = `${dt}|${direcao}`;
      const dayList = avulsosByDayDir.get(dayKey) || [];
      dayList.push(itemObj);
      avulsosByDayDir.set(dayKey, dayList);
    }
  }

  // Índice de lotes por data|direcao|cents
  const lotesList = [...lotesMap.values()];

  // 2) Pool de títulos em aberto (PENDENTE / VENCIDO) para propor BAIXA sem duplicar
  const pendentesPool = pendentesAbertos.map((p) => ({
    ...p,
    _used: false,
    _cents: centsKey(p.valor),
    _normFornecedor: normalizeText(p.fornecedor),
    _direcao: p.tipo === 'RECEITA' ? 'CREDITO' : 'DEBITO',
  }));

  const itens = [];
  const contadores = {
    JA_PAGO: 0,
    PROPOR_BAIXA: 0,
    TRANSFERENCIA: 0,
    PROPOR_NOVO: 0,
    DUVIDA: 0,
  };

  for (const mov of parsedOfx.movimentos) {
    const movCents = centsKey(mov.valorAbs);
    const keyExata = `${mov.data}|${mov.direcao}|${movCents}`;

    // A) Já lançado por FITID exato
    if (mov.fitid && fitidSet.has(mov.fitid)) {
      contadores.JA_PAGO += 1;
      itens.push({ ...mov, situacao: 'JA_PAGO', motivoConciliacao: 'FITID já conciliado no banco' });
      continue;
    }

    // B) Casa com LOTE agrupado (Folha / Férias / 13º) por data + direção + soma exata
    const loteMatch = lotesList.find(
      (l) => !l.usado && l.data === mov.data && l.direcao === mov.direcao && centsKey(l.valorTotal) === movCents
    );
    if (loteMatch) {
      loteMatch.usado = true;
      contadores.JA_PAGO += 1;
      itens.push({
        ...mov,
        situacao: 'JA_PAGO',
        motivoConciliacao: `Lote agrupado (${loteMatch.qtd} lançamentos — ${loteMatch.descricao})`,
        loteId: loteMatch.loteId,
      });
      continue;
    }

    // C) Já lançado e pago sem FITID: casa 1-para-1 por data + direção + valor (contando quantidades!)
    const avulsos = avulsosPool.get(keyExata);
    if (avulsos) {
      const disponivel = avulsos.find((t) => !t._used);
      if (disponivel) {
        disponivel._used = true;
        contadores.JA_PAGO += 1;
        itens.push({
          ...mov,
          situacao: 'JA_PAGO',
          motivoConciliacao: `Já pago no sistema (${disponivel.fornecedor})`,
          transactionId: disponivel.id,
        });
        continue;
      }
    }

    // C2) Já lançados e pagos no mesmo dia sem lote_pagamento_id cuja soma bate exatamente com o débito/crédito
    const dayAvulsos = (avulsosByDayDir.get(`${mov.data}|${mov.direcao}`) || []).filter(
      (t) => !t._used && t._cents > 0 && t._cents < movCents
    );
    if (dayAvulsos.length >= 2) {
      const matchedPagos = findUniqueSubsetSum(dayAvulsos, movCents, 8);
      if (matchedPagos) {
        for (const t of matchedPagos) t._used = true;
        contadores.JA_PAGO += 1;
        itens.push({
          ...mov,
          situacao: 'JA_PAGO',
          motivoConciliacao: `Já pago no sistema em ${matchedPagos.length} lançamentos individuais que somam R$ ${mov.valorAbs.toFixed(2)}`,
          transactionIds: matchedPagos.map((t) => t.id),
        });
        continue;
      }
    }

    // D) Pix rejeitado (ou o envio pareado com rejeição) -> sempre DUVIDA para o Odair decidir
    if (mov.isPixRejeitado || mov.parPixRejeitadoFitid) {
      contadores.DUVIDA += 1;
      itens.push({
        ...mov,
        situacao: 'DUVIDA',
        motivoDuvida: mov.isPixRejeitado ? 'PIX_REJEITADO' : 'PIX_ENVIADO_COM_REJEICAO',
        pergunta: `Pix rejeitado/estornado de R$ ${mov.valorAbs.toFixed(2)} em ${mov.data}. Como deseja registrar?`,
      });
      continue;
    }

    // E) Transferência entre contas cadastradas do Grupo CN (Seção 7)
    const transf = detectGroupTransferTarget(mov, bancoNome);
    if (transf) {
      contadores.TRANSFERENCIA += 1;
      itens.push({
        ...mov,
        situacao: 'TRANSFERENCIA',
        transferencia: transf,
        motivoConciliacao: `Transferência ${transf.contaOrigem} → ${transf.contaDestino}`,
      });
      continue;
    }

    // F) Resolve fornecedor existente (sem nunca criar)
    const fornMatch = matchExistingSupplier(mov, fornecedores, apelidosFornecedores);

    // G) Verifica se existe como PENDENTE/VENCIDO para propor BAIXA sem criar outro
    // 1ª tentativa: valor exato + afinidade de nome/fornecedor
    let candPendentes = pendentesPool.filter((p) => {
      if (p._used) return false;
      if (p._direcao !== mov.direcao) return false;
      if (p._cents !== movCents) return false;
      if (fornMatch) {
        const nf = normalizeText(fornMatch.fornecedor);
        return p._normFornecedor === nf || p._normFornecedor.includes(nf.slice(0, 10)) || nf.includes(p._normFornecedor.slice(0, 10));
      }
      const hint = normalizeText(extractCounterpartyHint(mov));
      return hint.length >= 5 && (p._normFornecedor.includes(hint.slice(0, 8)) || hint.includes(p._normFornecedor.slice(0, 8)));
    });

    // 2ª tentativa (fallback por VALOR EXATO + janela de ±15 dias):
    // Essencial para linhas genéricas do banco como "Folha de Pagamento" (ex: Acerto Luciane R$ 7.963,39)
    // ou "CEF MATRIZ" (ex: FGTS R$ 14.984,36), onde o nome do extrato não coincide com o fornecedor cadastrado.
    if (candPendentes.length === 0 && movCents >= 100) {
      const movTime = mov.data ? new Date(`${mov.data}T12:00:00Z`).getTime() : 0;
      const byExactValue = pendentesPool.filter((p) => {
        if (p._used) return false;
        if (p._direcao !== mov.direcao) return false;
        if (p._cents !== movCents) return false;
        if (!movTime || !p.vencimento) return true;
        const vencTime = new Date(`${String(p.vencimento).slice(0, 10)}T12:00:00Z`).getTime();
        const diffDays = Math.abs(movTime - vencTime) / 86_400_000;
        return diffDays <= 15;
      });
      if (byExactValue.length > 0) {
        candPendentes = byExactValue;
      }
    }

    // 3ª tentativa (baixa agrupada em lote): quando 2 a 8 títulos pendentes da mesma empresa
    // (dentro de ±20 dias) somam exatamente o valor do débito/crédito no extrato (ex: folha/férias).
    if (candPendentes.length === 0 && movCents >= 100) {
      const movTime = mov.data ? new Date(`${mov.data}T12:00:00Z`).getTime() : 0;
      const nearby = pendentesPool.filter((p) => {
        if (p._used) return false;
        if (p._direcao !== mov.direcao) return false;
        if (p._cents <= 0 || p._cents >= movCents) return false;
        if (!movTime || !p.vencimento) return true;
        const vencTime = new Date(`${String(p.vencimento).slice(0, 10)}T12:00:00Z`).getTime();
        return Math.abs(movTime - vencTime) / 86_400_000 <= 20;
      });
      if (nearby.length >= 2) {
        const byEmpresa = new Map();
        for (const p of nearby) {
          const empKey = normalizeText(p.empresa || 'SEM_EMPRESA');
          const arr = byEmpresa.get(empKey) || [];
          arr.push(p);
          byEmpresa.set(empKey, arr);
        }
        const subsetHits = [];
        for (const group of byEmpresa.values()) {
          if (group.length < 2) continue;
          group.sort((a, b) => {
            const da = Math.abs(new Date(`${String(a.vencimento || mov.data).slice(0, 10)}T12:00:00Z`).getTime() - movTime);
            const db = Math.abs(new Date(`${String(b.vencimento || mov.data).slice(0, 10)}T12:00:00Z`).getTime() - movTime);
            return da - db;
          });
          const hit = findUniqueSubsetSum(group, movCents, 8);
          if (hit) subsetHits.push(hit);
        }
        if (subsetHits.length === 1) {
          const matchedGroup = subsetHits[0];
          for (const p of matchedGroup) p._used = true;
          contadores.PROPOR_BAIXA += 1;
          itens.push({
            ...mov,
            situacao: 'PROPOR_BAIXA',
            motivoConciliacao: `Baixa em lote agrupado (${matchedGroup.length} títulos pendentes que somam R$ ${mov.valorAbs.toFixed(2)})`,
            propostaBaixaLote: {
              ids: matchedGroup.map((p) => p.id),
              total: mov.valorAbs,
              descricao_lote: String(mov.textoBanco || `Pagamento em lote (${matchedGroup.length} itens)`).slice(0, 160),
              itens: matchedGroup.map((p) => ({
                id: p.id,
                fornecedor: p.fornecedor,
                descricao: p.descricao,
                empresa: p.empresa,
                valor: Number(p.valor),
                vencimento: p.vencimento,
                conta_contabil_id: p.conta_contabil_id || null,
              })),
            },
          });
          continue;
        }
      }
    }

    if (candPendentes.length === 1) {
      candPendentes[0]._used = true;
      contadores.PROPOR_BAIXA += 1;
      itens.push({
        ...mov,
        situacao: 'PROPOR_BAIXA',
        propostaBaixa: {
          id: candPendentes[0].id,
          fornecedor: candPendentes[0].fornecedor,
          descricao: candPendentes[0].descricao,
          empresa: candPendentes[0].empresa,
          vencimento: candPendentes[0].vencimento,
          numero_boleto: candPendentes[0].numero_boleto || null,
          conta_contabil_id: candPendentes[0].conta_contabil_id || null,
        },
      });
      continue;
    }

    if (candPendentes.length > 1) {
      // Se todos têm a mesma empresa e conta contábil, casa o mais próximo do vencimento; senão pergunta (Seção 5)
      const empresasDistintas = new Set(candPendentes.map((c) => normalizeText(c.empresa)));
      const contasDistintas = new Set(candPendentes.map((c) => String(c.conta_contabil_id || '')));
      if (empresasDistintas.size === 1 && contasDistintas.size === 1) {
        candPendentes.sort((a, b) => Math.abs(new Date(a.vencimento).getTime() - new Date(mov.data).getTime()) - Math.abs(new Date(b.vencimento).getTime() - new Date(mov.data).getTime()));
        candPendentes[0]._used = true;
        contadores.PROPOR_BAIXA += 1;
        itens.push({
          ...mov,
          situacao: 'PROPOR_BAIXA',
          propostaBaixa: {
            id: candPendentes[0].id,
            fornecedor: candPendentes[0].fornecedor,
            descricao: candPendentes[0].descricao,
            empresa: candPendentes[0].empresa,
            vencimento: candPendentes[0].vencimento,
            numero_boleto: candPendentes[0].numero_boleto || null,
            conta_contabil_id: candPendentes[0].conta_contabil_id || null,
          },
        });
        continue;
      }

      contadores.DUVIDA += 1;
      itens.push({
        ...mov,
        situacao: 'DUVIDA',
        motivoDuvida: 'MULTIPLOS_BOLETOS_PENDENTES',
        candidatosPendentes: candPendentes.slice(0, 6).map((c) => ({
          id: c.id,
          fornecedor: c.fornecedor,
          descricao: c.descricao,
          empresa: c.empresa,
          vencimento: c.vencimento,
          numero_boleto: c.numero_boleto || null,
          conta_contabil_id: c.conta_contabil_id || null,
        })),
      });
      continue;
    }

    // H) Não existe como pago nem pendente -> consulta Motor Único de Regras e depois histórico do fornecedor
    if (!fornMatch) {
      contadores.DUVIDA += 1;
      itens.push({
        ...mov,
        situacao: 'DUVIDA',
        motivoDuvida: 'FORNECEDOR_DESCONHECIDO',
        fornecedorSugeridoDoBanco: extractCounterpartyHint(mov),
      });
      continue;
    }

    // H1) Regra explícita cadastrada em regras_classificacao (compartilhada Muse + Telegram)
    const bankKeyNorm = normalizeText(bancoNome).replace(/[^A-Z0-9]/g, '');
    const fornNormKey = normalizeText(fornMatch.fornecedor);
    let regraHit = null;
    let regraScore = -1;
    for (const r of regrasClassificacao) {
      if (r.ativa === false) continue;
      if (normalizeText(r.fornecedor_norm || r.fornecedor_nome) !== fornNormKey) continue;
      const rDir = String(r.direcao || 'AMBOS').toUpperCase();
      if (rDir !== 'AMBOS' && rDir !== mov.direcao) continue;
      const rBank = r.banco_norm ? normalizeText(r.banco_norm).replace(/[^A-Z0-9]/g, '') : null;
      if (rBank && rBank !== bankKeyNorm) continue;
      const sc = (rBank ? 10 : 0) + (rDir === mov.direcao ? 5 : 1);
      if (sc > regraScore) {
        regraScore = sc;
        regraHit = r;
      }
    }
    if (regraHit) {
      if (regraHit.somente_sugerir) {
        contadores.DUVIDA += 1;
        itens.push({
          ...mov,
          situacao: 'DUVIDA',
          motivoDuvida: 'REGRA_SOMENTE_SUGERIR',
          fornecedorIdentificado: fornMatch.fornecedor,
          sugestaoRegra: {
            empresa: regraHit.empresa,
            conta_contabil_id: regraHit.conta_contabil_id,
            centro_custo_id: regraHit.centro_custo_id || null,
          },
        });
        continue;
      }
      contadores.PROPOR_NOVO += 1;
      itens.push({
        ...mov,
        situacao: 'PROPOR_NOVO',
        propostaNovo: {
          tipo: mov.direcao === 'CREDITO' ? 'RECEITA' : 'DESPESA',
          fornecedor: fornMatch.fornecedor,
          empresa: regraHit.empresa,
          conta_contabil_id: regraHit.conta_contabil_id,
          centro_custo_id: regraHit.centro_custo_id || null,
          descricao: mov.textoBanco,
          origemClassificacao: 'REGRA_CLASSIFICACAO',
        },
      });
      continue;
    }

    const hist = inferFromSupplierHistory(fornMatch.fornecedor, mov.direcao, historicoFornecedores);
    if (hist.consistente && hist.sugestao?.conta_contabil_id && hist.sugestao?.empresa) {
      contadores.PROPOR_NOVO += 1;
      itens.push({
        ...mov,
        situacao: 'PROPOR_NOVO',
        propostaNovo: {
          tipo: mov.direcao === 'CREDITO' ? 'RECEITA' : 'DESPESA',
          fornecedor: fornMatch.fornecedor,
          origemFornecedor: fornMatch.origem,
          empresa: fornMatch.apelidoEmpresa || hist.sugestao.empresa,
          conta_contabil_id: fornMatch.apelidoContaContabilId || hist.sugestao.conta_contabil_id,
          conta_contabil_nome: hist.sugestao.conta_contabil_nome || null,
          centro_custo_id: hist.sugestao.centro_custo_id || null,
          descricao: hist.sugestao.descricaoExemplo || mov.textoBanco.slice(0, 120),
          baseHistoricoQtd: hist.totalHistorico,
        },
      });
      continue;
    }

    contadores.DUVIDA += 1;
    itens.push({
      ...mov,
      situacao: 'DUVIDA',
      motivoDuvida: hist.totalHistorico > 0 ? 'HISTORICO_MULTIPLO' : 'SEM_HISTORICO',
      fornecedorEncontrado: fornMatch.fornecedor,
      origemFornecedor: fornMatch.origem,
      opcoesHistorico: hist.opcoes,
    });
  }

  return {
    banco: bancoNome,
    contaId: parsedOfx.contaSistema?.id || null,
    periodo: parsedOfx.periodo,
    saldoFinalOfx: parsedOfx.saldoFinalOfx,
    resumoOfx: parsedOfx.resumo,
    contadores,
    itens,
  };
}
