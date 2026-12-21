import jwt from 'jsonwebtoken';
import cookie from 'cookie';
import { randomBytes } from 'node:crypto';

const TOKEN_NAME = 'token';
const OAUTH_STATE_COOKIE = 'oauth_state';
const JWT_ALGORITHM = 'HS256';
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7;
const MIN_SECRET_LENGTH = 32;
let weakSecretWarned = false;

function isSecureContext() {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET
    || (process.env.NODE_ENV === 'production' || process.env.VERCEL ? '' : 'dev-local-jwt-secret-not-for-production');
  if (!secret) {
    // Falha fechada: sem segredo não emitimos nem aceitamos tokens.
    throw new Error('JWT_SECRET ausente.');
  }
  if (secret.length < MIN_SECRET_LENGTH && !weakSecretWarned) {
    weakSecretWarned = true;
    console.warn(`[auth] JWT_SECRET tem menos de ${MIN_SECRET_LENGTH} caracteres; gere um novo com: openssl rand -hex 32`);
  }
  return secret;
}

export function generateToken(userId, email) {
  return jwt.sign({ id: userId, email }, getJwtSecret(), {
    algorithm: JWT_ALGORITHM,
    expiresIn: TOKEN_TTL_SECONDS,
  });
}

// sameSite 'lax' é necessário: na volta do login com Google a navegação vem de
// outro site, e com 'strict' o navegador não enviaria o cookie de sessão.
function serializeCookie(name, value, maxAge) {
  return cookie.serialize(name, value, {
    httpOnly: true,
    secure: isSecureContext(),
    sameSite: 'lax',
    maxAge,
    path: '/',
  });
}

export function createTokenCookie(token) {
  return serializeCookie(TOKEN_NAME, token, TOKEN_TTL_SECONDS);
}

export function clearTokenCookie() {
  return serializeCookie(TOKEN_NAME, '', 0);
}

export function createOAuthState() {
  const nonce = randomBytes(16).toString('hex');
  const stateToken = jwt.sign(
    { purpose: 'google-oauth-state', nonce },
    getJwtSecret(),
    { algorithm: JWT_ALGORITHM, expiresIn: '10m' }
  );
  const stateCookie = serializeCookie(OAUTH_STATE_COOKIE, nonce, 60 * 10);
  return { stateToken, stateCookie };
}

export function clearOAuthStateCookie() {
  return serializeCookie(OAUTH_STATE_COOKIE, '', 0);
}

export function verifyOAuthState(req, stateToken) {
  if (!stateToken) return false;
  try {
    const decoded = jwt.verify(String(stateToken), getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
    if (!decoded || decoded.purpose !== 'google-oauth-state' || !decoded.nonce) {
      return false;
    }
    const cookies = cookie.parse(req.headers.cookie || '');
    const cookieNonce = cookies[OAUTH_STATE_COOKIE];
    if (cookieNonce && cookieNonce !== decoded.nonce) {
      return false;
    }
    return true;
  } catch (_error) {
    return false;
  }
}

export async function verifyToken(req) {
  const cookies = cookie.parse(req.headers.cookie || '');
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  const token = cookies[TOKEN_NAME] || bearer;

  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
    const userId = Number(decoded?.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) return null;

    const financeUserId = Number.parseInt(
      process.env.GOOGLE_FINANCE_USER_ID || process.env.TELEGRAM_FINANCE_USER_ID || '',
      10
    );
    if (
      Number.isSafeInteger(financeUserId) &&
      financeUserId > 0 &&
      userId !== financeUserId &&
      decoded.email &&
      String(decoded.email).includes('@') &&
      String(decoded.email).toLowerCase() !== 'admin@finances.com'
    ) {
      return financeUserId;
    }
    return userId;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('JWT_SECRET')) {
      console.error('[auth]', error.message);
    }
    return null;
  }
}
