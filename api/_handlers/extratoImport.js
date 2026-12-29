/**
 * Motor unificado de importação de extratos bancários (OFX/PDF) para Muse (WhatsApp) e Agente Telegram.
 * Implementa as Seções 2, 5, 6, 7, 8, 9 e 10 do PRD:
 *   - POST /api?route=importar-extrato-previa
 *   - POST /api?route=importar-extrato-responder
 *   - POST /api?route=importar-extrato-confirmar
 *
 * Regras rígidas no backend:
 *   1. Nunca cria fornecedor, conta contábil, empresa, banco ou centro de custo sem autorização.
 *   2. Nada é gravado na prévia; gravação é atômica (tudo ou nada) via transaction().
 *   3. Aprovação verificada fora do modelo de IA (código enviado ao Telegram do Odair ou sessão JWT/Telegram autenticada).
 */

import crypto from 'node:crypto';
import { sql, transaction } from '../_db.js';
import { handleError } from '../_utils.js';
import { parseOfxExtrato, isOfxContent, normalizeText } from '../_lib/extratoOfx.js';
import { parsePdfExtrato } from '../_lib/extratoPdf.js';
import { conciliarExtratoOfx, extractCounterpartyHint } from '../_lib/extratoConciliacao.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bankNormExpr = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

function safeCodeEqual(a, b) {
  const sa = String(a || '').trim();
  const sb = String(b || '').trim();
  if (!sa || !sb || sa.length !== sb.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sa), Buffer.from(sb));
}

function generateApprovalCode() {
  return String(crypto.randomInt(100000, 999999));
}

async function notifyOdairApprovalCode({ bancoNome, periodo, contadores, approvalCode, sessionId, canal }) {
  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const allowedRaw = String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').trim();
  if (!botToken || !allowedRaw) return { sent: false, reason: 'telegram_not_configured' };

  const chatIds = allowedRaw.split(',').map((x) => x.trim()).filter(Boolean);
  if (chatIds.length === 0) return { sent: false, reason: 'no_allowed_chat' };

  const text = [
    `🔐 *Código de Aprovação — Importação de Extrato (${canal.toUpperCase()})*`,
    `• Conta: *${bancoNome}*`,
    `• Período: ${periodo?.inicio || '?'} a ${periodo?.fim || '?'}`,
    `• Já pagos: ${contadores.JA_PAGO} | Baixas: ${contadores.PROPOR_BAIXA} | Novos: ${contadores.PROPOR_NOVO} | Transf.: ${contadores.TRANSFERENCIA} | Dúvidas: ${contadores.DUVIDA}`,
    `• Sessão: \`${String(sessionId).slice(0, 8)}\``,
    '',
    `Código para confirmar (não compartilhe com terceiros): *${approvalCode}*`,
  ].join('\n');

  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatIds[0],
        text,
        parse_mode: 'Markdown',
      }),
    });
    return { sent: res.ok };
  } catch (err) {
    console.warn('[extratoImport] Falha ao enviar código de aprovação no Telegram:', err?.message || err);
    return { sent: false };
  }
}

async function loadSystemReferenceData(uid) {
  const [banks, suppliers, contasContabeis, empresas, centrosCusto] = await Promise.all([
    sql`SELECT id, nome, agencia, conta, saldo, limite, ativo FROM banks WHERE ativo = true ORDER BY nome ASC`,
    sql`SELECT id, nome, cnpj FROM suppliers ORDER BY nome ASC`,
    sql`SELECT id, codigo, nome, tipo FROM contas_contabeis WHERE ativo = true ORDER BY codigo ASC`,
    sql`SELECT id, nome FROM empresas WHERE ativo = true ORDER BY nome ASC`.catch?.(() => []) || [],
    sql`SELECT id, codigo, nome FROM centros_custo WHERE ativo = true ORDER BY codigo ASC`.catch?.(() => []) || [],
  ]);

  let apelidos = [];
  try {
    const rowsA = await sql`
      SELECT apelido_original AS apelido, apelido_normalizado, fornecedor_canonico, supplier_id, empresa, conta_contabil_id, centro_custo_id
      FROM fornecedor_apelidos
      WHERE uid = ${uid}
    `;
    apelidos = [...rowsA];
  } catch { /* tabela ainda sem dados */ }

  try {
    const rowsB = await sql`
      SELECT fornecedor, fornecedor_normalizado, empresa, conta_contabil_id
      FROM correcoes_aprendidas
      WHERE uid = ${uid}
    `;
    for (const r of rowsB) {
      apelidos.push({
        apelido: r.fornecedor,
        fornecedor_normalizado: r.fornecedor_normalizado,
        fornecedor_canonico: r.fornecedor,
        empresa: r.empresa,
        conta_contabil_id: r.conta_contabil_id,
      });
    }
  } catch { /* ignore */ }

  return { banks, suppliers, contasContabeis, empresas, centrosCusto, apelidos };
}

async function computeCurrentBankBalance(bancoNome) {
  const norm = bankNormExpr(bancoNome);
  const rows = await sql`
    SELECT
      b.id,
      b.nome,
      COALESCE(b.saldo, 0)::numeric AS saldo_base,
      (COALESCE(b.saldo, 0) + COALESCE(SUM(
        CASE
          WHEN t.status = 'PAGO' AND (t.tipo = 'RECEITA' OR (t.tipo = 'TRANSFERENCIA' AND t.valor > 0)) THEN ABS(t.valor) + COALESCE(t.juros, 0)
          WHEN t.status = 'PAGO' AND (t.tipo = 'DESPESA' OR (t.tipo = 'TRANSFERENCIA' AND t.valor < 0)) THEN -(ABS(t.valor) + COALESCE(t.juros, 0))
          ELSE 0
        END
      ), 0))::numeric AS saldo_atual
    FROM banks b
    LEFT JOIN transactions t
      ON t.deleted_at IS NULL
      AND UPPER(REGEXP_REPLACE(COALESCE(t.banco, ''), '[^a-zA-Z0-9]', '', 'g')) = UPPER(REGEXP_REPLACE(COALESCE(b.nome, ''), '[^a-zA-Z0-9]', '', 'g'))
    WHERE UPPER(REGEXP_REPLACE(COALESCE(b.nome, ''), '[^a-zA-Z0-9]', '', 'g')) = ${norm}
    GROUP BY b.id, b.nome, b.saldo
    LIMIT 1
  `;
  return rows[0] ? Math.round(Number(rows[0].saldo_atual || 0) * 100) / 100 : null;
}

/**
 * Núcleo reutilizável da Prévia (Etapas 1-3). Não grava transações no banco.
 */
export async function runExtratoPrevia({
  uid,
  canal = 'muse',
  arquivoNome = 'extrato.ofx',
  contentBase64 = null,
  contentText = null,
  sendTelegramCode = true,
}) {
  const rawBuffer = contentBase64
    ? Buffer.from(String(contentBase64), 'base64')
    : Buffer.from(String(contentText || ''), 'utf8');

  if (rawBuffer.length < 32) {
    return { ok: false, status: 400, error: 'Conteúdo do extrato ausente ou inválido.' };
  }

  const arquivoHash = crypto.createHash('sha256').update(rawBuffer).digest('hex');
  const ref = await loadSystemReferenceData(uid);

  let parsedOfx;
  let formatoDetectado = 'OFX';
  try {
    if (isOfxContent(rawBuffer)) {
      parsedOfx = parseOfxExtrato(rawBuffer, ref.banks);
      formatoDetectado = 'OFX';
    } else {
      parsedOfx = await parsePdfExtrato(rawBuffer, ref.banks);
      formatoDetectado = 'PDF';
      // Trava obrigatória da Seção 4 do PRD: no PDF, a soma das linhas TEM que fechar com o saldo antes de propor!
      if (!parsedOfx.saldoFechou) {
        return {
          ok: false,
          status: 422,
          error: `Leitura do PDF não fechou com o saldo final do extrato (diferença: R$ ${Number(parsedOfx.diferencaSaldo || 0).toFixed(2)}). Envie o arquivo OFX desta conta para importação 100% exata.`,
          saldo_anterior: parsedOfx.saldoAnterior,
          saldo_final_pdf: parsedOfx.saldoFinalOfx,
          diferenca_saldo: parsedOfx.diferencaSaldo,
          linhas_lidas: parsedOfx.movimentos.length,
        };
      }
    }
  } catch (err) {
    return { ok: false, status: 400, error: err?.message || 'Falha ao ler arquivo de extrato (OFX/PDF).' };
  }

  if (!parsedOfx.contaSistema?.id) {
    return {
      ok: false,
      status: 400,
      error: `Conta bancária do arquivo (Banco ${parsedOfx.bankId || '?'} / Conta ${parsedOfx.acctId || '?'}) não está cadastrada em Bancos. Cadastre-a antes de importar.`,
    };
  }

  const bancoNome = parsedOfx.contaSistema.nome;
  const bankNorm = bankNormExpr(bancoNome);
  const dtInicio = parsedOfx.periodo.inicio || '2026-01-01';
  const dtFim = parsedOfx.periodo.fim || '2099-12-31';

  const [pagosNoBanco, pendentesAbertos, historicoFornecedores, sessaoAnteriorConfirmada, regrasClassificacao] = await Promise.all([
    sql`
      SELECT id, fornecedor, descricao, empresa, tipo, valor, juros, pagamento, vencimento,
             ofx_fitid, ordem_extrato, lote_pagamento_id, lote_pagamento_descricao
      FROM transactions
      WHERE deleted_at IS NULL
        AND status = 'PAGO'
        AND UPPER(REGEXP_REPLACE(COALESCE(banco, ''), '[^a-zA-Z0-9]', '', 'g')) = ${bankNorm}
        AND COALESCE(pagamento, vencimento) >= ${dtInicio}
        AND COALESCE(pagamento, vencimento) <= ${dtFim}
    `,
    sql`
      SELECT id, fornecedor, descricao, empresa, tipo, valor, vencimento, numero_boleto, conta_contabil_id
      FROM transactions
      WHERE deleted_at IS NULL
        AND status != 'PAGO'
        AND pagamento IS NULL
        AND tipo != 'TRANSFERENCIA'
    `,
    sql`
      SELECT t.fornecedor, t.tipo, t.empresa, t.conta_contabil_id, c.nome AS conta_contabil_nome, t.centro_custo_id, t.descricao
      FROM transactions t
      LEFT JOIN contas_contabeis c ON c.id = t.conta_contabil_id
      WHERE t.deleted_at IS NULL
        AND t.tipo != 'TRANSFERENCIA'
        AND t.vencimento >= CURRENT_DATE - INTERVAL '180 days'
      ORDER BY t.created_at DESC
      LIMIT 4000
    `,
    sql`
      SELECT id, created_at FROM extrato_import_sessions
      WHERE uid = ${uid} AND arquivo_hash = ${arquivoHash} AND status = 'CONFIRMADO'
      ORDER BY created_at DESC LIMIT 1
    `,
    sql`
      SELECT id, banco_norm, banco_nome, fornecedor_norm, fornecedor_nome, direcao,
             empresa, conta_contabil_id, centro_custo_id, somente_sugerir, ativa
      FROM regras_classificacao
      WHERE uid = ${uid} AND ativa = true
    `.catch(() => []),
  ]);

  const previa = conciliarExtratoOfx({
    parsedOfx,
    pagosNoBanco,
    pendentesAbertos,
    fornecedores: ref.suppliers,
    historicoFornecedores,
    apelidosFornecedores: ref.apelidos,
    regrasClassificacao,
  });

  // Seção 7: para cada TRANSFERENCIA detectada, checa se a contrapartida já existe na conta destino
  for (const item of previa.itens) {
    if (item.situacao !== 'TRANSFERENCIA' || !item.transferencia) continue;
    const parceiroNorm = bankNormExpr(item.transferencia.contaParceira);
    const parExistente = await sql`
      SELECT id, valor, pagamento, banco
      FROM transactions
      WHERE deleted_at IS NULL
        AND status = 'PAGO'
        AND UPPER(REGEXP_REPLACE(COALESCE(banco, ''), '[^a-zA-Z0-9]', '', 'g')) = ${parceiroNorm}
        AND COALESCE(pagamento, vencimento) = ${item.data}
        AND ABS(ABS(valor) - ${item.valorAbs}) < 0.02
      LIMIT 1
    `;
    const sessaoParceiro = await sql`
      SELECT id, periodo_inicio, periodo_fim, status
      FROM extrato_import_sessions
      WHERE uid = ${uid}
        AND UPPER(REGEXP_REPLACE(COALESCE(banco_nome, ''), '[^a-zA-Z0-9]', '', 'g')) = ${parceiroNorm}
        AND periodo_inicio <= ${item.data}
        AND periodo_fim >= ${item.data}
      ORDER BY created_at DESC LIMIT 1
    `;
    item.transferencia.parExistenteNoDestino = parExistente.length > 0 ? parExistente[0].id : null;
    item.transferencia.extratoDestinoEnviado = sessaoParceiro.length > 0;
    item.transferencia.aguardandoExtratoDestino = parExistente.length === 0 && sessaoParceiro.length === 0;
  }

  const saldoAtualSistema = await computeCurrentBankBalance(bancoNome);
  const impactoNovos = Math.round(
    previa.itens
      .filter((i) => i.situacao !== 'JA_PAGO')
      .reduce((acc, i) => acc + Number(i.valor || 0), 0) * 100
  ) / 100;
  const saldoProjetadoPosImportacao = saldoAtualSistema !== null
    ? Math.round((saldoAtualSistema + impactoNovos) * 100) / 100
    : null;

  const approvalCode = generateApprovalCode();
  const inserted = await sql`
    INSERT INTO extrato_import_sessions (
      uid, canal, arquivo_nome, arquivo_hash, formato,
      banco_id, banco_nome, periodo_inicio, periodo_fim,
      saldo_final_extrato, status, approval_code, previa
    ) VALUES (
      ${uid}, ${String(canal || 'muse').slice(0, 32)}, ${String(arquivoNome || 'extrato.ofx').slice(0, 255)},
      ${arquivoHash}, ${formatoDetectado},
      ${parsedOfx.contaSistema.id}, ${bancoNome},
      ${parsedOfx.periodo.inicio}, ${parsedOfx.periodo.fim},
      ${parsedOfx.saldoFinalOfx}, 'PREVIA', ${approvalCode}, ${JSON.stringify(previa)}::jsonb
    )
    RETURNING id, created_at
  `;

  const sessionId = inserted[0].id;
  let approvalNotification = { sent: false };
  const temAlgoParaGravar =
    previa.contadores.PROPOR_BAIXA > 0 ||
    previa.contadores.PROPOR_NOVO > 0 ||
    previa.contadores.TRANSFERENCIA > 0 ||
    previa.contadores.DUVIDA > 0;

  if (sendTelegramCode && temAlgoParaGravar && canal !== 'telegram') {
    approvalNotification = await notifyOdairApprovalCode({
      bancoNome,
      periodo: previa.periodo,
      contadores: previa.contadores,
      approvalCode,
      sessionId,
      canal,
    });
  }

  return {
    ok: true,
    session_id: sessionId,
    formato: formatoDetectado,
    avisos_futuros: parsedOfx.avisosFuturos || [],
    arquivo_ja_importado_antes: sessaoAnteriorConfirmada.length > 0,
    banco: bancoNome,
    banco_id: parsedOfx.contaSistema.id,
    agencia: parsedOfx.contaSistema.agencia || null,
    conta: parsedOfx.contaSistema.conta || parsedOfx.acctId,
    periodo: previa.periodo,
    resumo_ofx: previa.resumoOfx,
    contadores: previa.contadores,
    saldo: {
      saldo_atual_sistema: saldoAtualSistema,
      impacto_pendente_importacao: impactoNovos,
      saldo_projetado_sistema: saldoProjetadoPosImportacao,
      saldo_final_ofx: parsedOfx.saldoFinalOfx,
      rende_facil_liquido_periodo: parsedOfx.resumo.rendeFacilLiquido,
      aviso_bb_rende_facil: parsedOfx.resumo.totalRendeFacilIgnorados > 0
        ? 'No BB, o saldo real do sistema corresponde ao saldo da conta corrente somado ao saldo aplicado no BB Rende Fácil.'
        : null,
    },
    aprovacao_notificada_telegram: approvalNotification.sent,
    // IMPORTANTE (PRD Seção 10): NUNCA devolver approval_code aqui para o agente de IA!
    duvidas: previa.itens.filter((i) => i.situacao === 'DUVIDA'),
    transferencias: previa.itens.filter((i) => i.situacao === 'TRANSFERENCIA'),
    propostas_baixa: previa.itens.filter((i) => i.situacao === 'PROPOR_BAIXA'),
    propostas_novo: previa.itens.filter((i) => i.situacao === 'PROPOR_NOVO'),
    ja_pagos_count: previa.contadores.JA_PAGO,
  };
}

/**
 * Aplica respostas/correções do Odair sobre uma sessão em PREVIA.
 * Recusa qualquer fornecedor, conta contábil ou empresa que não exista no sistema (PRD Seção 2.1).
 */
export async function applyExtratoRespostas({ uid, sessionId, respostas = [], canal = 'muse' }) {
  if (!UUID_RE.test(String(sessionId || ''))) {
    return { ok: false, status: 400, error: 'session_id inválido.' };
  }
  const sessions = await sql`
    SELECT * FROM extrato_import_sessions WHERE id = ${sessionId} AND uid = ${uid} LIMIT 1
  `;
  if (sessions.length === 0) return { ok: false, status: 404, error: 'Sessão de importação não encontrada.' };
  const session = sessions[0];
  if (session.status === 'CONFIRMADO') {
    return { ok: false, status: 409, error: 'Esta sessão já foi confirmada e gravada.' };
  }

  const ref = await loadSystemReferenceData(uid);
  const previa = session.previa;
  const itens = Array.isArray(previa?.itens) ? previa.itens : [];
  const erros = [];
  let atualizados = 0;

  for (const resp of Array.isArray(respostas) ? respostas : []) {
    const item = itens.find(
      (i) =>
        (resp.fitid && i.fitid === String(resp.fitid)) ||
        (resp.ordem_extrato !== undefined && Number(i.ordemExtrato) === Number(resp.ordem_extrato))
    );
    if (!item) {
      erros.push(`Linha não encontrada na prévia (ordem=${resp.ordem_extrato ?? '-'}, fitid=${resp.fitid ?? '-'}).`);
      continue;
    }

    const acao = String(resp.acao || '').toUpperCase().trim();
    if (acao === 'IGNORAR') {
      item.situacao = 'IGNORADO_PELO_USUARIO';
      item.motivoIgnorado = String(resp.motivo || 'Ignorado pelo usuário').slice(0, 160);
      atualizados += 1;
      continue;
    }

    if (acao === 'BAIXAR') {
      const txId = String(resp.transaction_id || '').trim();
      if (!UUID_RE.test(txId)) {
        erros.push(`Linha ${item.ordemExtrato}: transaction_id inválido para baixa.`);
        continue;
      }
      const rows = await sql`
        SELECT id, fornecedor, descricao, empresa, valor, vencimento, numero_boleto, conta_contabil_id
        FROM transactions WHERE id = ${txId} AND deleted_at IS NULL AND status != 'PAGO'
      `;
      if (rows.length === 0) {
        erros.push(`Linha ${item.ordemExtrato}: título ${txId} não encontrado em aberto.`);
        continue;
      }
      item.situacao = 'PROPOR_BAIXA';
      item.propostaBaixa = rows[0];
      atualizados += 1;
      continue;
    }

    if (acao === 'CRIAR') {
      // Validação RÍGIDA no backend (Seção 2.1): fornecedor, conta contábil e empresa DEVEM existir!
      const fornInput = String(resp.fornecedor || item.propostaNovo?.fornecedor || item.fornecedorEncontrado || '').trim();
      const supplier = ref.suppliers.find((s) => normalizeText(s.nome) === normalizeText(fornInput));
      if (!supplier) {
        erros.push(`Linha ${item.ordemExtrato}: fornecedor "${fornInput}" não existe no cadastro. Escolha um existente ou autorize o cadastro primeiro.`);
        continue;
      }

      const ccRaw = resp.conta_contabil_id ?? resp.conta_contabil ?? item.propostaNovo?.conta_contabil_id;
      const cc = ref.contasContabeis.find(
        (c) =>
          String(c.id) === String(ccRaw) ||
          normalizeText(c.codigo) === normalizeText(ccRaw) ||
          normalizeText(c.nome) === normalizeText(ccRaw)
      );
      if (!cc) {
        erros.push(`Linha ${item.ordemExtrato}: conta contábil "${ccRaw || ''}" não existe no cadastro.`);
        continue;
      }

      const empInput = String(resp.empresa || item.propostaNovo?.empresa || '').trim();
      const empValida = ref.empresas.length > 0
        ? ref.empresas.find((e) => normalizeText(e.nome) === normalizeText(empInput))
        : (empInput ? { nome: empInput } : null);
      if (!empValida) {
        erros.push(`Linha ${item.ordemExtrato}: empresa "${empInput}" não existe no cadastro.`);
        continue;
      }

      let centroCustoId = null;
      if (resp.centro_custo_id) {
        const ccusto = ref.centrosCusto.find((c) => String(c.id) === String(resp.centro_custo_id));
        if (!ccusto) {
          erros.push(`Linha ${item.ordemExtrato}: centro de custo "${resp.centro_custo_id}" não existe.`);
          continue;
        }
        centroCustoId = ccusto.id;
      }

      item.situacao = 'PROPOR_NOVO';
      item.propostaNovo = {
        tipo: item.direcao === 'CREDITO' ? 'RECEITA' : 'DESPESA',
        fornecedor: supplier.nome,
        supplier_id: supplier.id,
        empresa: empValida.nome,
        conta_contabil_id: cc.id,
        conta_contabil_nome: `${cc.codigo} - ${cc.nome}`,
        centro_custo_id: centroCustoId,
        descricao: String(resp.descricao || item.propostaNovo?.descricao || item.textoBanco).trim().slice(0, 200),
        origemFornecedor: 'CONFIRMADO_ODAIR',
      };
      atualizados += 1;

      // Salva apelido compartilhado entre Muse e Telegram (PRD Seção 6.6)
      if (resp.salvar_apelido !== false) {
        const apelidoOrig = extractCounterpartyHint(item);
        const apelidoNorm = normalizeText(apelidoOrig);
        if (apelidoNorm.length >= 4 && apelidoNorm !== normalizeText(supplier.nome)) {
          await sql`
            INSERT INTO fornecedor_apelidos (uid, apelido_normalizado, apelido_original, fornecedor_canonico, supplier_id, empresa, conta_contabil_id, centro_custo_id, origem_agente)
            VALUES (${uid}, ${apelidoNorm}, ${apelidoOrig.slice(0, 255)}, ${supplier.nome}, ${supplier.id}, ${empValida.nome}, ${cc.id}, ${centroCustoId}, ${String(canal).slice(0, 32)})
            ON CONFLICT (uid, apelido_normalizado)
            DO UPDATE SET fornecedor_canonico = EXCLUDED.fornecedor_canonico, supplier_id = EXCLUDED.supplier_id, empresa = EXCLUDED.empresa, conta_contabil_id = EXCLUDED.conta_contabil_id, centro_custo_id = EXCLUDED.centro_custo_id, updated_at = NOW()
          `.catch?.(() => {});
        }
      }
      continue;
    }

    erros.push(`Linha ${item.ordemExtrato}: ação "${acao}" inválida (use CRIAR, BAIXAR ou IGNORAR).`);
  }

  // Recalcula contadores
  const contadores = { JA_PAGO: 0, PROPOR_BAIXA: 0, TRANSFERENCIA: 0, PROPOR_NOVO: 0, DUVIDA: 0, IGNORADO_PELO_USUARIO: 0 };
  for (const it of itens) {
    contadores[it.situacao] = (contadores[it.situacao] || 0) + 1;
  }
  previa.contadores = contadores;

  const mergedRespostas = {
    ...(session.respostas || {}),
    ultimaAtualizacao: new Date().toISOString(),
    totalRespostasAplicadas: (Number(session.respostas?.totalRespostasAplicadas || 0)) + atualizados,
  };

  await sql`
    UPDATE extrato_import_sessions
    SET previa = ${JSON.stringify(previa)}::jsonb,
        respostas = ${JSON.stringify(mergedRespostas)}::jsonb,
        updated_at = NOW()
    WHERE id = ${sessionId}
  `;

  return {
    ok: erros.length === 0,
    status: erros.length === 0 ? 200 : 400,
    session_id: sessionId,
    atualizados,
    erros,
    contadores,
    duvidas_restantes: itens.filter((i) => i.situacao === 'DUVIDA'),
  };
}

/**
 * Grava atomicamente (tudo ou nada) uma sessão de extrato APÓS aprovação verificada fora da IA.
 */
export async function confirmExtratoSession({
  uid,
  sessionId,
  approvalCode = '',
  verifiedByChannel = null, // 'web-jwt' | 'telegram-webhook' | null
  ignorarDuvidasRestantes = false,
  ignorarTransferenciasSemDestino = true,
}) {
  if (!UUID_RE.test(String(sessionId || ''))) {
    return { ok: false, status: 400, error: 'session_id inválido.' };
  }
  const sessions = await sql`
    SELECT * FROM extrato_import_sessions WHERE id = ${sessionId} AND uid = ${uid} LIMIT 1
  `;
  if (sessions.length === 0) return { ok: false, status: 404, error: 'Sessão de importação não encontrada.' };
  const session = sessions[0];
  if (session.status === 'CONFIRMADO') {
    return { ok: true, status: 200, ja_confirmado: true, resultado: session.resultado };
  }

  // Aprovação verificada fora do modelo de IA (PRD Seção 10)
  const isTrustedChannel = verifiedByChannel === 'web-jwt' || verifiedByChannel === 'telegram-webhook';
  const isValidCode = Boolean(session.approval_code) && safeCodeEqual(approvalCode, session.approval_code);
  if (!isTrustedChannel && !isValidCode) {
    return {
      ok: false,
      status: 403,
      error: 'Aprovação verificada obrigatória: informe o código de 6 dígitos enviado diretamente ao Telegram do Odair ou aprove pela conta autenticada.',
    };
  }

  const previa = session.previa || {};
  const itens = Array.isArray(previa.itens) ? previa.itens : [];
  const duvidasAbertas = itens.filter((i) => i.situacao === 'DUVIDA');
  if (duvidasAbertas.length > 0 && !ignorarDuvidasRestantes) {
    return {
      ok: false,
      status: 400,
      error: `Ainda existem ${duvidasAbertas.length} dúvida(s) sem resposta. Responda com importar-extrato-responder antes de confirmar.`,
      duvidas_restantes: duvidasAbertas.length,
    };
  }

  const ref = await loadSystemReferenceData(uid);
  const supplierSet = new Set(ref.suppliers.map((s) => normalizeText(s.nome)));
  const ccSet = new Set(ref.contasContabeis.map((c) => Number(c.id)));
  const bancoNome = session.banco_nome;
  const bankNorm = bankNormExpr(bancoNome);

  const resumoExec = {
    gravados_novos: 0,
    baixados: 0,
    transferencias_gravadas: 0,
    transferencias_em_espera: 0,
    ordem_ajustada_existentes: 0,
    ignorados: 0,
    created_ids: [],
    paid_ids: [],
  };

  await transaction(async (client) => {
    for (const item of itens) {
      // 1) JA_PAGO -> apenas sincroniza ordem_extrato e ofx_fitid no registro existente (sem alterar valor!)
      if (item.situacao === 'JA_PAGO') {
        if (item.transactionId) {
          await client.query(
            `UPDATE transactions
             SET ordem_extrato = $1,
                 ofx_fitid = COALESCE(ofx_fitid, $2),
                 conciliado_ofx = true
             WHERE id = $3 AND deleted_at IS NULL`,
            [item.ordemExtrato, item.fitid || null, item.transactionId]
          );
          resumoExec.ordem_ajustada_existentes += 1;
        } else if (item.loteId) {
          await client.query(
            `UPDATE transactions
             SET ordem_extrato = $1,
                 conciliado_ofx = true
             WHERE lote_pagamento_id = $2 AND deleted_at IS NULL`,
            [item.ordemExtrato, item.loteId]
          );
          resumoExec.ordem_ajustada_existentes += 1;
        } else if (Array.isArray(item.transactionIds) && item.transactionIds.length >= 2) {
          const loteAutoId = crypto.randomUUID();
          const descAuto = String(item.textoBanco || `Lote agrupado (${item.transactionIds.length} itens)`).slice(0, 160);
          await client.query(
            `UPDATE transactions
             SET ordem_extrato = $1,
                 conciliado_ofx = true,
                 lote_pagamento_id = COALESCE(lote_pagamento_id, $2),
                 lote_pagamento_descricao = COALESCE(lote_pagamento_descricao, $3)
             WHERE id = ANY($4::uuid[]) AND deleted_at IS NULL`,
            [item.ordemExtrato, loteAutoId, descAuto, item.transactionIds]
          );
          resumoExec.ordem_ajustada_existentes += 1;
        } else {
          resumoExec.ignorados += 1;
        }
        continue;
      }

      if (item.situacao === 'IGNORADO_PELO_USUARIO' || item.situacao === 'DUVIDA') {
        resumoExec.ignorados += 1;
        continue;
      }

      // Trava de duplicidade por FITID no banco antes de qualquer escrita
      if (item.fitid) {
        const dup = await client.query(
          `SELECT id FROM transactions
           WHERE deleted_at IS NULL
             AND UPPER(REGEXP_REPLACE(COALESCE(banco, ''), '[^a-zA-Z0-9]', '', 'g')) = $1
             AND ofx_fitid = $2
           LIMIT 1`,
          [bankNorm, item.fitid]
        );
        if (dup.rows.length > 0) {
          resumoExec.ignorados += 1;
          continue;
        }
      }

      // 2a) PROPOR_BAIXA em lote -> baixa vários títulos pendentes agrupados em 1 linha no extrato
      if (item.situacao === 'PROPOR_BAIXA' && Array.isArray(item.propostaBaixaLote?.ids) && item.propostaBaixaLote.ids.length >= 2) {
        const loteId = crypto.randomUUID();
        const descLote = String(item.propostaBaixaLote.descricao_lote || item.textoBanco || `Lote (${item.propostaBaixaLote.ids.length} itens)`).slice(0, 160);
        const upd = await client.query(
          `UPDATE transactions
           SET status = 'PAGO',
               pagamento = $1,
               banco = $2,
               lote_pagamento_id = $3,
               lote_pagamento_descricao = $4,
               ordem_extrato = $5,
               conciliado_ofx = true,
               paid_at = NOW(),
               updated_at = NOW(),
               updated_by = $6
           WHERE id = ANY($7::uuid[]) AND deleted_at IS NULL AND status != 'PAGO'
           RETURNING id, fornecedor, valor, banco, pagamento`,
          [item.data, bancoNome, loteId, descLote, item.ordemExtrato, uid, item.propostaBaixaLote.ids]
        );
        if (upd.rows.length > 0) {
          resumoExec.baixados += upd.rows.length;
          resumoExec.paid_ids.push(...upd.rows.map((r) => String(r.id)));
          await client.query(
            `INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_novos)
             VALUES ($1, 'EXTRATO_BAIXA_LOTE', 'transactions', $2, $3)`,
            [uid, String(loteId), JSON.stringify({ lote_pagamento_id: loteId, descricao_lote: descLote, qtd: upd.rows.length, ids: upd.rows.map((r) => r.id), session_id: sessionId, canal: session.canal })]
          );
        } else {
          resumoExec.ignorados += 1;
        }
        continue;
      }

      // 2) PROPOR_BAIXA -> baixa título pendente sem criar outro
      if (item.situacao === 'PROPOR_BAIXA' && item.propostaBaixa?.id) {
        const upd = await client.query(
          `UPDATE transactions
           SET status = 'PAGO',
               pagamento = $1,
               banco = $2,
               ofx_fitid = $3,
               ordem_extrato = $4,
               conciliado_ofx = true,
               paid_at = NOW(),
               updated_at = NOW(),
               updated_by = $5
           WHERE id = $6 AND deleted_at IS NULL AND status != 'PAGO'
           RETURNING id, fornecedor, valor, banco, pagamento`,
          [item.data, bancoNome, item.fitid || null, item.ordemExtrato, uid, item.propostaBaixa.id]
        );
        if (upd.rows.length > 0) {
          resumoExec.baixados += 1;
          resumoExec.paid_ids.push(String(upd.rows[0].id));
          await client.query(
            `INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_novos)
             VALUES ($1, 'EXTRATO_BAIXA', 'transactions', $2, $3)`,
            [uid, String(upd.rows[0].id), JSON.stringify({ ...upd.rows[0], session_id: sessionId, canal: session.canal })]
          );
        } else {
          resumoExec.ignorados += 1;
        }
        continue;
      }

      // 3) PROPOR_NOVO -> valida fornecedor e conta contábil existentes e insere como PAGO
      if (item.situacao === 'PROPOR_NOVO' && item.propostaNovo) {
        const p = item.propostaNovo;
        if (!supplierSet.has(normalizeText(p.fornecedor))) {
          throw new Error(`Fornecedor "${p.fornecedor}" não existe no cadastro (linha ${item.ordemExtrato}).`);
        }
        if (!ccSet.has(Number(p.conta_contabil_id))) {
          throw new Error(`Conta contábil ${p.conta_contabil_id} não existe no cadastro (linha ${item.ordemExtrato}).`);
        }
        const ins = await client.query(
          `INSERT INTO transactions (
            uid, tipo, fornecedor, descricao, empresa,
            vencimento, pagamento, valor, juros, status,
            banco, conta_contabil_id, centro_custo_id,
            ofx_fitid, ordem_extrato, conciliado_ofx,
            created_by, paid_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $6, ROUND($7::numeric, 2), 0, 'PAGO',
            $8, $9, $10,
            $11, $12, true,
            $1, NOW()
          ) RETURNING id, fornecedor, valor, banco, pagamento`,
          [
            uid,
            p.tipo === 'RECEITA' ? 'RECEITA' : 'DESPESA',
            p.fornecedor,
            String(p.descricao || item.textoBanco).slice(0, 300),
            p.empresa,
            item.data,
            item.valorAbs,
            bancoNome,
            Number(p.conta_contabil_id),
            p.centro_custo_id ? Number(p.centro_custo_id) : null,
            item.fitid || null,
            item.ordemExtrato,
          ]
        );
        resumoExec.gravados_novos += 1;
        resumoExec.created_ids.push(String(ins.rows[0].id));
        await client.query(
          `INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_novos)
           VALUES ($1, 'EXTRATO_CREATE', 'transactions', $2, $3)`,
          [uid, String(ins.rows[0].id), JSON.stringify({ ...ins.rows[0], session_id: sessionId, canal: session.canal })]
        );
        continue;
      }

      // 4) TRANSFERENCIA entre contas cadastradas (Seção 7)
      if (item.situacao === 'TRANSFERENCIA' && item.transferencia) {
        const t = item.transferencia;
        if (t.aguardandoExtratoDestino && ignorarTransferenciasSemDestino) {
          resumoExec.transferencias_em_espera += 1;
          continue;
        }
        // Verifica se este lado já existe na conta atual (por valor + data + tipo TRANSFERENCIA)
        const jaExisteAqui = await client.query(
          `SELECT id FROM transactions
           WHERE deleted_at IS NULL AND tipo = 'TRANSFERENCIA'
             AND UPPER(REGEXP_REPLACE(COALESCE(banco, ''), '[^a-zA-Z0-9]', '', 'g')) = $1
             AND COALESCE(pagamento, vencimento) = $2
             AND ABS(ABS(valor) - $3) < 0.02
           LIMIT 1`,
          [bankNorm, item.data, item.valorAbs]
        );
        if (jaExisteAqui.rows.length > 0) {
          await client.query(
            `UPDATE transactions SET ordem_extrato = $1, ofx_fitid = COALESCE(ofx_fitid, $2), conciliado_ofx = true WHERE id = $3`,
            [item.ordemExtrato, item.fitid || null, jaExisteAqui.rows[0].id]
          );
          resumoExec.ordem_ajustada_existentes += 1;
          continue;
        }

        const origem = t.contaOrigem;
        const destino = t.contaDestino;
        const isOrigemAtual = bankNormExpr(origem) === bankNorm;
        const desc = `Transferência entre contas (${origem} → ${destino})`;

        // Insere saída na origem (negativo) e entrada no destino (positivo), sem duplicar o parceiro se já existir
        const insOrigem = await client.query(
          `INSERT INTO transactions (
            uid, tipo, fornecedor, descricao, empresa,
            vencimento, pagamento, valor, juros, status,
            banco, ofx_fitid, ordem_extrato, conciliado_ofx, created_by, paid_at
          ) VALUES (
            $1, 'TRANSFERENCIA', $2, $3, 'TRANSFERENCIA',
            $4, $4, -ROUND($5::numeric, 2), 0, 'PAGO',
            $6, $7, $8, true, $1, NOW()
          ) RETURNING id`,
          [uid, `TRANSF: ${destino}`, desc, item.data, item.valorAbs, origem, isOrigemAtual ? (item.fitid || null) : null, isOrigemAtual ? item.ordemExtrato : null]
        );
        resumoExec.created_ids.push(String(insOrigem.rows[0].id));

        if (!t.parExistenteNoDestino) {
          const insDest = await client.query(
            `INSERT INTO transactions (
              uid, tipo, fornecedor, descricao, empresa,
              vencimento, pagamento, valor, juros, status,
              banco, ofx_fitid, ordem_extrato, conciliado_ofx, created_by, paid_at
            ) VALUES (
              $1, 'TRANSFERENCIA', $2, $3, 'TRANSFERENCIA',
              $4, $4, ROUND($5::numeric, 2), 0, 'PAGO',
              $6, $7, $8, true, $1, NOW()
            ) RETURNING id`,
            [uid, `TRANSF: ${origem}`, desc, item.data, item.valorAbs, destino, !isOrigemAtual ? (item.fitid || null) : null, !isOrigemAtual ? item.ordemExtrato : null]
          );
          if (insDest.rows[0]?.id) resumoExec.created_ids.push(String(insDest.rows[0].id));
        }

        resumoExec.transferencias_gravadas += 1;
        await client.query(
          `INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_novos)
           VALUES ($1, 'EXTRATO_TRANSFER', 'transactions', $2, $3)`,
          [uid, String(insOrigem.rows[0].id), JSON.stringify({ origem, destino, valor: item.valorAbs, data: item.data, session_id: sessionId })]
        );
      }
    }

    await client.query(
      `UPDATE extrato_import_sessions
       SET status = 'CONFIRMADO',
           approved_by_channel = $1,
           approved_at = NOW(),
           resultado = $2::jsonb,
           updated_at = NOW()
       WHERE id = $3`,
      [verifiedByChannel || 'telegram-code', JSON.stringify(resumoExec), sessionId]
    );
  });

  const saldoFinalSistema = await computeCurrentBankBalance(bancoNome);

  return {
    ok: true,
    status: 200,
    session_id: sessionId,
    banco: bancoNome,
    resultado: resumoExec,
    saldo_conferido: {
      saldo_sistema_agora: saldoFinalSistema,
      saldo_final_ofx: session.saldo_final_extrato !== null ? Number(session.saldo_final_extrato) : null,
    },
  };
}

// ── HTTP Handlers ────────────────────────────────────────────────────────────

function resolveRequestUid(req) {
  return req.authUid || process.env.APP_UID || 'odair';
}

export async function handleImportarExtratoPrevia(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const uid = resolveRequestUid(req);
    const body = req.body || {};
    const canal = req.isMuseAuth ? 'muse' : (body.canal || 'web');
    const out = await runExtratoPrevia({
      uid,
      canal,
      arquivoNome: body.arquivo_nome || body.filename || 'extrato.ofx',
      contentBase64: body.content_base64 || body.base64 || null,
      contentText: body.content_text || body.ofx_text || null,
      sendTelegramCode: canal === 'muse',
    });
    return res.status(out.status || (out.ok ? 200 : 400)).json(out);
  } catch (e) {
    return handleError(res, e, 'extratoImport.js handleImportarExtratoPrevia');
  }
}

export async function handleImportarExtratoResponder(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const uid = resolveRequestUid(req);
    const body = req.body || {};
    const canal = req.isMuseAuth ? 'muse' : (body.canal || 'web');
    const out = await applyExtratoRespostas({
      uid,
      sessionId: body.session_id,
      respostas: body.respostas || [],
      canal,
    });
    return res.status(out.status || (out.ok ? 200 : 400)).json(out);
  } catch (e) {
    return handleError(res, e, 'extratoImport.js handleImportarExtratoResponder');
  }
}

export async function handleImportarExtratoConfirmar(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const uid = resolveRequestUid(req);
    const body = req.body || {};
    const verifiedByChannel = req.isMuseAuth ? null : (req.authUid ? 'web-jwt' : null);
    const out = await confirmExtratoSession({
      uid,
      sessionId: body.session_id,
      approvalCode: body.approval_code || body.codigo_aprovacao || '',
      verifiedByChannel,
      ignorarDuvidasRestantes: Boolean(body.ignorar_duvidas_restantes),
      ignorarTransferenciasSemDestino: body.ignorar_transferencias_sem_destino !== false,
    });
    return res.status(out.status || (out.ok ? 200 : 400)).json(out);
  } catch (e) {
    return handleError(res, e, 'extratoImport.js handleImportarExtratoConfirmar');
  }
}

/**
 * Desfaz uma sessão de importação de extrato já CONFIRMADA em transação atômica:
 * - Soft-delete em todos os lançamentos criados pela sessão
 * - Estorna para PENDENTE todas as baixas realizadas pela sessão
 * - Marca a sessão como DESFEITO e registra auditoria
 */
export async function desfazerExtratoSession({ uid, sessionId, motivo = 'Solicitado pelo usuário' }) {
  if (!sessionId) return { ok: false, status: 400, error: 'session_id é obrigatório.' };

  const sessRows = await sql`
    SELECT * FROM extrato_import_sessions
    WHERE id = ${sessionId} AND uid = ${uid}
    LIMIT 1
  `;
  if (sessRows.length === 0) return { ok: false, status: 404, error: 'Sessão de importação não encontrada.' };
  const session = sessRows[0];
  if (session.status === 'DESFEITO') {
    return { ok: false, status: 409, error: 'Esta importação de extrato já foi desfeita anteriormente.' };
  }
  if (session.status !== 'CONFIRMADO') {
    return { ok: false, status: 400, error: `Só é possível desfazer sessões com status CONFIRMADO (status atual: ${session.status}).` };
  }

  const resultado = session.resultado || {};
  let createdIds = Array.isArray(resultado.created_ids) ? [...new Set(resultado.created_ids)] : [];
  let paidIds = Array.isArray(resultado.paid_ids) ? [...new Set(resultado.paid_ids)] : [];

  // Fallback para sessões antigas (antes de created_ids/paid_ids): recupera via audit_logs
  if (createdIds.length === 0 && paidIds.length === 0) {
    const auditRows = await sql`
      SELECT action, record_id, dados_novos
      FROM audit_logs
      WHERE tabela = 'transactions'
        AND dados_novos->>'session_id' = ${String(sessionId)}
    `;
    for (const r of auditRows) {
      if (r.action === 'EXTRATO_CREATE' || r.action === 'EXTRATO_TRANSFER') {
        if (r.record_id) createdIds.push(String(r.record_id));
      } else if (r.action === 'EXTRATO_BAIXA') {
        if (r.record_id) paidIds.push(String(r.record_id));
      } else if (r.action === 'EXTRATO_BAIXA_LOTE' && Array.isArray(r.dados_novos?.ids)) {
        paidIds.push(...r.dados_novos.ids.map(String));
      }
    }
    createdIds = [...new Set(createdIds)];
    paidIds = [...new Set(paidIds)];
  }

  const rollbackResumo = {
    criados_excluidos: 0,
    baixados_estornados: 0,
    motivo: String(motivo || 'Solicitado pelo usuário').slice(0, 240),
  };

  try {
    await transaction(async (client) => {
      if (createdIds.length > 0) {
        const delRes = await client.query(
          `UPDATE transactions
           SET deleted_at = NOW(), updated_at = NOW(), updated_by = $1
           WHERE id = ANY($2::uuid[]) AND deleted_at IS NULL
           RETURNING id`,
          [uid, createdIds]
        );
        rollbackResumo.criados_excluidos = delRes.rows.length;
      }

      if (paidIds.length > 0) {
        const estRes = await client.query(
          `UPDATE transactions
           SET status = 'PENDENTE',
               pagamento = NULL,
               banco = NULL,
               ofx_fitid = NULL,
               ordem_extrato = NULL,
               conciliado_ofx = false,
               lote_pagamento_id = NULL,
               lote_pagamento_descricao = NULL,
               paid_at = NULL,
               updated_at = NOW(),
               updated_by = $1
           WHERE id = ANY($2::uuid[]) AND deleted_at IS NULL AND status = 'PAGO'
           RETURNING id`,
          [uid, paidIds]
        );
        rollbackResumo.baixados_estornados = estRes.rows.length;
      }

      const novoResultado = { ...resultado, desfeito_em: new Date().toISOString(), rollback: rollbackResumo };
      await client.query(
        `UPDATE extrato_import_sessions
         SET status = 'DESFEITO',
             resultado = $1::jsonb,
             updated_at = NOW()
         WHERE id = $2`,
        [JSON.stringify(novoResultado), sessionId]
      );

      await client.query(
        `INSERT INTO audit_logs (user_uid, action, tabela, record_id, dados_antigos, dados_novos)
         VALUES ($1, 'EXTRATO_DESFEITO', 'extrato_import_sessions', $2, $3, $4)`,
        [uid, String(sessionId), JSON.stringify({ status: session.status, banco: session.banco_nome }), JSON.stringify(rollbackResumo)]
      );
    });
  } catch (err) {
    if (String(err?.message || '').includes('PERIODO_FECHADO')) {
      return { ok: false, status: 409, error: err.message };
    }
    throw err;
  }

  const saldoFinalSistema = await computeCurrentBankBalance(session.banco_nome);
  return {
    ok: true,
    status: 200,
    session_id: sessionId,
    banco: session.banco_nome,
    rollback: rollbackResumo,
    saldo_sistema_agora: saldoFinalSistema,
  };
}

export async function handleImportarExtratoDesfazer(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const uid = resolveRequestUid(req);
    const body = req.body || {};
    const out = await desfazerExtratoSession({
      uid,
      sessionId: body.session_id,
      motivo: body.motivo || 'Solicitado pelo usuário',
    });
    return res.status(out.status || (out.ok ? 200 : 400)).json(out);
  } catch (e) {
    return handleError(res, e, 'extratoImport.js handleImportarExtratoDesfazer');
  }
}
