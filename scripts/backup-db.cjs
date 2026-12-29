#!/usr/bin/env node
// Backup lógico completo do banco CN Financeiro (nº 4 do diagnóstico).
// Não depende de pg_dump: usa apenas node-postgres (já instalado).
// Gera um arquivo .sql com INSERTs de todas as tabelas públicas.
// Uso: node scripts/backup-db.js   (ou via rota /api?route=backup-db)
require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, statement_timeout: 120000 });

const escapeSql = (v) => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  const s = String(v);
  return "'" + s.replace(/'/g, "''") + "'";
};

(async () => {
  const outDir = path.join(process.cwd(), 'backups');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `backup_cn_${stamp}.sql`;
  const filePath = path.join(outDir, fileName);

  // Lista todas as tabelas públicas
  const tables = await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
  );

  const lines = [];
  lines.push(`-- Backup do CN Financeiro — gerado em ${new Date().toISOString()}`);
  lines.push(`-- Banco: ${process.env.DATABASE_URL ? process.env.DATABASE_URL.split('@')[1] || 'oculto' : 'oculto'}`);
  lines.push(`-- Tabelas: ${tables.rows.length}`);
  lines.push('');

  for (const { table_name } of tables.rows) {
    // Ignora a tabela de backup se existir
    if (table_name === 'backups') continue;
    const cols = await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
      [table_name]
    );
    const colNames = cols.rows.map((c) => c.column_name).join(', ');
    const rows = await pool.query(`SELECT * FROM public.${table_name}`);
    lines.push(`-- Tabela: ${table_name} (${rows.rows.length} registros)`);
    lines.push(`TRUNCATE TABLE public.${table_name} RESTART IDENTITY CASCADE;`);
    for (const row of rows.rows) {
      const vals = colNames.split(', ').map((c) => escapeSql(row[c])).join(', ');
      lines.push(`INSERT INTO public.${table_name} (${colNames}) VALUES (${vals});`);
    }
    lines.push('');
  }

  lines.push('-- Fim do backup');
  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');

  console.log('✓ Backup gerado:', filePath);
  console.log('  Tabelas exportadas:', tables.rows.length);
  console.log('  Tamanho: ~', (lines.join('\n').length / 1024).toFixed(1), 'KB');

  await pool.end();
  process.exit(0);
})().catch((e) => {
  console.error('ERRO no backup:', e.message);
  process.exit(1);
});
