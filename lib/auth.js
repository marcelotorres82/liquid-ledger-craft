import jwt from 'jsonwebtoken';
import cookie from 'cookie';

const TOKEN_NAME = 'token';
const JWT_ALGORITHM = 'HS256';
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7;
const MIN_SECRET_LENGTH = 32;

function isSecureContext() {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    // Falha fechada: sem segredo forte não emitimos nem aceitamos tokens.
    throw new Error(`JWT_SECRET ausente ou com menos de ${MIN_SECRET_LENGTH} caracteres.`);
  }
  return secret;
}

export function generateToken(userId, email) {
  return jwt.sign({ id: userId, email }, getJwtSecret(), {
    algorithm: JWT_ALGORITHM,
    expiresIn: TOKEN_TTL_SECONDS,
  });
}

function serializeTokenCookie(value, maxAge) {
  return cookie.serialize(TOKEN_NAME, value, {
    httpOnly: true,
    secure: isSecureContext(),
    sameSite: 'strict',
    maxAge,
    path: '/',
  });
}

export function createTokenCookie(token) {
  return serializeTokenCookie(token, TOKEN_TTL_SECONDS);
}

export function clearTokenCookie() {
  return serializeTokenCookie('', 0);
}

export async function verifyToken(req) {
  const cookies = cookie.parse(req.headers.cookie || '');
  const bearer = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  const token = cookies[TOKEN_NAME] || bearer;

  if (!token) return null;

  try {
    const decoded = jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
    const userId = Number(decoded?.id);
    return Number.isSafeInteger(userId) && userId > 0 ? userId : null;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('JWT_SECRET')) {
      console.error('[auth]', error.message);
    }
    return null;
  }
}
