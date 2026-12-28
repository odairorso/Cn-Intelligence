// Resolvers compartilhados entre o agente de IA (bot do Telegram) e a API do Muse.
// Resolvem conta contábil (por id, código ou nome) e empresa (pela grafia mais usada/canônica).
// Fonte única de verdade — evita a duplicação e o bug de "primeira em ordem alfabética".
import { sql } from './_db.js';

export const normKey = (s) => String(s || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toUpperCase().replace(/[^A-Z0-9]/g, '');

// Resolve conta contábil por id (número), código ("3.2") ou nome ("Aluguel").
// Retorna a linha da contas_contabeis ou null.
export async function resolveContaContabil(term) {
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

// Resolve empresa contra as existentes, devolvendo a GRAFIA MAIS USADA (canônica).
// `scope` é um fragmento SqlQuery com o filtro de tenant (ex.: sql`uid = ${uid}`).
export async function resolveEmpresa(term, scope) {
  const raw = String(term ?? '').trim();
  if (!raw) return null;
  const rows = await sql`
    SELECT TRIM(empresa) AS empresa, COUNT(*)::int AS qtd
    FROM transactions
    WHERE ${scope} AND deleted_at IS NULL AND empresa IS NOT NULL AND TRIM(empresa) != ''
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
