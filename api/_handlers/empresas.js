// CRUD de empresas (nº 3 do diagnóstico — tabela de empresas de verdade).
// Lista, cria, edita e desativa empresas. A escrita é restrita a admin (RLS).
import { sql } from '../_db.js';
import { verifyToken } from '../_middlewares/auth.js';
import { handleError } from '../_utils.js';

const toInt = (v, fallback) => {
  const n = Number.parseInt(v, 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

// GET /api?route=empresas — lista empresas (ativa/inativa, admin vê todas)
export async function handleEmpresas(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const decoded = verifyToken(req);
  if (!decoded) return res.status(401).json({ error: 'Autenticação necessária.' });
  const role = decoded.role || 'consulta';
  if (role !== 'admin' && role !== 'financeiro' && role !== 'consulta') {
    return res.status(403).json({ error: 'Acesso negado.' });
  }

  try {
    const ativo = req.query.ativo === 'false' ? false : true;
    const rows = await sql`
      SELECT id, nome, ativo, criado_em
      FROM empresas
      WHERE ativo = ${ativo}
      ORDER BY nome ASC
    `;
    return res.json(rows);
  } catch (e) {
    return handleError(res, e, 'empresas list');
  }
}

// POST /api?route=empresas — cria empresa (apenas admin)
export async function handleEmpresaCreate(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const decoded = verifyToken(req);
  if (!decoded || decoded.role !== 'admin') {
    return res.status(403).json({ error: 'Apenas administradores podem cadastrar empresas.' });
  }

  const { nome } = req.body || {};
  if (!nome || String(nome).trim().length < 2) {
    return res.status(400).json({ error: 'Informe o nome da empresa (mínimo 2 caracteres).' });
  }

  try {
    const rows = await sql`
      INSERT INTO empresas (nome, ativo)
      VALUES (${String(nome).trim()}, true)
      RETURNING id, nome, ativo, criado_em
    `;
    return res.status(201).json(rows[0]);
  } catch (e) {
    if (e?.code === '23505') { // unique_violation
      return res.status(409).json({ error: 'Já existe uma empresa com esse nome.' });
    }
    return handleError(res, e, 'empresas create');
  }
}

// PUT /api?route=empresas&id=X — edita/desativa empresa (apenas admin)
export async function handleEmpresaUpdate(req, res) {
  if (req.method !== 'PUT') return res.status(405).json({ error: 'Method not allowed' });
  const decoded = verifyToken(req);
  if (!decoded || decoded.role !== 'admin') {
    return res.status(403).json({ error: 'Apenas administradores podem editar empresas.' });
  }

  const id = toInt(req.query.id, 0);
  if (!id) return res.status(400).json({ error: 'ID da empresa inválido.' });

  const { nome, ativo } = req.body || {};
  const sets = [];
  const values = [];
  if (nome !== undefined) { sets.push(`nome = $${values.push(String(nome).trim())}`); values.push(String(nome).trim()); }
  if (ativo !== undefined) { sets.push(`ativo = $${values.push(ativo === true)}`); values.push(ativo === true); }
  if (sets.length === 0) return res.status(400).json({ error: 'Nenhum campo para atualizar.' });

  try {
    const sets = [];
    const values = [];
    let pIdx = 1;
    if (nome !== undefined) { sets.push(`nome = $${pIdx++}`); values.push(String(nome).trim()); }
    if (ativo !== undefined) { sets.push(`ativo = $${pIdx++}`); values.push(ativo === true); }
    if (sets.length === 0) return res.status(400).json({ error: 'Nenhum campo para atualizar.' });

    const rows = await sql.unsafe(
      `UPDATE empresas SET ${sets.join(', ')} WHERE id = $${pIdx++} RETURNING id, nome, ativo, criado_em`,
      [...values, id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Empresa não encontrada.' });
    return res.json(rows[0]);
  } catch (e) {
    if (e?.code === '23505') {
      return res.status(409).json({ error: 'Já existe uma empresa com esse nome.' });
    }
    return handleError(res, e, 'empresas update');
  }
}

// DELETE /api?route=empresas&id=X — desativa empresa (apenas admin, não exclui para não quebrar lançamentos)
export async function handleEmpresaDelete(req, res) {
  if (req.method !== 'DELETE') return res.status(405).json({ error: 'Method not allowed' });
  const decoded = verifyToken(req);
  if (!decoded || decoded.role !== 'admin') {
    return res.status(403).json({ error: 'Apenas administradores podem desativar empresas.' });
  }

  const id = toInt(req.query.id, 0);
  if (!id) return res.status(400).json({ error: 'ID da empresa inválido.' });

  try {
    // Não exclui: apenas desativa (lançamentos históricos mantêm a referência via empresa_id)
    const rows = await sql`
      UPDATE empresas SET ativo = false WHERE id = ${id} RETURNING id, nome, ativo
    `;
    if (rows.length === 0) return res.status(404).json({ error: 'Empresa não encontrada.' });
    return res.json(rows[0]);
  } catch (e) {
    return handleError(res, e, 'empresas delete');
  }
}
