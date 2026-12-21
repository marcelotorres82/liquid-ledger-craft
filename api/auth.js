import prisma from '../lib/prisma.js';
import bcrypt from 'bcryptjs';
import { generateToken, createTokenCookie, clearTokenCookie, verifyToken } from '../lib/auth.js';
import { setCorsHeaders } from '../lib/cors.js';
import { handleApiError, AppError } from '../lib/errorHandler.js';
import { enforceRateLimit } from '../lib/rateLimit.js';

// Hash bcrypt válido usado quando o usuário não existe, para que o tempo de
// resposta não revele quais logins estão cadastrados.
const DUMMY_PASSWORD_HASH = '$2a$12$qFqfoBQ6/mNLZpWTB3qL4.txE.oHn2Zd1nvH1Fn8sc42yiNJ7qRdm';
const MAX_LOGIN_LENGTH = 100;
// bcrypt considera apenas os primeiros 72 bytes; limitar evita abuso de CPU.
const MAX_PASSWORD_LENGTH = 128;

export default async function handler(req, res) {
  setCorsHeaders(req, res);
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Método não permitido' });
  }

  const { action, email, login, senha } = req.body ?? {};

  // LOGIN
  if (action === 'login') {
    if (!enforceRateLimit(req, res, { scope: 'auth-login', limit: 8, windowMs: 15 * 60 * 1000 })) {
      return;
    }
    try {
      const identificador = typeof (login ?? email) === 'string' ? (login ?? email).trim() : '';
      if (!identificador || identificador.length > MAX_LOGIN_LENGTH) {
        return res.status(400).json({ success: false, message: 'Login é obrigatório' });
      }
      if (typeof senha !== 'string' || !senha || senha.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({ success: false, message: 'Senha é obrigatória' });
      }

      // Limite adicional por login, para dificultar força bruta distribuída por vários IPs.
      if (!enforceRateLimit(req, res, {
        scope: 'auth-login-account',
        key: identificador.toLowerCase(),
        limit: 10,
        windowMs: 15 * 60 * 1000,
      })) {
        return;
      }

      const user = await prisma.usuario.findFirst({
        where: {
          OR: [{ email: identificador }, { nome: identificador }],
        },
      });

      const validPassword = await bcrypt.compare(senha, user?.senha || DUMMY_PASSWORD_HASH);

      if (!user || !validPassword) {
        return res.status(401).json({ success: false, message: 'Login ou senha inválidos' });
      }

      const token = generateToken(user.id, user.email);
      res.setHeader('Set-Cookie', createTokenCookie(token));

      return res.status(200).json({
        success: true,
        message: 'Login realizado com sucesso',
        user: {
          id: user.id,
          nome: user.nome,
          email: user.email,
        },
      });
    } catch (error) {
      return handleApiError(error, res);
    }
  }

  // LOGOUT
  if (action === 'logout') {
    res.setHeader('Set-Cookie', clearTokenCookie());
    return res.status(200).json({ success: true, message: 'Logout realizado' });
  }

  // CHECK AUTH
  if (action === 'check') {
    const userId = await verifyToken(req);

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Não autenticado' });
    }

    try {
      const user = await prisma.usuario.findUnique({
        where: { id: userId },
        select: {
          id: true,
          nome: true,
          email: true,
        },
      });

      if (!user) {
        return res.status(401).json({ success: false, message: 'Usuário não encontrado' });
      }

      return res.status(200).json({
        success: true,
        user,
      });
    } catch (error) {
      return handleApiError(error, res);
    }
  }

  return res.status(400).json({ success: false, message: 'Ação inválida' });
}
