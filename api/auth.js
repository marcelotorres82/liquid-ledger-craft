import prisma from '../lib/prisma.js';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import {
  generateToken,
  createTokenCookie,
  clearTokenCookie,
  verifyToken,
  createOAuthState,
  clearOAuthStateCookie,
  verifyOAuthState,
} from '../lib/auth.js';
import { setCorsHeaders } from '../lib/cors.js';
import { handleApiError } from '../lib/errorHandler.js';
import { enforceRateLimit } from '../lib/rateLimit.js';

// Hash bcrypt válido usado quando o usuário não existe, para que o tempo de
// resposta não revele quais logins estão cadastrados.
const DUMMY_PASSWORD_HASH = '$2a$12$qFqfoBQ6/mNLZpWTB3qL4.txE.oHn2Zd1nvH1Fn8sc42yiNJ7qRdm';
const MAX_LOGIN_LENGTH = 100;
// bcrypt considera apenas os primeiros 72 bytes; limitar evita abuso de CPU.
const MAX_PASSWORD_LENGTH = 128;

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const GOOGLE_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';

function getOrigin(req) {
  if (process.env.FRONTEND_URL) {
    return process.env.FRONTEND_URL.replace(/\/$/, '');
  }
  const forwardedHost = req.headers?.['x-forwarded-host'];
  const host = String(forwardedHost || req.headers?.host || 'localhost:3001').split(',')[0].trim();
  const forwardedProto = req.headers?.['x-forwarded-proto'];
  const proto = String(
    forwardedProto || (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https')
  )
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function getGoogleRedirectUri(req) {
  if (process.env.GOOGLE_REDIRECT_URI) {
    return process.env.GOOGLE_REDIRECT_URI.trim();
  }
  return `${getOrigin(req)}/api/auth/google/callback`;
}

export function isGoogleEmailAllowed(email, env = process.env) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  const rawAllowed = String(
    env.GOOGLE_ALLOWED_EMAILS || env.ALLOWED_GOOGLE_EMAILS || ''
  ).trim();
  if (!rawAllowed) return true;
  const allowedSet = new Set(
    rawAllowed
      .split(/[,\s;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
  return allowedSet.size === 0 || allowedSet.has(normalized);
}

export async function resolveOrCreateGoogleUser(prismaClient, profile, env = process.env) {
  const email = String(profile.email || '').trim().toLowerCase();
  const displayName = String(profile.name || email.split('@')[0] || 'Usuário').trim();

  const configuredId = Number.parseInt(
    env.GOOGLE_FINANCE_USER_ID || env.TELEGRAM_FINANCE_USER_ID || '',
    10
  );
  if (Number.isSafeInteger(configuredId) && configuredId > 0) {
    const configuredUser = await prismaClient.usuario.findUnique({
      where: { id: configuredId },
    });
    if (configuredUser) return configuredUser;
  }

  const configuredLogin = String(
    env.GOOGLE_FINANCE_USER_EMAIL ||
      env.TELEGRAM_FINANCE_USER_EMAIL ||
      env.DEFAULT_LOGIN ||
      'marcelo'
  )
    .trim()
    .toLowerCase();
  if (configuredLogin) {
    const configuredByLogin = await prismaClient.usuario.findFirst({
      where: {
        OR: [{ email: configuredLogin }, { nome: configuredLogin }],
      },
    });
    if (configuredByLogin) return configuredByLogin;
  }

  const existingByEmail = await prismaClient.usuario.findFirst({
    where: { email },
    include: { _count: { select: { receitas: true, despesas: true } } },
  });
  if (
    existingByEmail &&
    (existingByEmail._count?.receitas > 0 || existingByEmail._count?.despesas > 0)
  ) {
    return existingByEmail;
  }

  const usersWithCounts = await prismaClient.usuario.findMany({
    include: { _count: { select: { receitas: true, despesas: true } } },
    orderBy: { id: 'asc' },
  });

  const userWithData = usersWithCounts
    .map((u) => ({
      user: u,
      total: (u._count?.receitas || 0) + (u._count?.despesas || 0),
    }))
    .sort((a, b) => b.total - a.total)[0];

  if (userWithData && userWithData.total > 0) {
    return userWithData.user;
  }

  if (existingByEmail) {
    return existingByEmail;
  }

  if (usersWithCounts.length === 1) {
    return usersWithCounts[0];
  }

  const randomPasswordHash = await bcrypt.hash(randomBytes(24).toString('hex'), 10);
  return prismaClient.usuario.create({
    data: {
      nome: displayName,
      email,
      senha: randomPasswordHash,
    },
  });
}

function redirectWithError(res, code) {
  res.setHeader('Set-Cookie', clearOAuthStateCookie());
  res.statusCode = 302;
  res.setHeader('Location', `/index.html?auth_error=${encodeURIComponent(code)}`);
  return res.end();
}

export default async function handler(req, res) {
  setCorsHeaders(req, res);
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const queryAction = String(req.query?.action || '').trim();
  const bodyAction = String(req.body?.action || '').trim();
  const action = bodyAction || queryAction;

  // GET actions for Google OAuth
  if (req.method === 'GET') {
    if (action === 'google-config') {
      const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
      const hasSecret = Boolean(String(process.env.GOOGLE_CLIENT_SECRET || '').trim());
      return res.status(200).json({
        success: true,
        enabled: Boolean(clientId),
        clientId: clientId || null,
        mode: clientId ? (hasSecret ? 'redirect' : 'gis') : 'disabled',
      });
    }

    if (action === 'google') {
      const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
      if (!clientId) {
        return redirectWithError(res, 'google_not_configured');
      }

      const { stateToken, stateCookie } = createOAuthState();
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: getGoogleRedirectUri(req),
        response_type: 'code',
        scope: 'openid email profile',
        access_type: 'online',
        prompt: 'select_account',
        state: stateToken,
      });

      res.setHeader('Set-Cookie', stateCookie);
      res.statusCode = 302;
      res.setHeader('Location', `${GOOGLE_AUTH_URL}?${params.toString()}`);
      return res.end();
    }

    if (action === 'google-callback') {
      if (req.query?.error) {
        return redirectWithError(res, 'google_cancelled');
      }

      const code = String(req.query?.code || '').trim();
      const state = String(req.query?.state || '').trim();
      const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();
      const clientSecret = String(process.env.GOOGLE_CLIENT_SECRET || '').trim();

      if (!code || !verifyOAuthState(req, state)) {
        return redirectWithError(res, 'invalid_state');
      }

      if (!clientId || !clientSecret) {
        return redirectWithError(res, 'google_not_configured');
      }

      try {
        const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: getGoogleRedirectUri(req),
            grant_type: 'authorization_code',
          }).toString(),
        });

        const tokenData = await tokenResponse.json().catch(() => ({}));
        if (!tokenResponse.ok || !tokenData.access_token) {
          return redirectWithError(res, 'google_token_exchange_failed');
        }

        const userInfoResponse = await fetch(GOOGLE_USERINFO_URL, {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });
        const profile = await userInfoResponse.json().catch(() => ({}));

        if (!userInfoResponse.ok || !profile.email || profile.email_verified === false) {
          return redirectWithError(res, 'google_unverified_email');
        }

        if (!isGoogleEmailAllowed(profile.email)) {
          return redirectWithError(res, 'unauthorized_email');
        }

        const user = await resolveOrCreateGoogleUser(prisma, profile);
        const jwtToken = generateToken(user.id, user.email);

        res.setHeader('Set-Cookie', [createTokenCookie(jwtToken), clearOAuthStateCookie()]);
        res.statusCode = 302;
        res.setHeader('Location', '/app/');
        return res.end();
      } catch (error) {
        console.error('[google-oauth] Erro no callback:', error);
        return redirectWithError(res, 'google_internal_error');
      }
    }

    return res.status(405).json({ success: false, message: 'Método não permitido' });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Método não permitido' });
  }

  const { email, login, senha, credential } = req.body ?? {};

  // LOGIN COM GOOGLE ID TOKEN (Google Identity Services)
  if (action === 'google') {
    if (!enforceRateLimit(req, res, { scope: 'auth-google', limit: 12, windowMs: 15 * 60 * 1000 })) {
      return;
    }

    const idToken = typeof credential === 'string' ? credential.trim().slice(0, 4096) : '';
    const clientId = String(process.env.GOOGLE_CLIENT_ID || '').trim();

    if (!idToken) {
      return res.status(400).json({ success: false, message: 'Credencial do Google ausente' });
    }

    try {
      const verifyResponse = await fetch(
        `${GOOGLE_TOKENINFO_URL}?id_token=${encodeURIComponent(idToken)}`
      );
      const payload = await verifyResponse.json().catch(() => ({}));

      if (!verifyResponse.ok || !payload.email) {
        return res.status(401).json({ success: false, message: 'Token do Google inválido ou expirado' });
      }

      if (clientId && payload.aud !== clientId) {
        return res.status(401).json({ success: false, message: 'Client ID do Google não corresponde' });
      }

      if (String(payload.email_verified) !== 'true') {
        return res.status(401).json({ success: false, message: 'E-mail do Google não verificado' });
      }

      if (!isGoogleEmailAllowed(payload.email)) {
        return res.status(403).json({
          success: false,
          message: 'Esta conta Google não está autorizada a acessar o aplicativo',
        });
      }

      const user = await resolveOrCreateGoogleUser(prisma, {
        email: payload.email,
        name: payload.name || payload.given_name,
      });

      const token = generateToken(user.id, user.email);
      res.setHeader('Set-Cookie', createTokenCookie(token));

      return res.status(200).json({
        success: true,
        message: 'Login com Google realizado com sucesso',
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

  // LOGIN TRADICIONAL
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
