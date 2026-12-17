import { sql } from '../_db.js';
import { verifyToken } from '../_middlewares/auth.js';
import { logSecurity, handleError } from '../_utils.js';
import bcrypt from 'bcryptjs';

export async function handleUsers(req, res) {
  const decoded = verifyToken(req);
  if (!decoded || decoded.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso negado: apenas administradores podem gerenciar usuários.' });
  }

  const { method } = req;

  try {
    switch (method) {
      case 'GET': {
        const users = await sql`
          SELECT id, email, name, role, created_at 
          FROM portal_users 
          ORDER BY name ASC
        `;
        return res.json(users);
      }

      case 'POST': {
        const { email, password, name, role } = req.body || {};

        if (!email || !password || !name) {
          return res.status(400).json({ error: 'Todos os campos (e-mail, senha, nome) são obrigatórios.' });
        }

        const cleanEmail = email.toLowerCase().trim();
        const allowedRoles = new Set(['admin', 'financeiro', 'consulta', 'user']);
        const userRole = allowedRoles.has(role) ? role : 'financeiro';

        // Verifica se o usuário já existe
        const existing = await sql`
          SELECT id FROM portal_users WHERE LOWER(email) = ${cleanEmail}
        `;
        if (existing && existing.length > 0) {
          return res.status(400).json({ error: 'Este e-mail já está cadastrado.' });
        }

        // Criptografa a senha (assíncrono: não bloqueia o event loop)
        const hash = await bcrypt.hash(password, 10);

        // Insere o novo usuário
        await sql`
          INSERT INTO portal_users (email, password_hash, name, role)
          VALUES (${cleanEmail}, ${hash}, ${name}, ${userRole})
        `;

        await logSecurity(req, res, `Usuário criado: ${cleanEmail} com papel ${userRole}`);
        return res.status(201).json({ message: 'Usuário cadastrado com sucesso!' });
      }

      case 'PUT': {
        const { id } = req.query;
        const { role } = req.body || {};
        if (!id) return res.status(400).json({ error: 'ID do usuário é obrigatório.' });
        const allowedRoles = new Set(['admin', 'financeiro', 'consulta', 'user']);
        if (!allowedRoles.has(role)) {
          return res.status(400).json({ error: 'Perfil inválido. Use admin, financeiro ou consulta.' });
        }

        const users = await sql`SELECT id, email, role FROM portal_users WHERE id = ${id}`;
        if (!users || users.length === 0) {
          return res.status(404).json({ error: 'Usuário não encontrado.' });
        }

        const target = users[0];
        if (target.role === 'admin' && role !== 'admin') {
          const admins = await sql`SELECT COUNT(*)::int AS count FROM portal_users WHERE role = 'admin'`;
          if ((admins[0]?.count ?? 0) <= 1) {
            return res.status(400).json({ error: 'Não é possível remover o perfil admin do último administrador.' });
          }
        }

        const updated = await sql`
          UPDATE portal_users
          SET role = ${role}, updated_at = NOW()
          WHERE id = ${id}
          RETURNING id, email, name, role, created_at`;

        await logSecurity(req, res, `Perfil alterado: ${target.email} (${target.role} -> ${role})`);
        return res.json(updated[0]);
      }

      case 'DELETE': {
        const { id } = req.query;
        if (!id) {
          return res.status(400).json({ error: 'ID do usuário é obrigatório.' });
        }

        // Busca o usuário para verificação
        const users = await sql`
          SELECT email, role FROM portal_users WHERE id = ${id}
        `;
        if (!users || users.length === 0) {
          return res.status(404).json({ error: 'Usuário não encontrado.' });
        }

        const user = users[0];

        // Impede de excluir o próprio usuário conectado
        if (user.email.toLowerCase() === decoded.email.toLowerCase()) {
          return res.status(400).json({ error: 'Você não pode excluir a sua própria conta administrador.' });
        }

        // Impede de excluir o último administrador (sem admin o portal fica
        // sem ninguém capaz de gerenciar usuários).
        if (user.role === 'admin') {
          const admins = await sql`SELECT COUNT(*)::int AS count FROM portal_users WHERE role = 'admin'`;
          if ((admins[0]?.count ?? 0) <= 1) {
            return res.status(400).json({ error: 'Não é possível excluir o último administrador.' });
          }
        }

        // Executa a exclusão
        await sql`
          DELETE FROM portal_users WHERE id = ${id}
        `;

        await logSecurity(req, res, `Usuário excluído: ${user.email}`);
        return res.json({ message: 'Usuário excluído com sucesso.' });
      }

      default:
        res.setHeader('Allow', ['GET', 'POST', 'PUT', 'DELETE']);
        return res.status(405).json({ error: `Método ${method} não permitido` });
    }
  } catch (e) {
    return handleError(res, e, 'users.js handleUsers');
  }
}
