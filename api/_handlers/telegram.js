import { sql } from '../_db.js';
import { safeEqual, handleError } from '../_utils.js';
import { askCnFinancialAgent, clearPendingAction, loadPendingAction, savePendingAction } from './aiAssistant.js';
import { isOfxContent } from '../_lib/extratoOfx.js';
import { extractRawPdfText, isExtratoPdfText } from '../_lib/extratoPdf.js';
import { runExtratoPrevia } from './extratoImport.js';

const fmtBRL = (n) =>
  Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function markdownToTelegramHtml(text) {
  const escaped = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|\s)\*([^*\n]+?)\*(?=\s|[.,!?:;]|$)/g, '$1<b>$2</b>')
    .replace(/^[\t ]*\*\s+/gm, '• ');
}

async function sendChatAction(botToken, chatId, action = 'typing') {
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendChatAction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, action }),
    });
  } catch { /* ignore */ }
}

// Divide respostas longas em blocos para o Telegram (limite de 4096 caracteres por mensagem)
// em vez de cortar o texto e perder o final da resposta.
export function splitTelegramChunks(text, maxLen = 3500) {
  const s = String(text || '');
  if (s.length <= maxLen) return [s];
  const chunks = [];
  let rest = s;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n\n', maxLen);
    if (cut < maxLen * 0.4) cut = rest.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.4) cut = maxLen;
    const piece = rest.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    rest = rest.slice(cut).trimStart();
  }
  if (rest.trim()) chunks.push(rest.trim());
  return chunks.length ? chunks : [''];
}

function startTypingLoop(botToken, chatId, intervalMs = 4000) {
  const timer = setInterval(() => { sendChatAction(botToken, chatId, 'typing'); }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}

async function answerCallbackQuery(botToken, callbackQueryId, text = '') {
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackQueryId, text }),
    });
  } catch { /* ignore */ }
}

async function uploadComprovanteToStorage(dataBase64, fileName, mimeType) {
  const supabaseUrl = String(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey || !dataBase64) return null;
  try {
    const safeName = String(fileName || 'comprovante').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
    const objectPath = `${new Date().toISOString().slice(0, 10)}/${Date.now()}_${safeName}`;
    const buf = Buffer.from(dataBase64, 'base64');
    const resp = await fetch(`${supabaseUrl}/storage/v1/object/comprovantes/${objectPath}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        'Content-Type': mimeType || 'application/octet-stream',
        'x-upsert': 'true',
      },
      body: buf,
    });
    if (!resp.ok) return null;
    return `${supabaseUrl}/storage/v1/object/public/comprovantes/${objectPath}`;
  } catch {
    return null;
  }
}

async function sendTelegramMessage(botToken, chatId, text, replyMarkup = null) {
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const chunks = splitTelegramChunks(text, 3500);
  for (let i = 0; i < chunks.length; i += 1) {
    const chunk = chunks[i];
    const isLast = i === chunks.length - 1;
    const safeHtml = markdownToTelegramHtml(chunk);
    const useHtml = safeHtml.length <= 4096;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: useHtml ? safeHtml : chunk.slice(0, 4000),
        ...(useHtml ? { parse_mode: 'HTML' } : {}),
        ...(isLast && replyMarkup ? { reply_markup: replyMarkup } : {}),
        disable_web_page_preview: true,
      }),
    });
    if (!resp.ok) {
      const plain = String(chunk || '').replace(/\*\*/g, '').slice(0, 4000);
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text: plain,
          ...(isLast && replyMarkup ? { reply_markup: replyMarkup } : {}),
          disable_web_page_preview: true,
        }),
      }).catch(() => {});
    }
  }
}

async function sendTelegramDocument(botToken, chatId, filename, buffer, caption) {
  const url = `https://api.telegram.org/bot${botToken}/sendDocument`;
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', String(caption).slice(0, 900));
  const blob = new Blob([buffer], { type: 'application/pdf' });
  form.append('document', blob, filename);

  const resp = await fetch(url, { method: 'POST', body: form });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    console.error('[telegram] Erro ao enviar PDF:', resp.status, body.slice(0, 200));
  }
}

async function downloadTelegramFile(botToken, fileId) {
  const metaResp = await fetch(`https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(fileId)}`);
  if (!metaResp.ok) throw new Error('Falha ao obter metadados do arquivo no Telegram.');
  const meta = await metaResp.json();
  const filePath = meta?.result?.file_path;
  const fileSize = Number(meta?.result?.file_size || 0);
  if (!filePath) throw new Error('Arquivo não encontrado no Telegram.');
  if (fileSize > 8 * 1024 * 1024) throw new Error('Arquivo muito grande (limite: 8 MB).');

  const fileResp = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`);
  if (!fileResp.ok) throw new Error('Falha ao baixar arquivo do Telegram.');
  const arrayBuf = await fileResp.arrayBuffer();
  return Buffer.from(arrayBuf).toString('base64');
}

async function loadRecentHistory(chatId) {
  try {
    const rows = await sql`
      SELECT role, content
      FROM telegram_messages
      WHERE chat_id = ${chatId}
        AND created_at >= NOW() - INTERVAL '4 hours'
      ORDER BY created_at DESC, id DESC
      LIMIT 12
    `;
    return rows.reverse().map((r) => ({ role: r.role, text: r.content }));
  } catch {
    return [];
  }
}

async function saveMessagePair(chatId, userText, assistantText) {
  try {
    await sql`
      INSERT INTO telegram_messages (chat_id, role, content)
      VALUES
        (${chatId}, 'user', ${String(userText || '').slice(0, 1500)}),
        (${chatId}, 'assistant', ${String(assistantText || '').slice(0, 4000)})
    `;
  } catch (e) {
    console.warn('[telegram] Falha ao salvar histórico:', e?.message || e);
  }
}

// Evita respostas duplicadas quando o Telegram reenvia o mesmo update_id em retry
const processedUpdateIds = new Set();

// POST /api?route=telegram-webhook
export async function handleTelegramWebhook(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const webhookSecret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const allowedIdsRaw = String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').trim();

  if (!botToken || !webhookSecret) {
    return res.status(503).json({ error: 'Integração Telegram não configurada no servidor.' });
  }

  const receivedSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '');
  if (!safeEqual(receivedSecret, webhookSecret)) {
    return res.status(403).json({ error: 'Secret token inválido.' });
  }

  try {
    const update = req.body || {};
    if (update.update_id !== undefined && update.update_id !== null) {
      const uidKey = String(update.update_id);
      if (processedUpdateIds.has(uidKey)) {
        return res.status(200).json({ ok: true, duplicate_ignored: true });
      }
      processedUpdateIds.add(uidKey);
      if (processedUpdateIds.size > 500) {
        const first = processedUpdateIds.values().next().value;
        if (first) processedUpdateIds.delete(first);
      }
      // Deduplicação persistente entre instâncias serverless da Vercel
      const updateIdNum = Number(update.update_id);
      if (Number.isSafeInteger(updateIdNum)) {
        try {
          const claimed = await sql`
            INSERT INTO telegram_processed_updates (update_id)
            VALUES (${updateIdNum})
            ON CONFLICT (update_id) DO NOTHING
            RETURNING update_id
          `;
          if (claimed.length === 0) {
            return res.status(200).json({ ok: true, duplicate_ignored: true });
          }
          // Limpeza oportunista de registros antigos (> 7 dias) sem bloquear resposta
          sql`DELETE FROM telegram_processed_updates WHERE created_at < NOW() - INTERVAL '7 days'`.then(() => {}, () => {});
        } catch (dedupErr) {
          console.warn('[telegram] Dedup persistente fallback memória:', dedupErr?.message || dedupErr);
        }
      }
    }
    // Suporte a botões clicáveis (Inline Keyboard: ✅ Confirmar / ❌ Cancelar)
    const cbq = update.callback_query;
    const msg = cbq ? cbq.message : (update.message || update.edited_message);
    if (!msg || !msg.chat?.id) {
      return res.status(200).json({ ok: true });
    }

    const chatId = String(msg.chat.id);
    let text = cbq ? '' : String(msg.text || msg.caption || '').trim();

    if (cbq) {
      const cbData = String(cbq.data || '');
      if (cbData === 'cn_cancel') {
        await answerCallbackQuery(botToken, cbq.id, 'Cancelado');
        await clearPendingAction(chatId);
        await sendTelegramMessage(botToken, chatId, '❌ Operação cancelada. Nada foi gravado.');
        return res.status(200).json({ ok: true });
      }
      if (cbData === 'cn_confirm') {
        await answerCallbackQuery(botToken, cbq.id, 'Confirmado! Executando...');
        text = 'confirmo pode fazer';
      } else {
        await answerCallbackQuery(botToken, cbq.id);
        return res.status(200).json({ ok: true });
      }
    }

    const allowedIds = new Set(
      allowedIdsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );

    if (!allowedIds.has(chatId)) {
      await sendTelegramMessage(
        botToken,
        chatId,
        `Acesso restrito. Seu Chat ID é: ${chatId}. Peça ao administrador para adicionar este ID em TELEGRAM_ALLOWED_CHAT_IDS.`
      );
      return res.status(200).json({ ok: true, blocked: true });
    }

    const cmd = text.toLowerCase();
    const uid = process.env.APP_UID || 'odair';

    if (cmd === '/limpar') {
      try {
        await sql`DELETE FROM telegram_messages WHERE chat_id = ${chatId}`;
      } catch { /* ignore */ }
      await clearPendingAction(chatId);
      await sendTelegramMessage(botToken, chatId, 'Memória da conversa limpa! Pode começar uma nova consulta.');
      return res.status(200).json({ ok: true });
    }

    if (cmd === '/saldos') {
      const banksRows = await sql`
        SELECT
          b.nome,
          COALESCE(b.limite, 0)::numeric AS limite,
          (COALESCE(b.saldo, 0) + COALESCE((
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
            WHERE t.uid = b.uid AND t.deleted_at IS NULL AND t.status = 'PAGO'
              AND regexp_replace(upper(coalesce(t.banco, '')), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(coalesce(b.nome, '')), '[^A-Z0-9]', '', 'g')
          ), 0))::numeric AS saldo_atual
        FROM banks b
        WHERE b.uid = ${uid} AND b.ativo = true
        ORDER BY b.nome ASC
      `;
      const total = banksRows.reduce((acc, b) => acc + Number(b.saldo_atual || 0), 0);
      const out = ['🏦 **Saldos Atuais dos Bancos:**', ''];
      for (const b of banksRows) {
        const val = Number(b.saldo_atual || 0);
        const lim = Number(b.limite || 0);
        out.push(`• **${b.nome}:** ${fmtBRL(val)}${val < 0 ? ' ⚠️' : ''}${lim > 0 ? ` (Limite: ${fmtBRL(lim)})` : ''}`);
      }
      out.push('', `📊 **Saldo Total Consolidado:** ${fmtBRL(total)}`);
      await sendTelegramMessage(botToken, chatId, out.join('\n'));
      return res.status(200).json({ ok: true });
    }

    if (cmd === '/hoje') {
      const localNow = new Date(Date.now() - 4 * 60 * 60 * 1000);
      const todayIso = localNow.toISOString().slice(0, 10);
      const todayBr = `${todayIso.slice(8, 10)}/${todayIso.slice(5, 7)}/${todayIso.slice(0, 4)}`;
      const rows = await sql`
        SELECT fornecedor, empresa, valor::numeric AS valor, tipo
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
          AND tipo != 'TRANSFERENCIA' AND status != 'PAGO' AND pagamento IS NULL
          AND vencimento = ${todayIso}
        ORDER BY tipo ASC, valor DESC
        LIMIT 25
      `;
      const pagar = rows.filter((r) => r.tipo !== 'RECEITA');
      const receber = rows.filter((r) => r.tipo === 'RECEITA');
      const totPagar = pagar.reduce((a, r) => a + Number(r.valor || 0), 0);
      const totReceber = receber.reduce((a, r) => a + Number(r.valor || 0), 0);
      const out = [`📅 **Vencimentos de HOJE (${todayBr})**`, ''];
      out.push(`🔴 **A Pagar (${pagar.length}):** ${fmtBRL(totPagar)}`);
      for (const r of pagar.slice(0, 12)) out.push(`• ${r.fornecedor} (${r.empresa || 'CN'}): ${fmtBRL(r.valor)}`);
      if (pagar.length === 0) out.push('• Nenhum boleto a pagar hoje ✅');
      if (receber.length > 0) {
        out.push('', `🟢 **A Receber (${receber.length}):** ${fmtBRL(totReceber)}`);
        for (const r of receber.slice(0, 8)) out.push(`• ${r.fornecedor} (${r.empresa || 'CN'}): ${fmtBRL(r.valor)}`);
      }
      await sendTelegramMessage(botToken, chatId, out.join('\n'));
      return res.status(200).json({ ok: true });
    }

    if (cmd === '/vencidos') {
      const localNow = new Date(Date.now() - 4 * 60 * 60 * 1000);
      const todayIso = localNow.toISOString().slice(0, 10);
      const [totRow, items] = await Promise.all([
        sql`
          SELECT COUNT(*)::int AS qtd, COALESCE(SUM(valor), 0)::numeric AS total
          FROM transactions
          WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
            AND tipo = 'DESPESA' AND status != 'PAGO' AND pagamento IS NULL
            AND vencimento < ${todayIso}
        `,
        sql`
          SELECT fornecedor, empresa, valor::numeric AS valor, TO_CHAR(vencimento, 'DD/MM/YYYY') AS venc
          FROM transactions
          WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
            AND tipo = 'DESPESA' AND status != 'PAGO' AND pagamento IS NULL
            AND vencimento < ${todayIso}
          ORDER BY vencimento DESC, valor DESC
          LIMIT 15
        `,
      ]);
      const out = [
        `🔴 **Títulos Vencidos a Pagar (${totRow[0]?.qtd || 0}):** ${fmtBRL(totRow[0]?.total)}`,
        '',
      ];
      for (const r of items) {
        out.push(`• ${r.venc} | ${r.fornecedor} (${r.empresa || 'CN'}): ${fmtBRL(r.valor)}`);
      }
      if (items.length === 0) out.push('Nenhum boleto vencido em aberto ✅');
      await sendTelegramMessage(botToken, chatId, out.join('\n'));
      return res.status(200).json({ ok: true });
    }

    if (cmd === '/start' || cmd === '/ajuda') {
      await sendTelegramMessage(
        botToken,
        chatId,
        [
          'Olá! Sou o **Agente CN Financeiro** conectado em tempo real ao seu banco.',
          '',
          '⚡ **Atalhos instantâneos (<1s):**',
          '• **/saldos** — saldo atual de todos os bancos',
          '• **/hoje** — boletos vencendo hoje',
          '• **/vencidos** — títulos em atraso',
          '• **/limpar** — zerar memória da conversa',
          '',
          '🤖 **Comandos livres (Texto, Áudio, Foto ou PDF):**',
          '• **Consultas e Projeções:** "Projeta fluxo de caixa 30 dias", "Quanto gastei por categoria"',
          '• **Foto/PDF ou linha digitável:** encaminhe aqui que eu leio e lanço após seu OK',
          '• **Baixa, Edição ou Estorno:** "Dá baixa na Energisa hoje no Sicredi CN"',
          '• **Relatório PDF:** "Faz relatório em PDF da folha do CN em dezembro"',
        ].join('\n')
      );
      return res.status(200).json({ ok: true });
    }

    // Detecta mídia (Áudio de voz, Foto ou PDF de boleto)
    let media = null;
    let userLogLabel = text;

    if (msg.voice?.file_id || msg.audio?.file_id) {
      const f = msg.voice || msg.audio;
      await sendChatAction(botToken, chatId, 'typing');
      const dataBase64 = await downloadTelegramFile(botToken, f.file_id);
      media = {
        kind: 'audio',
        mimeType: f.mime_type || 'audio/ogg',
        dataBase64,
        fileName: f.file_name || 'audio.ogg',
      };
      userLogLabel = text || '[Áudio de voz enviado]';
    } else if (Array.isArray(msg.photo) && msg.photo.length > 0) {
      const bestPhoto = msg.photo[msg.photo.length - 1];
      await sendChatAction(botToken, chatId, 'typing');
      const dataBase64 = await downloadTelegramFile(botToken, bestPhoto.file_id);
      media = {
        kind: 'boleto',
        mimeType: 'image/jpeg',
        dataBase64,
        fileName: 'foto-boleto.jpg',
      };
      userLogLabel = text ? `[Foto de boleto] ${text}` : '[Foto de boleto enviada]';
    } else if (msg.document?.file_id) {
      const mime = String(msg.document.mime_type || '').toLowerCase();
      const fileName = msg.document.file_name || 'documento';
      const isPdfOrImage = mime === 'application/pdf' || mime.startsWith('image/') || fileName.toLowerCase().endsWith('.pdf');
      const maybeOfx = !isPdfOrImage;

      await sendChatAction(botToken, chatId, 'typing');
      const dataBase64 = await downloadTelegramFile(botToken, msg.document.file_id);
      const rawBuf = Buffer.from(dataBase64, 'base64');
      const detectedOfx = isOfxContent(rawBuf);
      let detectedPdfExtrato = false;
      if (!detectedOfx && (mime === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf'))) {
        try {
          const pdfTxt = await extractRawPdfText(rawBuf);
          detectedPdfExtrato = isExtratoPdfText(pdfTxt);
        } catch { /* segue como boleto/documento */ }
      }

      if (detectedOfx || detectedPdfExtrato) {
        const prev = await runExtratoPrevia({
          uid,
          canal: 'telegram',
          arquivoNome: fileName,
          contentBase64: dataBase64,
          sendTelegramCode: false,
        });
        if (!prev.ok) {
          const errMsg = `⚠️ Não consegui preparar a prévia do extrato **${fileName}**:\n${prev.error}`;
          await saveMessagePair(chatId, `[Extrato: ${fileName}] ${text || ''}`.trim(), errMsg);
          await sendTelegramMessage(botToken, chatId, errMsg);
          return res.status(200).json({ ok: true });
        }

        await savePendingAction(chatId, {
          action: 'extrato',
          session_id: prev.session_id,
          banco: prev.banco,
        });

        const c = prev.contadores;
        const lines = [
          `📥 **Extrato recebido (${prev.formato}) — ${prev.banco}**`,
          `• Período: ${prev.periodo?.inicio || '?'} a ${prev.periodo?.fim || '?'} | Sessão: \`${String(prev.session_id).slice(0, 8)}\``,
          `• Linhas no arquivo: ${prev.resumo_ofx.totalLinhasOfx} (${prev.resumo_ofx.totalRendeFacilIgnorados} BB Rende Fácil ignorados)`,
          `• Já no sistema: **${c.JA_PAGO}** | Baixas propostas: **${c.PROPOR_BAIXA}** | Novos propostos: **${c.PROPOR_NOVO}** | Transferências: **${c.TRANSFERENCIA}** | Dúvidas: **${c.DUVIDA}**`,
        ];

        if (prev.avisos_futuros?.length > 0) {
          lines.push(`• ⏳ Lançamentos futuros (não lançados): ${prev.avisos_futuros.map((f) => `${f.historico} ${fmtBRL(Math.abs(f.valor))}`).join(', ')}`);
        }
        if (prev.transferencias?.length > 0) {
          lines.push('', '**🔁 Transferências entre contas:**');
          for (const tr of prev.transferencias.slice(0, 6)) {
            const flag = tr.transferencia?.aguardandoExtratoDestino ? ' (aguardando extrato do destino)' : '';
            lines.push(`• #${tr.ordemExtrato} ${tr.data} | ${tr.transferencia.contaOrigem} → ${tr.transferencia.contaDestino} | ${fmtBRL(tr.valorAbs)}${flag}`);
          }
        }
        if (prev.duvidas?.length > 0) {
          const motivoLabel = {
            FORNECEDOR_DESCONHECIDO: 'Fornecedor não cadastrado',
            HISTORICO_MULTIPLO: 'Mais de uma empresa/conta no histórico',
            SEM_HISTORICO: 'Sem histórico anterior',
            MULTIPLOS_BOLETOS_PENDENTES: 'Mais de 1 boleto pendente com esse valor',
            PIX_REJEITADO: 'Pix rejeitado',
            PIX_ENVIADO_COM_REJEICAO: 'Pix enviado com rejeição',
          };
          lines.push('', `**❓ Primeiras dúvidas (${Math.min(5, prev.duvidas.length)} de ${prev.duvidas.length}):**`);
          for (const d of prev.duvidas.slice(0, 5)) {
            const motivoTxt = motivoLabel[d.motivoDuvida] || d.motivoDuvida;
            lines.push(`• #${d.ordemExtrato} ${d.data} | ${d.direcao === 'CREDITO' ? '+' : '-'}${fmtBRL(d.valorAbs)} | ${d.textoBanco.slice(0, 60)} (${motivoTxt})`);
          }
          lines.push('', 'Me responda como classificar as dúvidas (ou diga quais ignorar). Nada foi gravado ainda.');
        } else if (c.PROPOR_BAIXA + c.PROPOR_NOVO + c.TRANSFERENCIA > 0) {
          lines.push('', 'Nenhuma dúvida! Responda **"aprovar"** para gravar tudo agora (ou me peça a lista detalhada antes).');
        } else {
          lines.push('', '✅ Tudo deste extrato já está lançado e conciliado na aba Bancos!');
        }

        const msgOut = lines.join('\n');
        await saveMessagePair(chatId, `[Extrato ${prev.formato}: ${fileName}] ${text || ''}`.trim(), msgOut);
        await sendTelegramMessage(botToken, chatId, msgOut);
        return res.status(200).json({ ok: true });
      }

      if (maybeOfx) {
        await sendTelegramMessage(botToken, chatId, 'No momento consigo ler **extratos OFX**, **PDFs**, **fotos** e **áudios**. Encaminhe o extrato (OFX/PDF) ou o boleto em PDF/imagem!');
        return res.status(200).json({ ok: true });
      }

      media = {
        kind: 'boleto',
        mimeType: mime || 'application/pdf',
        dataBase64,
        fileName,
      };
      userLogLabel = text ? `[PDF/Doc: ${media.fileName}] ${text}` : `[PDF/Doc enviado: ${media.fileName}]`;
    }

    if (!text && !media) {
      return res.status(200).json({ ok: true });
    }

    // Upload automático de comprovante (foto/PDF de boleto ou Pix) para o Supabase Storage
    let comprovantePublicUrl = null;
    if (media && media.kind === 'boleto' && media.dataBase64) {
      comprovantePublicUrl = await uploadComprovanteToStorage(media.dataBase64, media.fileName, media.mimeType);
    }

    await sendChatAction(botToken, chatId, 'typing');
    const history = await loadRecentHistory(chatId);

    const stopTyping = startTypingLoop(botToken, chatId);
    let result;
    try {
      const enrichedQuestion = comprovantePublicUrl
        ? `${text ? `${text}\n` : ''}[Comprovante salvo no Storage: ${comprovantePublicUrl}]`
        : text;
      result = await askCnFinancialAgent({
        uid,
        role: 'admin',
        question: enrichedQuestion,
        history,
        channel: 'telegram',
        media,
        chatId,
      });
    } finally {
      stopTyping();
    }

    // Se houver ação pendente aguardando confirmação do usuário, anexa botões clicáveis ✅ Confirmar / ❌ Cancelar
    let replyMarkup = null;
    try {
      const pendingNow = await loadPendingAction(chatId);
      const asksConfirm = /confirm|aprovar|autoriz|bloqueado|nada foi gravado/i.test(String(result.answer || ''));
      if (pendingNow && asksConfirm) {
        replyMarkup = {
          inline_keyboard: [[
            { text: '✅ Confirmar', callback_data: 'cn_confirm' },
            { text: '❌ Cancelar', callback_data: 'cn_cancel' },
          ]],
        };
      }
    } catch { /* ignore */ }

    await saveMessagePair(chatId, userLogLabel, result.answer);
    await sendTelegramMessage(botToken, chatId, result.answer, replyMarkup);
    if (result.pdf?.buffer) {
      await sendTelegramDocument(
        botToken,
        chatId,
        result.pdf.filename,
        result.pdf.buffer,
        `📄 ${result.pdf.filename}`
      );
    }
    return res.status(200).json({ ok: true });
  } catch (e) {
    return handleError(res, e, 'telegram.js handleTelegramWebhook');
  }
}

// GET /api?route=telegram-daily-summary (Vercel Cron 08h MS = 12:00 UTC Seg-Sex)
export async function handleTelegramDailySummary(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const allowedIdsRaw = String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').trim();
  const webhookSecret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const cronSecret = String(process.env.CRON_SECRET || '').trim();

  // Autorização: Vercel Cron (Authorization: Bearer CRON_SECRET) ou ?secret=TELEGRAM_WEBHOOK_SECRET
  const authHeader = String(req.headers.authorization || '');
  const querySecret = String(req.query.secret || '');
  const isVercelCron = Boolean(req.headers['x-vercel-cron']);
  const validCronAuth = cronSecret && safeEqual(authHeader, `Bearer ${cronSecret}`);
  const validQuerySecret = webhookSecret && safeEqual(querySecret, webhookSecret);

  if (!validCronAuth && !validQuerySecret && !(isVercelCron && !cronSecret)) {
    return res.status(403).json({ error: 'Não autorizado para disparar resumo diário.' });
  }

  if (!botToken || !allowedIdsRaw) {
    return res.status(503).json({ error: 'TELEGRAM_BOT_TOKEN ou TELEGRAM_ALLOWED_CHAT_IDS ausentes.' });
  }

  try {
    const uid = process.env.APP_UID || 'odair';
    const localNow = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const todayIso = localNow.toISOString().slice(0, 10);
    const yesterdayDate = new Date(localNow.getTime() - 86_400_000);
    const yesterdayIso = yesterdayDate.toISOString().slice(0, 10);
    const next7Date = new Date(localNow.getTime() + 7 * 86_400_000);
    const next7Iso = next7Date.toISOString().slice(0, 10);
    const todayBr = `${todayIso.slice(8, 10)}/${todayIso.slice(5, 7)}/${todayIso.slice(0, 4)}`;

    const [dueToday, overdueYesterday, overdueTotal, next7Total, next7Receitas, receivedYesterday, banksRows, dupRows] = await Promise.all([
      sql`
        SELECT fornecedor, empresa, valor::numeric AS valor, tipo
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
          AND tipo != 'TRANSFERENCIA' AND status != 'PAGO' AND pagamento IS NULL
          AND vencimento = ${todayIso}
        ORDER BY valor DESC
        LIMIT 10
      `,
      sql`
        SELECT COUNT(*)::int AS qtd, COALESCE(SUM(valor), 0)::numeric AS total
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
          AND tipo = 'DESPESA' AND status != 'PAGO' AND pagamento IS NULL
          AND vencimento = ${yesterdayIso}
      `,
      sql`
        SELECT COUNT(*)::int AS qtd, COALESCE(SUM(valor), 0)::numeric AS total
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
          AND tipo = 'DESPESA' AND status != 'PAGO' AND pagamento IS NULL
          AND vencimento < ${todayIso}
      `,
      sql`
        SELECT COALESCE(SUM(valor), 0)::numeric AS total, COUNT(*)::int AS qtd
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
          AND tipo = 'DESPESA' AND status != 'PAGO' AND pagamento IS NULL
          AND vencimento >= ${todayIso} AND vencimento <= ${next7Iso}
      `,
      sql`
        SELECT COALESCE(SUM(valor), 0)::numeric AS total, COUNT(*)::int AS qtd
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
          AND tipo = 'RECEITA' AND status != 'PAGO' AND pagamento IS NULL
          AND vencimento >= ${todayIso} AND vencimento <= ${next7Iso}
      `,
      sql`
        SELECT COALESCE(SUM(valor + COALESCE(juros, 0)), 0)::numeric AS total, COUNT(*)::int AS qtd
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL
          AND tipo = 'RECEITA' AND status = 'PAGO'
          AND pagamento = ${yesterdayIso}
      `,
      sql`
        SELECT
          b.nome,
          COALESCE(b.limite, 0)::numeric AS limite,
          (COALESCE(b.saldo, 0) + COALESCE((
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
            WHERE t.uid = b.uid AND t.deleted_at IS NULL AND t.status = 'PAGO'
              AND regexp_replace(upper(coalesce(t.banco, '')), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(coalesce(b.nome, '')), '[^A-Z0-9]', '', 'g')
          ), 0))::numeric AS saldo_atual
        FROM banks b
        WHERE b.uid = ${uid} AND b.ativo = true
        ORDER BY b.nome ASC
      `,
      sql`
        SELECT COUNT(*)::int AS qtd
        FROM transactions a
        JOIN transactions b
          ON a.id < b.id
          AND UPPER(TRIM(a.fornecedor)) = UPPER(TRIM(b.fornecedor))
          AND ABS(a.valor - b.valor) < 0.01
          AND ABS(a.vencimento - b.vencimento) <= 5
        WHERE (a.uid = ${uid} OR a.uid IS NULL)
          AND a.deleted_at IS NULL AND b.deleted_at IS NULL
          AND a.status != 'PAGO' AND b.status != 'PAGO'
          AND a.pagamento IS NULL AND b.pagamento IS NULL
          AND a.tipo != 'TRANSFERENCIA'
      `,
    ]);

    const dueTodayTotal = dueToday.reduce((acc, r) => acc + Number(r.valor || 0), 0);
    const lines = [
      `☀️ **Bom dia! Resumo Financeiro — ${todayBr}**`,
      '',
      `📅 **Vencendo HOJE (${dueToday.length}):** ${fmtBRL(dueTodayTotal)}`,
    ];

    if (dueToday.length > 0) {
      for (const r of dueToday.slice(0, 6)) {
        lines.push(`• ${r.fornecedor} (${r.empresa || 'CN'}): ${fmtBRL(r.valor)}`);
      }
      if (dueToday.length > 6) lines.push(`• ... e mais ${dueToday.length - 6} título(s)`);
    } else {
      lines.push('• Nenhum boleto vencendo hoje ✅');
    }

    const yQtd = Number(overdueYesterday[0]?.qtd || 0);
    const yTot = Number(overdueYesterday[0]?.total || 0);
    if (yQtd > 0) {
      lines.push('', `⚠️ **Venceram ONTEM sem baixa:** ${yQtd} título(s) (${fmtBRL(yTot)})`);
    }

    const recYestQtd = Number(receivedYesterday[0]?.qtd || 0);
    const recYestTot = Number(receivedYesterday[0]?.total || 0);
    if (recYestQtd > 0) {
      lines.push('', `💚 **Recebido ONTEM:** ${fmtBRL(recYestTot)} (${recYestQtd} lançamentos)`);
    }

    lines.push(
      '',
      `📆 **Próximos 7 dias:** A Pagar ${fmtBRL(next7Total[0]?.total)} (${next7Total[0]?.qtd || 0}) | A Receber ${fmtBRL(next7Receitas[0]?.total)} (${next7Receitas[0]?.qtd || 0})`,
      `🔴 **Total vencido acumulado:** ${fmtBRL(overdueTotal[0]?.total)} (${overdueTotal[0]?.qtd || 0} lançamentos)`
    );

    if (banksRows.length > 0) {
      lines.push('', `🏦 **Saldos Atuais dos Bancos (ref. ${todayBr}):**`);
      const negativas = [];
      const positivas = [];
      for (const b of banksRows) {
        const val = Number(b.saldo_atual || 0);
        const lim = Number(b.limite || 0);
        const disp = Math.round((val + lim) * 100) / 100;
        const alertaLim = val < 0
          ? (lim > 0 ? ` ⚠️ (no limite — disp. ${fmtBRL(disp)})` : ' ⚠️ (negativo)')
          : '';
        lines.push(`• ${b.nome}: ${fmtBRL(val)}${alertaLim}`);
        if (val < -10) negativas.push({ nome: b.nome, saldo: val });
        if (val > 500) positivas.push({ nome: b.nome, saldo: val });
      }
      if (negativas.length > 0 && positivas.length > 0) {
        positivas.sort((a, b) => b.saldo - a.saldo);
        const doadora = positivas[0];
        const sugestoes = negativas.map((n) => `transferir ${fmtBRL(Math.abs(n.saldo))} de **${doadora.nome}** para **${n.nome}**`);
        lines.push('', `💡 **Sugestão para evitar juros do cheque especial:** ${sugestoes.join('; ')}.`);
      }
    }

    const dupCount = Number(dupRows[0]?.qtd || 0);
    if (dupCount > 0) {
      lines.push('', `🚨 **Alerta:** ${dupCount} possível(is) boleto(s) duplicado(s) em aberto. Mande "detectar anomalias" para ver!`);
    }

    const message = lines.join('\n');
    const chatIds = allowedIdsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    for (const cid of chatIds) {
      await sendTelegramMessage(botToken, cid, message);
    }

    return res.json({ ok: true, sentTo: chatIds.length, date: todayIso });
  } catch (e) {
    return handleError(res, e, 'telegram.js handleTelegramDailySummary');
  }
}

// GET /api?route=telegram-weekly-summary — Resumo Executivo da Semana (Sexta 17h)
export async function handleTelegramWeeklySummary(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const allowedIdsRaw = String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').trim();
  const webhookSecret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const cronSecret = String(process.env.CRON_SECRET || '').trim();

  const authHeader = String(req.headers.authorization || '');
  const querySecret = String(req.query.secret || '');
  const isVercelCron = Boolean(req.headers['x-vercel-cron']);
  const validCronAuth = cronSecret && safeEqual(authHeader, `Bearer ${cronSecret}`);
  const validQuerySecret = webhookSecret && safeEqual(querySecret, webhookSecret);

  if (!validCronAuth && !validQuerySecret && !(isVercelCron && !cronSecret)) {
    return res.status(403).json({ error: 'Não autorizado para disparar resumo semanal.' });
  }
  if (!botToken || !allowedIdsRaw) {
    return res.status(503).json({ error: 'TELEGRAM_BOT_TOKEN ou TELEGRAM_ALLOWED_CHAT_IDS ausentes.' });
  }

  try {
    const uid = process.env.APP_UID || 'odair';
    const localNow = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const todayIso = localNow.toISOString().slice(0, 10);
    const start7Iso = new Date(localNow.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
    const next3Iso = new Date(localNow.getTime() + 3 * 86_400_000).toISOString().slice(0, 10);

    const [porEmpresa, topSaidas, bancos, prox3Dias] = await Promise.all([
      sql`
        SELECT COALESCE(empresa, 'CN') AS empresa,
          ROUND(SUM(CASE WHEN tipo = 'RECEITA' THEN valor + COALESCE(juros, 0) ELSE 0 END)::numeric, 2) AS receitas,
          ROUND(SUM(CASE WHEN tipo = 'DESPESA' THEN valor + COALESCE(juros, 0) ELSE 0 END)::numeric, 2) AS despesas
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL AND status = 'PAGO' AND tipo != 'TRANSFERENCIA'
          AND COALESCE(pagamento, vencimento) >= ${start7Iso} AND COALESCE(pagamento, vencimento) <= ${todayIso}
        GROUP BY 1
        ORDER BY despesas DESC
      `,
      sql`
        SELECT fornecedor, empresa, ROUND((valor + COALESCE(juros, 0))::numeric, 2) AS total, TO_CHAR(pagamento, 'DD/MM') AS dt
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL AND status = 'PAGO' AND tipo = 'DESPESA'
          AND COALESCE(pagamento, vencimento) >= ${start7Iso} AND COALESCE(pagamento, vencimento) <= ${todayIso}
        ORDER BY total DESC
        LIMIT 5
      `,
      sql`
        SELECT b.nome,
          ROUND((COALESCE(b.saldo, 0) + COALESCE((
            SELECT SUM(CASE
              WHEN t.tipo = 'RECEITA' THEN (t.valor + COALESCE(t.juros, 0))
              WHEN t.tipo = 'DESPESA' THEN -(t.valor + COALESCE(t.juros, 0))
              WHEN t.tipo = 'TRANSFERENCIA' THEN t.valor
              ELSE -(t.valor + COALESCE(t.juros, 0))
            END)
            FROM transactions t
            WHERE t.uid = b.uid AND t.deleted_at IS NULL AND t.status = 'PAGO'
              AND regexp_replace(upper(coalesce(t.banco, '')), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(coalesce(b.nome, '')), '[^A-Z0-9]', '', 'g')
          ), 0))::numeric, 2) AS saldo_atual
        FROM banks b
        WHERE b.uid = ${uid} AND b.ativo = true
        ORDER BY b.nome ASC
      `,
      sql`
        SELECT COUNT(*)::int AS qtd, COALESCE(SUM(valor), 0)::numeric AS total
        FROM transactions
        WHERE (uid = ${uid} OR uid IS NULL) AND deleted_at IS NULL AND status != 'PAGO' AND pagamento IS NULL
          AND tipo = 'DESPESA' AND vencimento > ${todayIso} AND vencimento <= ${next3Iso}
      `,
    ]);

    const totRec = porEmpresa.reduce((a, r) => a + Number(r.receitas || 0), 0);
    const totDesp = porEmpresa.reduce((a, r) => a + Number(r.despesas || 0), 0);
    const lines = [
      `📊 **Fechamento Executivo da Semana (${start7Iso} a ${todayIso})**`,
      '',
      `💚 **Entradas:** ${fmtBRL(totRec)} | 🔴 **Saídas:** ${fmtBRL(totDesp)} | **Saldo Semana:** ${fmtBRL(totRec - totDesp)}`,
      '',
      '🏫 **Por Unidade:**',
      ...porEmpresa.map((e) => `• **${e.empresa}:** +${fmtBRL(e.receitas)} / -${fmtBRL(e.despesas)}`),
      '',
      '💸 **Top 5 Maiores Saídas:**',
      ...topSaidas.map((s) => `• ${s.dt} — ${s.fornecedor} (${s.empresa}): ${fmtBRL(s.total)}`),
      '',
      '🏦 **Saldos Atuais:**',
      ...bancos.map((b) => `• ${b.nome}: ${fmtBRL(b.saldo_atual)}${Number(b.saldo_atual) < 0 ? ' ⚠️' : ''}`),
      '',
      `📅 **Próximos 3 dias a pagar:** ${fmtBRL(prox3Dias[0]?.total)} (${prox3Dias[0]?.qtd || 0} títulos)`,
    ];

    const chatIds = allowedIdsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    for (const cid of chatIds) {
      await sendTelegramMessage(botToken, cid, lines.join('\n'));
    }
    return res.json({ ok: true, sentTo: chatIds.length, periodo: { inicio: start7Iso, fim: todayIso } });
  } catch (e) {
    return handleError(res, e, 'telegram.js handleTelegramWeeklySummary');
  }
}
