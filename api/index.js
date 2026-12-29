// --- Inicialização super rápida sem dependências externas ---
import jwt from 'jsonwebtoken';
import { setCors, dbStorage, sql } from './_db.js';
import { checkRateLimit, sanitizeObject, safeEqual } from './_utils.js';
import { authMiddleware, verifyToken } from './_middlewares/auth.js';
import bcrypt from 'bcryptjs';

// --- Configurações de Autenticação ---
const APP_PASSWORD = process.env.APP_PASSWORD;
const APP_UID = process.env.APP_UID || 'odair';
const APP_EMAIL = process.env.APP_EMAIL || 'user@cn.com';
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

// Client IDs aceitos (o front usa o mesmo default quando a env não existe).
// A validação de audiência NUNCA é pulada: sem isso, um id_token emitido para
// qualquer outro app Google seria aceito.
const GOOGLE_ALLOWED_AUDIENCES = [
  process.env.GOOGLE_CLIENT_ID,
  process.env.VITE_GOOGLE_CLIENT_ID,
  '139195051788-6l3qj8v9a20r1d6ii6u3edukvshh4ebn.apps.googleusercontent.com',
].filter(Boolean);

if (!APP_PASSWORD) {
  console.warn('[AUTH] AVISO: APP_PASSWORD não definida em variáveis de ambiente. Login desabilitado!');
}

const generateToken = (payload) => {
  if (!JWT_SECRET) return null;
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
};

// Validação do id_token do Google via POST: o GET colocava o token na query
// string, que vaza em logs de proxy/CDN. AbortController limita a 5s para o
// login não ficar pendurado quando o Google não responde.
const fetchGoogleTokenInfo = async (credential) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    return await fetch('https://oauth2.googleapis.com/tokeninfo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `id_token=${encodeURIComponent(credential)}`,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

const buildAuthCookie = (req, token, maxAgeSeconds = 604800) => {
  const isHttps =
    process.env.VERCEL === '1' ||
    process.env.NODE_ENV === 'production' ||
    req?.headers?.['x-forwarded-proto'] === 'https';
  const parts = [
    `cn_jwt_token=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (maxAgeSeconds === 0) parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
};

// --- Rotas que NÃO devem ser logadas (saúde, internas) ---
const SKIP_LOG_ROUTES = new Set(['health']);
const LOG_SUCCESS_REQUESTS = String(process.env.LOG_SUCCESS_REQUESTS || 'false').toLowerCase() === 'true';
const SLOW_REQUEST_LOG_MS = Number.parseInt(process.env.SLOW_REQUEST_LOG_MS || '1500', 10);

export default async function handler(req, res) {
  const startTime = Date.now();

  // CORS Centralizado via _db.js
  setCors(req, res);

  if (req.method === 'OPTIONS') return res.status(200).end();


  const { route, id } = req.query;

  // ── API do Muse (token próprio MUSE_API_TOKEN) ─────────────────────────────
  const museWriteRoutes = new Set([
    'muse-criar-lancamento', 'muse-baixar-lancamento', 'muse-editar-lancamento',
    'muse-transferencia-bancos', 'muse-criar-receita', 'muse-excluir-lancamento', 'muse-criar-fornecedor', 'muse-baixar-lote',
    'muse-estornar-baixa', 'muse-auditar-saldo', 'muse-fechar-banco', 'muse-reabrir-banco',
    'muse-salvar-regra', 'muse-resolver-pendencia', 'muse-salvar-orcamento', 'muse-anexar-comprovante',
    'muse-salvar-uc', 'muse-salvar-emprestimo', 'muse-salvar-meta-receita',
    'importar-extrato-previa', 'importar-extrato-responder', 'importar-extrato-confirmar', 'importar-extrato-desfazer',
  ]);
  const museReadRoutes = new Set([
    'muse-lancamentos', 'muse-saldos', 'muse-contas-contabeis', 'muse-banco-extrato',
    'muse-regras', 'muse-pendencias', 'muse-diagnostico', 'muse-dre', 'muse-projecao-caixa', 'muse-orcamentos',
    'muse-ucs', 'muse-emprestimos', 'muse-metas-receita', 'muse-fechamentos', 'muse-atividade-recente',
  ]);
  const extratoHybridRoutes = new Set([
    'importar-extrato-previa', 'importar-extrato-responder', 'importar-extrato-confirmar', 'importar-extrato-desfazer',
    'muse-regras', 'muse-salvar-regra', 'muse-pendencias', 'muse-resolver-pendencia', 'muse-diagnostico',
    'muse-orcamentos', 'muse-salvar-orcamento', 'muse-anexar-comprovante',
    'muse-ucs', 'muse-salvar-uc', 'muse-emprestimos', 'muse-salvar-emprestimo',
    'muse-metas-receita', 'muse-salvar-meta-receita', 'muse-fechamentos',
    'muse-fechar-banco', 'muse-reabrir-banco', 'muse-auditar-saldo',
  ]);
  const hasMuseHeader = Boolean(req.headers['x-muse-token']) || (
    String(req.headers.authorization || '').startsWith('Bearer ') &&
    process.env.MUSE_API_TOKEN &&
    safeEqual(String(req.headers.authorization || '').slice(7).trim(), process.env.MUSE_API_TOKEN)
  );
  if ((museReadRoutes.has(route) || museWriteRoutes.has(route)) && (!extratoHybridRoutes.has(route) || hasMuseHeader)) {
    const museToken = process.env.MUSE_API_TOKEN;
    if (!museToken) {
      return res.status(503).json({ error: 'Muse API desabilitada (MUSE_API_TOKEN não configurado).' });
    }
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerToken = req.headers['x-muse-token'] ? String(req.headers['x-muse-token']).trim() : '';
    const provided = bearer || headerToken;
    if (!provided || !safeEqual(provided, museToken)) {
      await logSecurity(req, res, 'Muse API: token inválido ou ausente');
      return res.status(401).json({ error: 'Token Muse inválido ou ausente.' });
    }
    if (museWriteRoutes.has(route)) {
      if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Rota de escrita do Muse aceita apenas POST.' });
      }
    } else if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Rota de leitura do Muse aceita apenas GET.' });
    }
    // Contexto do tenant canônico; nunca confia em uid vindo do request.
    req.authUid = process.env.APP_UID || 'odair';
    req.authRole = museWriteRoutes.has(route) ? 'admin' : 'consulta';
    req.isMuseAuth = true;
  }

  // ── Rate Limit para rotas de autenticação (anti-brute-force) ──
  const isAuthRoute = route === 'login' || route === 'auth-login' || route === 'auth-register' || route === 'auth-google' || route === 'auth-google-register';
  if (isAuthRoute) {
    // failClosed: se o DB de rate limit estiver fora, bloqueia em vez de
    // deixar a janela de brute-force aberta.
    const limitOk = await checkRateLimit(req, res, { failClosed: true });
    if (!limitOk) return; // checkRateLimit já enviou a resposta 429/503
  }

  // ── Lógica de Login Isolada e Imediata ──────────────────
  if (route === 'login' || route === 'auth-login') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    let bodyData = req.body || {};
    if (typeof bodyData === 'string') {
      try { bodyData = JSON.parse(bodyData); } catch (e) {}
    }

    const { password, email } = bodyData;

    if (!JWT_SECRET) {
      return res.status(503).json({ error: 'Servidor: autenticação não configurada. Defina JWT_SECRET nas variáveis de ambiente.' });
    }

    if (!email || !password) {
      return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
    }

    let user = null;
    try {
      const users = await sql`SELECT * FROM portal_users WHERE LOWER(email) = ${email.toLowerCase().trim()}`;
      if (users && users.length > 0) {
        user = users[0];
      }
    } catch (dbErr) {
      console.warn('[AUTH] Erro ao buscar usuário no banco, usando fallback:', dbErr.message);
    }

    let isValid = false;
    let userPayload = null;

    if (user) {
      // Usuário criado só com Google não tem senha: compareSync lançava exceção
      // e derrubava a função com 500 em vez de negar o login.
      isValid = Boolean(user.password_hash) && (await bcrypt.compare(password, user.password_hash));
      if (isValid) {
        userPayload = { uid: APP_UID, email: user.email, name: user.name, role: user.role };
      }
    } else {
      // Fallback para admin padrão via env
      const defaultEmail = APP_EMAIL || 'user@cn.com';
      if (APP_PASSWORD && email.toLowerCase().trim() === defaultEmail.toLowerCase().trim() && safeEqual(password, APP_PASSWORD)) {
        isValid = true;
        userPayload = { uid: APP_UID, email: defaultEmail, name: 'Administrador', role: 'admin' };
      }
    }

    if (isValid && userPayload) {
      const token = generateToken(userPayload);
      try {
        await logSecurity(req, res, `Login bem-sucedido: ${userPayload.email} (${userPayload.role})`);
      } catch {}

      // Grava o cookie HttpOnly e Secure
      res.setHeader('Set-Cookie', buildAuthCookie(req, token));

      // O JWT vai apenas no cookie HttpOnly; devolver no corpo expõe o token a XSS.
    return res.json({ user: userPayload });
    }

    try {
      await logSecurity(req, res, `Tentativa de login falhou: ${email || 'unknown'}`);
    } catch {}

    await new Promise((r) => setTimeout(r, 1000));
    return res.status(401).json({ error: 'E-mail ou senha incorretos' });
  }

  // ── Rota de Cadastro de Usuário (Primeiro Acesso) ───────
  if (route === 'auth-register') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    let bodyData = req.body || {};
    if (typeof bodyData === 'string') {
      try { bodyData = JSON.parse(bodyData); } catch (e) {}
    }

    const { name, email, password } = bodyData;

    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Nome, e-mail e senha são obrigatórios.' });
    }

    try {
      // Só permite cadastro se NENHUM usuário existir (primeiro acesso)
      const existingUsers = await sql`SELECT id FROM portal_users LIMIT 1`;
      if (existingUsers && existingUsers.length > 0) {
        return res.status(403).json({ error: 'Cadastro de novos usuários não permitido. Entre em contato com o administrador.' });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const role = 'admin'; // Primeiro acesso é sempre admin

      await sql`
        INSERT INTO portal_users (name, email, password_hash, role)
        VALUES (${name.trim()}, ${email.toLowerCase().trim()}, ${passwordHash}, ${role})
      `;

      await logSecurity(req, res, `Novo usuário admin cadastrado via Primeiro Acesso: ${email}`);
      return res.json({ success: true });
    } catch (dbErr) {
      console.error('[AUTH] Erro ao cadastrar usuário:', dbErr);
      return res.status(500).json({ error: 'Erro interno ao realizar cadastro.' });
    }
  }

  // ── Rota de Login com o Google ─────────────────────────
  if (route === 'auth-google') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    let bodyData = req.body || {};
    if (typeof bodyData === 'string') {
      try { bodyData = JSON.parse(bodyData); } catch (e) {}
    }

    const { credential } = bodyData;
    if (!credential) {
      return res.status(400).json({ error: 'Google credential é obrigatória.' });
    }

    try {
      const googleRes = await fetchGoogleTokenInfo(credential);
      if (!googleRes.ok) {
        return res.status(400).json({ error: 'Token do Google inválido ou expirado.' });
      }
      const googleData = await googleRes.json();

      // Valida a audiência (client_id) para impedir aceitar tokens emitidos para outro client OAuth.
      if (!GOOGLE_ALLOWED_AUDIENCES.includes(googleData.aud)) {
        await logSecurity(req, res, `Token Google com aud inesperada: ${googleData.aud || 'vazio'}`);
        return res.status(403).json({ error: 'Token do Google inválido (audiência não reconhecida).' });
      }

      const googleEmail = googleData.email;
      const googleName = googleData.name || googleData.given_name || 'Usuário Google';

      if (!googleEmail) {
        return res.status(400).json({ error: 'Não foi possível obter o e-mail da conta Google.' });
      }

      const users = await sql`SELECT * FROM portal_users WHERE LOWER(email) = ${googleEmail.toLowerCase().trim()}`;
      
      if (users && users.length > 0) {
        const user = users[0];
        const userPayload = { uid: APP_UID, email: user.email, name: user.name, role: user.role };
        const token = generateToken(userPayload);

        await logSecurity(req, res, `Login com Google bem-sucedido: ${user.email} (${user.role})`);

        res.setHeader('Set-Cookie', buildAuthCookie(req, token));

        return res.json({ success: true, user: userPayload });
      } else {
        return res.json({ registrationRequired: true, email: googleEmail, name: googleName });
      }
    } catch (err) {
      console.error('[AUTH] Erro no login com Google:', err);
      return res.status(500).json({ error: 'Erro interno ao autenticar com o Google.' });
    }
  }

  // ── Rota de Cadastro de Google com Senha de Empresa ─────
  if (route === 'auth-google-register') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    let bodyData = req.body || {};
    if (typeof bodyData === 'string') {
      try { bodyData = JSON.parse(bodyData); } catch (e) {}
    }

    const { email, name, companyPassword, credential } = bodyData;

    if (!email || !credential) {
      return res.status(400).json({ error: 'E-mail e credential do Google são obrigatórios.' });
    }

    // Cadastro fechado: somente quem informa a senha da empresa (APP_PASSWORD) pode se autocadastrar.
    if (!APP_PASSWORD) {
      return res.status(503).json({ error: 'Cadastro pelo Google desabilitado. Entre em contato com o administrador.' });
    }
    if (typeof companyPassword !== 'string' || !safeEqual(companyPassword, APP_PASSWORD)) {
      return res.status(403).json({ error: 'Senha da empresa inválida. Entre em contato com o administrador.' });
    }

    const safeName = (name || 'Usuário Google').trim();

    try {
      const googleRes = await fetchGoogleTokenInfo(credential);
      if (!googleRes.ok) {
        return res.status(400).json({ error: 'Token do Google inválido ou expirado.' });
      }
      const googleData = await googleRes.json();

      // Valida a audiência (client_id) do token Google.
      if (!GOOGLE_ALLOWED_AUDIENCES.includes(googleData.aud)) {
        await logSecurity(req, res, `Cadastro Google com aud inesperada: ${googleData.aud || 'vazio'}`);
        return res.status(403).json({ error: 'Token do Google inválido (audiência não reconhecida).' });
      }

      if (googleData.email.toLowerCase().trim() !== email.toLowerCase().trim()) {
        return res.status(400).json({ error: 'E-mail informado não corresponde à conta do Google.' });
      }

      const existing = await sql`SELECT id FROM portal_users WHERE LOWER(email) = ${email.toLowerCase().trim()}`;
      if (existing && existing.length > 0) {
        return res.status(400).json({ error: 'Este e-mail já está cadastrado.' });
      }

      const role = 'user'; // Autocadastro via Google

      await sql`
        INSERT INTO portal_users (name, email, password_hash, role)
        VALUES (${safeName}, ${email.toLowerCase().trim()}, NULL, ${role})
      `;

      const userPayload = { uid: APP_UID, email: email.toLowerCase().trim(), name: safeName, role };
      const token = generateToken(userPayload);

      await logSecurity(req, res, `Novo usuário Google cadastrado via Primeiro Acesso: ${email}`);

      res.setHeader('Set-Cookie', buildAuthCookie(req, token));

      return res.json({ success: true, user: userPayload });
    } catch (err) {
      console.error('[AUTH] Erro ao cadastrar via Google:', err);
      return res.status(500).json({ error: 'Erro interno ao cadastrar com o Google.' });
    }
  }

  // ── Verificação de Token (OBRIGATÓRIA para todas as rotas exceto login e cadastros) ──
  const publicRoutes = new Set(['health', 'folha-push', 'telegram-webhook', 'telegram-daily-summary', 'muse-lancamentos', 'muse-saldos', 'muse-contas-contabeis', 'muse-criar-lancamento', 'muse-baixar-lancamento', 'muse-editar-lancamento', 'muse-transferencia-bancos', 'muse-banco-extrato', 'muse-criar-receita', 'muse-excluir-lancamento', 'muse-criar-fornecedor', 'muse-atividade-recente']);
  if (!publicRoutes.has(route) && !req.isMuseAuth) {
    let authorized = false;
    authMiddleware(req, res, () => {
      authorized = true;
    });
    if (!authorized) return;

    if (req.authUid === 'guest') {
      return res.status(403).json({ error: 'Usuário guest não autorizado.' });
    }

    // RBAC: perfil "consulta" tem acesso somente leitura (bloqueia qualquer mutação)
    const isReadOnlyAllowedPost = route === 'auth-logout' || route === 'logout' || route === 'ai-assistant';
    if (req.authRole === 'consulta' && !isReadOnlyAllowedPost && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      return res.status(403).json({ error: 'Perfil Consulta possui acesso somente leitura.' });
    }
  } else {
    if (route === 'folha-push') {
      // Rota de integração: autenticada por FOLHA_INTEGRATION_TOKEN no handler.
      // NUNCA confiamos em uid vindo do request. A integração SEMPRE escreve como o
      // tenant canônico do sistema (APP_UID). Isso impede que um token de integração
      // vazado crie/altere lançamentos de qualquer outro usuário.
      req.authUid = process.env.APP_UID || 'odair';
      req.authRole = 'admin';
    } else if (route === 'telegram-webhook' || route === 'telegram-daily-summary') {
      // Autenticada por TELEGRAM_WEBHOOK_SECRET / CRON_SECRET + TELEGRAM_ALLOWED_CHAT_IDS no handler.
      req.authUid = process.env.APP_UID || 'odair';
      req.authRole = 'admin';
    }
  }

  // BLOQUEAR qualquer tentativa de injeção de uid via query param
  if (req.query.uid && req.query.uid !== req.authUid) {
    await logSecurity(req, res, `Tentativa de injeção de UID: query.uid=${req.query.uid} vs authUid=${req.authUid}`);
    return res.status(403).json({ error: 'UID não corresponde ao usuário autenticado.' });
  }

  // ── Preparação do Body (JSON) ──────────────────────────
  if (req.body && typeof req.body === 'string' && req.headers['content-type']?.includes('application/json')) {
    try { req.body = JSON.parse(req.body); } catch (e) { /* ignore parse error */ }
  }

  // ── Sanitização ──────────────────────────────────────
  if (['POST', 'PUT'].includes(req.method) && req.body && route !== 'extract-boleto' && route !== 'extract-folha') {
    req.body = sanitizeObject(req.body);
  }

  return dbStorage.run({ uid: req.authUid, role: req.authRole }, async () => {
    try {
      // Rate limiting (após auth para não bloquear login). Rotas de auth já
      // foram cobradas no topo com failClosed — não cobrar duas vezes.
      if (!isAuthRoute && !(await checkRateLimit(req, res))) return;

      // Carregamento Dinâmico (Lazy Load)
      switch (route) {
        case 'db-check': { const m = await import('./_handlers/admin.js'); return m.handleDbCheck(req, res); }
        case 'stats': { const m = await import('./_handlers/stats.js'); return m.handleStats(req, res); }
        case 'transactions': { const m = await import('./_handlers/transactions.js'); return id ? m.handleTransactionById(req, res) : m.handleTransactions(req, res); }
        case 'transactions-batch': { const m = await import('./_handlers/transactions.js'); return m.handleTransactionsBatch(req, res); }
        case 'transactions-batch-update': { const m = await import('./_handlers/transactions.js'); return m.handleTransactionsBatchUpdate(req, res); }
        case 'transactions-lote-update': { const m = await import('./_handlers/transactions.js'); return m.handleUpdateLotePagamento(req, res); }
        case 'transactions-unify-undo': { const m = await import('./_handlers/transactions.js'); return m.handleUndoUnifyBatch(req, res); }
        case 'transactions-dedupe-movimentos': { const m = await import('./_handlers/transactions.js'); return m.handleTransactionsDedupeMovimentos(req, res); }
        case 'suppliers': { const m = await import('./_handlers/suppliers.js'); return id ? m.handleSupplierById(req, res) : m.handleSuppliers(req, res); }
        case 'suppliers-batch': { const m = await import('./_handlers/suppliers.js'); return m.handleSuppliersBatch(req, res); }
        case 'suppliers-merge': { const m = await import('./_handlers/suppliers.js'); return m.handleSuppliersMerge(req, res); }
        case 'suppliers-merge-auto': { const m = await import('./_handlers/suppliers.js'); return m.handleSuppliersMergeAuto(req, res); }
        case 'banks': { const m = await import('./_handlers/banks.js'); return id ? m.handleBankById(req, res) : m.handleBanks(req, res); }
        case 'contas-contabeis': { const m = await import('./_handlers/banks.js'); return m.handleContasContabeis(req, res); }
        case 'centros-custo': { const m = await import('./_handlers/banks.js'); return m.handleCentrosCusto(req, res); }
        case 'recorrencias': { const m = await import('./_handlers/recorrencias.js'); return m.handleRecorrencias(req, res); }
        case 'recorrencias-gerar': { const m = await import('./_handlers/recorrencias.js'); return m.handleGerarRecorrencias(req, res); }
        case 'audit-logs': { const m = await import('./_handlers/audit.js'); return m.handleAuditLogs(req, res); }
        case 'audit-resumo': { const m = await import('./_handlers/audit.js'); return m.handleAuditResumo(req, res); }
        case 'empresas': { const m = await import('./_handlers/empresas.js'); return m.handleEmpresas(req, res); }
        case 'empresas-criar': { const m = await import('./_handlers/empresas.js'); return m.handleEmpresaCreate(req, res); }
        case 'empresas-editar': { const m = await import('./_handlers/empresas.js'); return m.handleEmpresaUpdate(req, res); }
        case 'empresas-excluir': { const m = await import('./_handlers/empresas.js'); return m.handleEmpresaDelete(req, res); }
        case 'relatorio-pdf': { const m = await import('./_handlers/report.js'); return m.handleRelatorioPdf(req, res); }
        case 'ai-assistant': { const m = await import('./_handlers/aiAssistant.js'); return m.handleAiAssistant(req, res); }
        case 'muse-lancamentos': { const m = await import('./_handlers/muse.js'); return m.handleMuseLancamentos(req, res); }
        case 'muse-saldos': { const m = await import('./_handlers/muse.js'); return m.handleMuseSaldos(req, res); }
        case 'muse-contas-contabeis': { const m = await import('./_handlers/muse.js'); return m.handleMuseContasContabeis(req, res); }
        case 'muse-criar-lancamento': { const m = await import('./_handlers/muse.js'); return m.handleMuseCriarLancamento(req, res); }
        case 'muse-baixar-lancamento': { const m = await import('./_handlers/muse.js'); return m.handleMuseBaixaLancamento(req, res); }
        case 'muse-editar-lancamento': { const m = await import('./_handlers/muse.js'); return m.handleMuseEditarLancamento(req, res); }
        case 'muse-transferencia-bancos': { const m = await import('./_handlers/muse.js'); return m.handleMuseTransferenciaBancos(req, res); }
        case 'muse-banco-extrato': { const m = await import('./_handlers/muse.js'); return m.handleMuseBancoExtrato(req, res); }
        case 'muse-criar-receita': { const m = await import('./_handlers/muse.js'); return m.handleMuseCriarReceita(req, res); }
        case 'muse-excluir-lancamento': { const m = await import('./_handlers/muse.js'); return m.handleMuseExcluirLancamento(req, res); }
        case 'muse-criar-fornecedor': { const m = await import('./_handlers/muse.js'); return m.handleMuseCriarFornecedor(req, res); }
        case 'muse-baixar-lote': { const m = await import('./_handlers/muse.js'); return m.handleMuseBaixaLote(req, res); }
        case 'muse-estornar-baixa': { const m = await import('./_handlers/muse.js'); return m.handleMuseEstornarBaixa(req, res); }
        case 'muse-auditar-saldo': { const m = await import('./_handlers/muse.js'); return m.handleMuseAuditarSaldo(req, res); }
        case 'muse-fechar-banco': { const m = await import('./_handlers/muse.js'); return m.handleMuseFecharBanco(req, res); }
        case 'muse-reabrir-banco': { const m = await import('./_handlers/muse.js'); return m.handleMuseReabrirBanco(req, res); }
        case 'muse-dre': { const m = await import('./_handlers/muse.js'); return m.handleMuseDre(req, res); }
        case 'muse-projecao-caixa': { const m = await import('./_handlers/muse.js'); return m.handleMuseProjecaoCaixa(req, res); }
        case 'muse-atividade-recente': { const m = await import('./_handlers/muse.js'); return m.handleMuseAtividadeRecente(req, res); }
        case 'muse-regras':
        case 'muse-salvar-regra': { const m = await import('./_handlers/operacoes.js'); return m.handleRegrasClassificacao(req, res); }
        case 'muse-pendencias':
        case 'muse-resolver-pendencia': { const m = await import('./_handlers/operacoes.js'); return m.handlePendencias(req, res); }
        case 'muse-diagnostico': { const m = await import('./_handlers/operacoes.js'); return m.handleDiagnosticoQualidade(req, res); }
        case 'muse-orcamentos':
        case 'muse-salvar-orcamento': { const m = await import('./_handlers/operacoes.js'); return m.handleOrcamentos(req, res); }
        case 'muse-anexar-comprovante': { const m = await import('./_handlers/operacoes.js'); return m.handleAnexarComprovante(req, res); }
        case 'muse-ucs':
        case 'muse-salvar-uc': { const m = await import('./_handlers/gestaoAvancada.js'); return m.handleUnidadesConsumidoras(req, res); }
        case 'muse-emprestimos':
        case 'muse-salvar-emprestimo': { const m = await import('./_handlers/gestaoAvancada.js'); return m.handleEmprestimos(req, res); }
        case 'muse-metas-receita':
        case 'muse-salvar-meta-receita': { const m = await import('./_handlers/gestaoAvancada.js'); return m.handleMetasReceita(req, res); }
        case 'muse-fechamentos': { const m = await import('./_handlers/gestaoAvancada.js'); return m.handleFechamentosBancarios(req, res); }
        case 'importar-extrato-previa': { const m = await import('./_handlers/extratoImport.js'); return m.handleImportarExtratoPrevia(req, res); }
        case 'importar-extrato-responder': { const m = await import('./_handlers/extratoImport.js'); return m.handleImportarExtratoResponder(req, res); }
        case 'importar-extrato-confirmar': { const m = await import('./_handlers/extratoImport.js'); return m.handleImportarExtratoConfirmar(req, res); }
        case 'importar-extrato-desfazer': { const m = await import('./_handlers/extratoImport.js'); return m.handleImportarExtratoDesfazer(req, res); }
        case 'telegram-webhook': { const m = await import('./_handlers/telegram.js'); return m.handleTelegramWebhook(req, res); }
        case 'telegram-daily-summary': { const m = await import('./_handlers/telegram.js'); return m.handleTelegramDailySummary(req, res); }
        case 'telegram-weekly-summary': { const m = await import('./_handlers/telegram.js'); return m.handleTelegramWeeklySummary(req, res); }
        case 'extract-boleto': { const m = await import('./_handlers/boleto.js'); return m.handleExtractBoleto(req, res); }
        case 'extract-folha': { const m = await import('./_handlers/folhaExtract.js'); return m.handleExtractFolha(req, res); }
        case 'save-boleto-pattern': { const m = await import('./_handlers/boleto.js'); return m.handleSaveBoletoPattern(req, res); }
        case 'boleto-patterns': { const m = await import('./_handlers/boleto.js'); return id ? m.handleDeleteBoletoPattern(req, res) : m.handleBoletoPatterns(req, res); }
        case 'setup-tables': { const m = await import('./_handlers/admin.js'); return m.handleSetupTables(req, res); }
        case 'auth-users': { const m = await import('./_handlers/users.js'); return m.handleUsers(req, res); }
        case 'export-backup': { const m = await import('./_handlers/admin.js'); return m.handleExportBackup(req, res); }
        case 'backup-db': { const m = await import('./_handlers/admin.js'); return m.handleBackupDb(req, res); }
        case 'fix-receitas-tipo': { const m = await import('./_handlers/transactions.js'); return m.handleFixReceitasTipo(req, res); }
        case 'fix-rounding': { const m = await import('./fix-rounding.js'); return m.handleFixRounding(req, res); }
        case 'folha-push': { const m = await import('./_handlers/folha.js'); return m.handleFolhaPush(req, res); }
        case 'folha-segmentos': { const m = await import('./_handlers/folha.js'); return m.handleSegmentos(req, res); }
        case 'folha-professores': { const m = await import('./_handlers/folha.js'); return m.handleProfessores(req, res); }
        case 'folha-cargos': { const m = await import('./_handlers/folha.js'); return m.handleCargos(req, res); }
        case 'folha-lancamentos': { const m = await import('./_handlers/folha.js'); return m.handleLancamentos(req, res); }
        case 'folha-fechamentos': { const m = await import('./_handlers/folha.js'); return m.handleFechamentos(req, res); }
        case 'auth-session': {
          const decoded = verifyToken(req);
          if (!decoded) return res.status(401).json({ error: 'Sessão expirada' });
          return res.json({ user: { uid: decoded.uid, email: decoded.email, name: decoded.name, role: decoded.role } });
        }
        case 'auth-logout':
        case 'logout': {
          res.setHeader('Set-Cookie', buildAuthCookie(req, '', 0));
          return res.json({ message: 'Logged out successfully' });
        }
        default: return res.status(404).json({ error: 'Route not found' });
      }
    } catch (e) {
      console.error('[API Router Error]:', e);
      return res.status(500).json({ error: 'Erro interno no servidor' });
    } finally {
      const duration = Date.now() - startTime;
      const shouldLog =
        !SKIP_LOG_ROUTES.has(route)
        && res.statusCode !== 429
        && (LOG_SUCCESS_REQUESTS || res.statusCode >= 400 || duration >= SLOW_REQUEST_LOG_MS);

      if (shouldLog) {
        try {
          const { logRequest } = await import('./_handlers/admin.js');
          await logRequest(req, res, startTime);
        } catch (logErr) {
          console.error('[logRequest] erro:', logErr.message);
        }
      }
    }
  });
}

// Import inline para evitar circular dependency
async function logSecurity(req, res, event) {
  const { logSecurity: _logSecurity } = await import('./_utils.js');
  return _logSecurity(req, res, event);
}
