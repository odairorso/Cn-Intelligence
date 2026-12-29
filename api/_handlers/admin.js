import { sql } from '../_db.js';
import { logSecurity, handleError } from '../_utils.js';
import bcrypt from 'bcryptjs';

let apiLogsTableChecked = false;

async function ensureApiLogsTable() {
  if (apiLogsTableChecked) return;
  apiLogsTableChecked = true;
  try {
    await sql`CREATE TABLE IF NOT EXISTS api_logs (
      id SERIAL PRIMARY KEY,
      timestamp TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      route TEXT NOT NULL,
      method TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      response_size_bytes INTEGER NOT NULL DEFAULT 0
    )`;
    // O hardening.sql cria a mesma tabela com `response_size`; garante que a
    // coluna usada no INSERT exista em qualquer uma das duas formas.
    await sql`ALTER TABLE api_logs ADD COLUMN IF NOT EXISTS response_size INTEGER NOT NULL DEFAULT 0`;
  } catch (e) {
    apiLogsTableChecked = false;
    throw e;
  }
}

// POST /api?route=setup-tables
export async function handleSetupTables(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  // Somente administradores podem executar o setup de tabelas
  const uid = req.authUid;
  if (!uid || req.authRole !== 'admin') {
    return res.status(403).json({ error: 'Acesso negado: apenas administradores podem configurar tabelas.' });
  }

  try {
    await sql`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`;

    
    // Tabela de usuários
    await sql`CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      uid VARCHAR(255) UNIQUE NOT NULL,
      email VARCHAR(255),
      display_name VARCHAR(255),
      photo_url TEXT,
      password_hash TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )`;

    // Tabela de usuários do portal
    await sql`CREATE TABLE IF NOT EXISTS portal_users (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      name VARCHAR(255),
      role VARCHAR(50) DEFAULT 'user',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )`;
    await sql`CREATE INDEX IF NOT EXISTS idx_portal_users_email ON portal_users(email)`;

    // Seeder de usuário admin do portal se vazio
    const checkUsers = await sql`SELECT COUNT(*)::int as count FROM portal_users`;
    if (checkUsers[0].count === 0) {
      const defaultEmail = process.env.APP_EMAIL || 'user@cn.com';
      const defaultPassword = process.env.APP_PASSWORD;
      if (defaultPassword) {
        const hash = await bcrypt.hash(defaultPassword, 10);
        await sql`
          INSERT INTO portal_users (email, password_hash, name, role)
          VALUES (${defaultEmail}, ${hash}, 'Administrador', 'admin')
        `;
      }
    }

    // Tabela de contas contábeis
    await sql`CREATE TABLE IF NOT EXISTS contas_contabeis (
      id SERIAL PRIMARY KEY,
      codigo VARCHAR(20) UNIQUE NOT NULL,
      nome VARCHAR(255) NOT NULL,
      tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('RECEITA', 'DESPESA')),
      ativo BOOLEAN DEFAULT true,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )`;

    // Seeder de contas contábeis padrão
    const defaultAccounts = [
      { codigo: '3.1',  nome: 'Folha de Pagamento',    tipo: 'DESPESA' },
      { codigo: '3.2',  nome: 'Aluguel',               tipo: 'DESPESA' },
      { codigo: '3.3',  nome: 'Água / Luz / Telefone', tipo: 'DESPESA' },
      { codigo: '3.4',  nome: 'Material de Escritório',tipo: 'DESPESA' },
      { codigo: '3.5',  nome: 'Segurança',             tipo: 'DESPESA' },
      { codigo: '3.6',  nome: 'Editoras',              tipo: 'DESPESA' },
      { codigo: '3.7',  nome: 'Impostos',              tipo: 'DESPESA' },
      { codigo: '3.8',  nome: 'Manutenção',            tipo: 'DESPESA' },
      { codigo: '3.9',  nome: 'Tarifas Bancárias',     tipo: 'DESPESA' },
      { codigo: '3.10', nome: 'Juros / Multas',        tipo: 'DESPESA' },
      { codigo: '3.11', nome: 'Outras Despesas',       tipo: 'DESPESA' },
      { codigo: '3.12', nome: 'Pagamento de Empréstimo', tipo: 'DESPESA' },
      { codigo: '3.13', nome: 'PIS / COFINS',          tipo: 'DESPESA' },
      { codigo: '3.14', nome: 'PIS',                   tipo: 'DESPESA' },
      { codigo: '3.15', nome: 'COFINS',                tipo: 'DESPESA' },
      { codigo: '3.31', nome: 'Festa / Evento Dia dos Pais', tipo: 'DESPESA' },
      { codigo: '3.36', nome: 'Festa / Evento Dia das Crianças', tipo: 'DESPESA' },
      { codigo: '3.37', nome: 'Plano de Saúde',                  tipo: 'DESPESA' },
      { codigo: '3.38', nome: 'Vale / Adiantamento Salarial',    tipo: 'DESPESA' },
      { codigo: '4.1',  nome: 'Mensalidades',          tipo: 'RECEITA' },
      { codigo: '4.2',  nome: 'Repasses',              tipo: 'RECEITA' },
      { codigo: '4.3',  nome: 'Matrículas',            tipo: 'RECEITA' },
      { codigo: '4.4',  nome: 'Permutas / Convênios',  tipo: 'RECEITA' },
      { codigo: '4.5',  nome: 'Aplicação Bancária',    tipo: 'RECEITA' },
      { codigo: '4.6',  nome: 'Outras Receitas',       tipo: 'RECEITA' },
      { codigo: '4.7',  nome: 'Dia das Mães',          tipo: 'RECEITA' },
      { codigo: '4.8',  nome: 'Aluguel',               tipo: 'RECEITA' },
      { codigo: '4.9',  nome: 'Receita Cartão',        tipo: 'RECEITA' },
      { codigo: '4.10', nome: 'Empréstimo',            tipo: 'RECEITA' },
      { codigo: '4.11', nome: 'Rendimentos de Aplicações Financeiras', tipo: 'RECEITA' },
      { codigo: '4.12', nome: 'Dia dos Pais',          tipo: 'RECEITA' },
      { codigo: '4.13', nome: 'Dia das Crianças',      tipo: 'RECEITA' }
    ];

    for (const acc of defaultAccounts) {
      await sql`
        INSERT INTO contas_contabeis (codigo, nome, tipo)
        VALUES (${acc.codigo}, ${acc.nome}, ${acc.tipo})
        ON CONFLICT (codigo) DO UPDATE SET nome = EXCLUDED.nome, tipo = EXCLUDED.tipo, ativo = true
      `;
    }

    // Soft Delete + Auditoria (colunas adicionais em transactions)
    await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP`;
    await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS deleted_by TEXT`;
    await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS created_by TEXT`;
    await sql`ALTER TABLE transactions ADD COLUMN IF NOT EXISTS updated_by TEXT`;

    // Tabela de Auditoria
    await sql`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        user_uid TEXT NOT NULL,
        action VARCHAR(20) NOT NULL,
        tabela VARCHAR(50) NOT NULL DEFAULT 'transactions',
        record_id TEXT,
        dados_antigos JSONB,
        dados_novos JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_record ON audit_logs(record_id)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_uid)`;

    // Tabela de segmentos
    await sql`CREATE TABLE IF NOT EXISTS segmentos (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      uid VARCHAR(255) NOT NULL,
      nome TEXT NOT NULL,
      horas_semanais NUMERIC(10,2) NOT NULL DEFAULT 10,
      perc_repouso NUMERIC(10,4) NOT NULL DEFAULT 0.1667,
      ha_percent NUMERIC(10,4) NOT NULL DEFAULT 0.05,
      valor_hora NUMERIC(10,2) NOT NULL DEFAULT 0,
      ajuda_custo NUMERIC(10,2) NOT NULL DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      UNIQUE (uid, nome)
    )`;

    // Tabela de professores
    await sql`CREATE TABLE IF NOT EXISTS professores (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      uid VARCHAR(255) NOT NULL,
      nome TEXT NOT NULL,
      cpf TEXT NOT NULL,
      data_admissao DATE NOT NULL DEFAULT CURRENT_DATE,
      horas_semanais NUMERIC(10,2),
      valor_hora NUMERIC(10,2),
      ajuda_custo NUMERIC(10,2),
      ativo BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )`;

    // Relacionamento N:N professor <-> segmento
    await sql`CREATE TABLE IF NOT EXISTS professor_segmentos (
      professor_id UUID NOT NULL REFERENCES professores(id) ON DELETE CASCADE,
      segmento_id UUID NOT NULL REFERENCES segmentos(id) ON DELETE CASCADE,
      horas_semanais NUMERIC(10,2) NOT NULL DEFAULT 0,
      PRIMARY KEY (professor_id, segmento_id)
    )`;

    // Lançamentos mensais
    await sql`CREATE TABLE IF NOT EXISTS lancamentos (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      uid VARCHAR(255) NOT NULL,
      professor_id UUID NOT NULL REFERENCES professores(id) ON DELETE CASCADE,
      segmento_id UUID NOT NULL REFERENCES segmentos(id) ON DELETE CASCADE,
      competencia TEXT NOT NULL, -- YYYY-MM
      horas_mensais NUMERIC(10,2) NOT NULL,
      repouso NUMERIC(10,2) NOT NULL,
      horas_atividade NUMERIC(10,2) NOT NULL,
      total_horas NUMERIC(10,2) NOT NULL,
      ajuda_custo NUMERIC(10,2) NOT NULL,
      total_pagar NUMERIC(12,2) NOT NULL,
      status TEXT NOT NULL DEFAULT 'aberto',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      CONSTRAINT lanc_status_chk CHECK (status IN ('aberto','fechado'))
    )`;

    // Fechamentos
    await sql`CREATE TABLE IF NOT EXISTS fechamentos (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      uid VARCHAR(255) NOT NULL,
      competencia TEXT NOT NULL,
      data_fechamento DATE NOT NULL DEFAULT CURRENT_DATE,
      observacao TEXT,
      total_geral NUMERIC(12,2) NOT NULL DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
      UNIQUE (uid, competencia)
    )`;

    // Índices
    await sql`CREATE INDEX IF NOT EXISTS idx_lanc_uid_comp ON lancamentos (uid, competencia)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_fech_uid_comp ON fechamentos (uid, competencia)`;

    // Seeder de segmentos padrão
    const defaultSegments = [
      ['Berçário I', 10, 1/6, 0.05, 17.68, 10.00],
      ['Berçário II', 10, 1/6, 0.05, 17.68, 0.00],
      ['Ed. Infantil', 10, 1/6, 0.05, 17.68, 0.00],
      ['Fund. I', 10, 1/6, 0.05, 19.59, 0.00],
      ['Fund. II', 10, 1/6, 0.20, 26.32, 0.00],
      ['Ens. Médio', 10, 1/6, 0.20, 26.32, 0.00],
      ['Estagiária', 30, 0, 0, 0, 1000.00],
      ['Monitora', 0, 0, 0, 0, 1621.00]
    ];

    const uid = req.authUid;
    if (!uid) {
      return res.status(401).json({ error: 'Autenticação necessária para seed de tabelas.' });
    }
    for (const [nome, hs, pr, ha, vh, aj] of defaultSegments) {
      await sql`
        INSERT INTO segmentos (uid, nome, horas_semanais, perc_repouso, ha_percent, valor_hora, ajuda_custo)
        VALUES (${uid}, ${nome}, ${hs}, ${pr}, ${ha}, ${vh}, ${aj})
        ON CONFLICT (uid, nome)
        DO NOTHING
      `;
    }

    // Índice de expressão para busca imutável no nome de fornecedores (otimização de join)
    await sql`CREATE INDEX IF NOT EXISTS idx_suppliers_unaccent_nome ON suppliers (immutable_unaccent(nome))`;

    return res.json({ message: 'Tables verified/created and default accounts seeded successfully' });
  } catch (e) {
    return handleError(res, e, 'admin.js handleSetupTables');
  }
}

// GET /api?route=db-check
export async function handleDbCheck(req, res) {
  if (req.authRole !== 'admin') {
    return res.status(403).json({ ok: false, error: 'Acesso negado' });
  }
  try {
    const rows = await sql`SELECT 1 AS ok, version(), current_database() as db`;
    return res.json({ ok: true, info: rows[0] });
  } catch (e) {
    console.error('[admin.js handleDbCheck Error]:', e);
    return res.status(500).json({ ok: false, error: 'Erro interno no servidor' });
  }
}

// GET /api?route=export-backup
export async function handleExportBackup(req, res) {
  // Protegido por JWT de admin (via cookie HttpOnly cn_jwt_token)
  const uid = req.authUid;
  const role = req.authRole;
  if (!uid || role !== 'admin') {
    await logSecurity(req, res, 'Tentativa de backup sem permissão de admin');
    return res.status(403).json({ error: 'Acesso negado: apenas administradores podem exportar backup.' });
  }

  try {
    await ensureApiLogsTable();
    const [txs, sups, banks] = await Promise.all([
      sql`SELECT * FROM transactions WHERE uid = ${uid} OR uid IS NULL`,
      sql`SELECT * FROM suppliers WHERE uid = ${uid} OR uid IS NULL`,
      sql`SELECT * FROM banks WHERE uid = ${uid} OR uid IS NULL`
    ]);
    return res.json({ timestamp: new Date(), data: { transactions: txs, suppliers: sups, banks } });
  } catch (e) {
    return handleError(res, e, 'admin.js handleExportBackup');
  }
}

// Logging Helpers
export async function logRequest(req, res, startTime, responseSize = 0) {
  const duration = Date.now() - startTime;
  try {
    await ensureApiLogsTable();
    await sql`
      INSERT INTO api_logs (route, method, status_code, duration_ms, response_size)
      VALUES (${req.query.route || "unknown"}, ${req.method}, ${res.statusCode}, ${duration}, ${responseSize})
    `;
  } catch (e) {
    console.error("[logRequest] Error:", e.message);
  }
}

// GET /api?route=backup-db — dispara um backup completo do banco (admin)
// Gera um .sql com INSERTs de todas as tabelas e envia para download.
export async function handleBackupDb(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (!req.authUid || req.authRole !== 'admin') {
    await logSecurity(req, res, 'Tentativa de backup sem permissão de admin');
    return res.status(403).json({ error: 'Acesso negado: apenas administradores podem gerar backup.' });
  }

  const { execFile } = await import('child_process');
  const fs = await import('fs');
  const path = await import('path');

  try {
    // Roda o script de backup (gera .sql na pasta backups/)
    await new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        [path.join(process.cwd(), 'scripts', 'backup-db.cjs')],
        { cwd: process.cwd(), timeout: 180000 },
        (err) => (err ? reject(err) : resolve())
      );
    });

    // Encontra o backup mais recente
    const backupsDir = path.join(process.cwd(), 'backups');
    const files = fs.readdirSync(backupsDir)
      .filter((f) => f.startsWith('backup_cn_') && f.endsWith('.sql'))
      .sort()
      .reverse();
    if (files.length === 0) {
      return res.status(500).json({ error: 'Backup gerado, mas nenhum arquivo encontrado.' });
    }
    const latest = path.join(backupsDir, files[0]);
    const stats = fs.statSync(latest);

    res.setHeader('Content-Type', 'application/sql');
    res.setHeader('Content-Disposition', `attachment; filename="${files[0]}"`);
    res.setHeader('Content-Length', String(stats.size));
    const stream = fs.createReadStream(latest);
    stream.pipe(res);
  } catch (e) {
    console.error('[backup-db] erro:', e?.message || e);
    return res.status(500).json({ error: 'Erro ao gerar backup do banco.' });
  }
}
