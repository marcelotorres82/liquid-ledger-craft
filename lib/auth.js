import jwt from 'jsonwebtoken';
import cookie from 'cookie';
import { randomBytes } from 'node:crypto';

const TOKEN_NAME = 'token';
const OAUTH_STATE_COOKIE = 'oauth_state';

function getJwtSecret() {
  return process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'dev-local-jwt-secret');
}

export function generateToken(userId, email) {
  return jwt.sign(
    { id: userId, email },
    getJwtSecret(),
    { expiresIn: '7d' }
  );
}

export function createTokenCookie(token) {
  return cookie.serialize(TOKEN_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 7,
    path: '/'
  });
}

export function clearTokenCookie() {
  return cookie.serialize(TOKEN_NAME, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 0,
    path: '/'
  });
}

export function createOAuthState() {
  const nonce = randomBytes(16).toString('hex');
  const stateToken = jwt.sign(
    { purpose: 'google-oauth-state', nonce },
    getJwtSecret(),
    { expiresIn: '10m' }
  );
  const stateCookie = cookie.serialize(OAUTH_STATE_COOKIE, nonce, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 10,
    path: '/'
  });
  return { stateToken, stateCookie };
}

export function clearOAuthStateCookie() {
  return cookie.serialize(OAUTH_STATE_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 0,
    path: '/'
  });
}

export function verifyOAuthState(req, stateToken) {
  if (!stateToken) return false;
  try {
    const decoded = jwt.verify(String(stateToken), getJwtSecret());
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
    const decoded = jwt.verify(token, getJwtSecret());
    const financeUserId = Number.parseInt(
      process.env.GOOGLE_FINANCE_USER_ID || process.env.TELEGRAM_FINANCE_USER_ID || '',
      10
    );
    if (
      Number.isSafeInteger(financeUserId) &&
      financeUserId > 0 &&
      decoded.id !== financeUserId &&
      decoded.email &&
      String(decoded.email).includes('@') &&
      String(decoded.email).toLowerCase() !== 'admin@finances.com'
    ) {
      return financeUserId;
    }
    return decoded.id;
  } catch (_error) {
    return null;
  }
}
