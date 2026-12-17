import { sql } from '../_db.js';
import { safeEqual, handleError } from '../_utils.js';
import { askCnFinancialAgent } from './aiAssistant.js';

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

async function sendTelegramMessage(botToken, chatId, text) {
  const safeHtml = markdownToTelegramHtml(text).slice(0, 4000);
  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: safeHtml,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
  });
  if (!resp.ok) {
    const plain = String(text || '').replace(/\*\*/g, '').slice(0, 4000);
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: plain,
        disable_web_page_preview: true,
      }),
    }).catch(() => {});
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

async function loadRecentHistory(chatId) {
  try {
    const rows = await sql`
      SELECT role, content
      FROM telegram_messages
      WHERE chat_id = ${chatId}
        AND created_at >= NOW() - INTERVAL '30 minutes'
      ORDER BY created_at DESC
      LIMIT 6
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
        (${chatId}, 'user', ${String(userText || '').slice(0, 1000)}),
        (${chatId}, 'assistant', ${String(assistantText || '').slice(0, 2000)})
    `;
  } catch (e) {
    console.warn('[telegram] Falha ao salvar histórico:', e?.message || e);
  }
}

// POST /api?route=telegram-webhook
export async function handleTelegramWebhook(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const botToken = String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const webhookSecret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const allowedIdsRaw = String(process.env.TELEGRAM_ALLOWED_CHAT_IDS || '').trim();

  if (!botToken || !webhookSecret) {
    return res.status(503).json({ error: 'Integração Telegram não configurada no servidor.' });
  }

  // 1. Valida secret token oficial do Telegram (evita chamadas falsas)
  const receivedSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '');
  if (!safeEqual(receivedSecret, webhookSecret)) {
    return res.status(403).json({ error: 'Secret token inválido.' });
  }

  try {
    const update = req.body || {};
    const msg = update.message || update.edited_message;
    if (!msg || !msg.chat?.id) {
      return res.status(200).json({ ok: true });
    }

    const chatId = String(msg.chat.id);
    const text = String(msg.text || '').trim();
    if (!text) {
      return res.status(200).json({ ok: true });
    }

    // 2. Whitelist rigorosa de Chat IDs autorizados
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

    if (text === '/limpar') {
      try {
        await sql`DELETE FROM telegram_messages WHERE chat_id = ${chatId}`;
      } catch { /* ignore */ }
      await sendTelegramMessage(botToken, chatId, 'Memória da conversa limpa! Pode começar uma nova consulta.');
      return res.status(200).json({ ok: true });
    }

    if (text === '/start' || text === '/ajuda') {
      await sendTelegramMessage(
        botToken,
        chatId,
        [
          'Olá! Sou o Agente CN Financeiro conectado ao seu banco em tempo real (com memória de conversa).',
          '',
          'Exemplos do que você pode pedir:',
          '• "Qual o valor da folha em dezembro de 2026?"',
          '• "Agora manda isso em PDF"',
          '• "Quais foram os pagamentos da Hapvida esse ano?"',
          '• "O que vence nos próximos 7 dias?"',
          '• "/limpar" para zerar o histórico da conversa',
        ].join('\n')
      );
      return res.status(200).json({ ok: true });
    }

    const uid = process.env.APP_UID || 'odair';
    const history = await loadRecentHistory(chatId);

    const result = await askCnFinancialAgent({
      uid,
      role: 'admin',
      question: text,
      history,
      channel: 'telegram',
    });

    await saveMessagePair(chatId, text, result.answer);
    await sendTelegramMessage(botToken, chatId, result.answer);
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
