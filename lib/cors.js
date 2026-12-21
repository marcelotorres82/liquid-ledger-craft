const ALLOWED_ORIGINS = [
  process.env.FRONTEND_URL,
  process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : null,
].filter(Boolean);

function getRequestOrigin(req) {
  const forwardedHost = req.headers['x-forwarded-host'];
  const host = String(forwardedHost || req.headers.host || '').split(',')[0].trim();
  if (!host) return null;

  const forwardedProto = req.headers['x-forwarded-proto'];
  const protocol = String(forwardedProto || (host.startsWith('localhost') ? 'http' : 'https'))
    .split(',')[0]
    .trim();

  return `${protocol}://${host}`;
}

export function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  const requestOrigin = getRequestOrigin(req);
  
  // Origens localhost só são aceitas fora de produção: em produção, qualquer
  // página servida em localhost na máquina do usuário poderia ler os dados.
  const isProduction = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
  const isLocal = !isProduction && Boolean(origin) && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  
  if (origin && (isLocal || origin === requestOrigin || ALLOWED_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Vary', 'Origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
}
