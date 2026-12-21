const buckets = globalThis.__liquidLedgerRateBuckets || new Map();
globalThis.__liquidLedgerRateBuckets = buckets;

const MAX_BUCKETS = 10_000;

function clientKey(req, scope, key) {
  if (key) return `${scope}:${key}`;
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || req.socket?.remoteAddress || 'unknown';
  return `${scope}:${ip}`;
}

function pruneExpired(now) {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [bucketKey, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(bucketKey);
  }
}

/**
 * Limita requisições por janela de tempo. Por padrão a chave é o IP do cliente;
 * passe `key` para limitar por outro identificador (ex.: login).
 * Observação: em ambiente serverless o contador é por instância.
 */
export function enforceRateLimit(req, res, { scope, limit, windowMs, key: customKey }) {
  const now = Date.now();
  pruneExpired(now);
  const key = clientKey(req, scope, customKey);
  const current = buckets.get(key);
  const bucket = !current || current.resetAt <= now
    ? { count: 0, resetAt: now + windowMs }
    : current;
  bucket.count += 1;
  buckets.set(key, bucket);

  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - bucket.count)));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

  if (bucket.count > limit) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
    res.status(429).json({ success: false, message: 'Muitas tentativas. Aguarde um pouco e tente novamente.' });
    return false;
  }
  return true;
}
