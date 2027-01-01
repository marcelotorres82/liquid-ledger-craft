// Recebe compras feitas com Apple Pay (Wallet do iPhone).
//
// Quem chama é uma automação do app Atalhos com o gatilho "Transação": a cada
// pagamento por aproximação com um cartão escolhido, o atalho faz um POST em
// /api/wallet com o valor, o estabelecimento e o nome do cartão. A rota cria a
// despesa no mesmo formato dos outros lançamentos e avisa no Telegram.
//
// Segurança: o atalho manda a chave de WALLET_WEBHOOK_SECRET no cabeçalho
// "x-wallet-key" (ou "Authorization: Bearer <chave>").

import { createHash } from 'node:crypto';

import { parseAllowedUserIds, parseCurrencyNumber } from '../lib/telegramFinance.js';
import { FINANCE_CATEGORIES } from '../lib/ai/transactionParser.js';
import { saveNormalizedTransaction } from '../lib/finance/transactions.js';
import { CARD_CATEGORY, formatBRL, normalizeKey, zonedParts } from '../lib/finance/planning.js';
import { resolveFinanceUserId, secretsMatch } from '../api/telegram.js';

export const WALLET_ORIGIN = 'apple-wallet';
export const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;
const DEFAULT_IGNORED_CARDS = 'ticket';
const TELEGRAM_API_URL = 'https://api.telegram.org';

let defaultPrismaPromise;
function loadDefaultPrisma() {
  defaultPrismaPromise ??= import('../lib/prisma.js').then((module) => module.default);
  return defaultPrismaPromise;
}

function readHeader(req, name) {
  const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function readKey(req) {
  const direct = readHeader(req, 'x-wallet-key');
  if (direct) return String(direct).trim();
  const auth = readHeader(req, 'authorization');
  return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
}

function parseBody(body) {
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) return body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) return JSON.parse(body.toString() || '{}');
  return {};
}

function cleanText(value, max = 120) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// O Atalhos pode mandar o valor como número (40.25) ou texto ("R$ 40,25").
export function parseWalletAmount(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) / 100 : null;
  }
  return parseCurrencyNumber(String(raw ?? '').replace(/[^\d.,]/g, ''));
}

// Aceita data ISO (recomendado no atalho) ou "AAAA-MM-DD". Sem data válida,
// usa o momento em que a compra chegou.
export function parseWalletDate(raw, now = new Date()) {
  const text = cleanText(raw, 40);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new Date(`${text}T12:00:00-03:00`);
  const parsed = text ? new Date(text) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return now;
  // Datas muito no futuro costumam ser erro de formato: fica com "agora".
  if (parsed.getTime() - now.getTime() > 24 * 60 * 60 * 1000) return now;
  return parsed;
}

function isoDateInSaoPaulo(date) {
  const { year, month, day } = zonedParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function isIgnoredCard(card, env = process.env) {
  const list = String(env.WALLET_IGNORED_CARDS ?? DEFAULT_IGNORED_CARDS)
    .split(',')
    .map((item) => normalizeKey(item))
    .filter(Boolean);
  const name = normalizeKey(card);
  return list.some((item) => name.includes(item));
}

// Chave da compra para evitar lançamento repetido quando o atalho dispara duas
// vezes: mesmo cartão, estabelecimento e valor dentro de uma janela de 2 min.
export function walletPurchaseKey({ card, merchant, amount }, bucket) {
  return createHash('sha256')
    .update(`${WALLET_ORIGIN}|${normalizeKey(card)}|${normalizeKey(merchant)}|${amount.toFixed(2)}|${bucket}`)
    .digest('hex');
}

export function normalizeWalletPurchase(body, { now = new Date() } = {}) {
  const amount = parseWalletAmount(body.valor ?? body.amount);
  if (amount == null) return { error: 'Valor da compra inválido.' };
  const merchant = cleanText(body.estabelecimento ?? body.merchant) || 'Compra no cartão';
  const card = cleanText(body.cartao ?? body.card, 60);
  const date = parseWalletDate(body.data ?? body.date, now);
  const requested = normalizeKey(body.categoria ?? body.category).replace(/\s+/g, '_');
  const categoryKey = FINANCE_CATEGORIES.includes(requested) ? requested : CARD_CATEGORY;

  return {
    purchase: { amount, merchant, card, date },
    transaction: {
      kind: 'expense',
      amount,
      description: merchant,
      merchant,
      account: card,
      categoryKey,
      recordType: 'avulsa',
      date: isoDateInSaoPaulo(date),
      notes: card ? `Apple Pay · ${card}` : 'Apple Pay',
    },
  };
}

function isUniqueViolation(error) {
  return error?.code === 'P2002';
}

async function saveWalletPurchase(prismaClient, userId, normalized, now) {
  const { purchase, transaction } = normalized;
  const bucket = Math.floor(now.getTime() / DUPLICATE_WINDOW_MS);
  const key = walletPurchaseKey(purchase, bucket);
  const previousKey = walletPurchaseKey(purchase, bucket - 1);

  const previous = await prismaClient.importacaoFinanceira.findUnique({
    where: { usuarioId_hash: { usuarioId: userId, hash: previousKey } },
    select: { id: true },
  });
  if (previous) return { duplicate: true };

  try {
    return await prismaClient.$transaction(async (tx) => {
      // A linha de importação funciona como trava: o hash é único por usuário,
      // então um segundo disparo simultâneo falha aqui e nada é duplicado.
      await tx.importacaoFinanceira.create({
        data: {
          usuarioId: userId,
          nomeArquivo: cleanText(`Apple Pay · ${purchase.card || 'cartão'} · ${purchase.merchant}`, 180),
          formato: WALLET_ORIGIN,
          hash: key,
          totalItens: 1,
          itensImportados: 1,
          status: 'completed',
        },
      });
      const saved = await saveNormalizedTransaction(tx, userId, transaction, WALLET_ORIGIN);
      return { duplicate: false, id: saved.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { duplicate: true };
    throw error;
  }
}

function notifyChatIds(env) {
  const explicit = parseAllowedUserIds(env.TELEGRAM_REMINDER_CHAT_IDS);
  return [...(explicit.size > 0 ? explicit : parseAllowedUserIds(env.TELEGRAM_ALLOWED_USER_IDS))];
}

export function buildWalletNotification(normalized) {
  const { purchase } = normalized;
  return [
    '💳 Compra registrada pelo Apple Pay',
    `${purchase.merchant} · ${formatBRL(purchase.amount)}`,
    purchase.card ? `Cartão: ${purchase.card}` : null,
  ].filter(Boolean).join('\n');
}

async function notifyTelegram(env, normalized, fetchImpl) {
  if (!env.TELEGRAM_BOT_TOKEN || String(env.WALLET_TELEGRAM_NOTIFY || '').toLowerCase() === 'false') return 0;
  const text = buildWalletNotification(normalized);
  let sent = 0;
  for (const chatId of notifyChatIds(env)) {
    try {
      const response = await fetchImpl(`${TELEGRAM_API_URL}/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
      });
      if (response.ok) sent += 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Falha ao avisar no Telegram');
    }
  }
  return sent;
}

export async function handleWalletRequest(
  req,
  res,
  {
    prismaClient = null,
    fetchImpl = (...args) => globalThis.fetch(...args),
    env = process.env,
    now = new Date(),
  } = {}
) {
  if (req.method === 'GET') {
    return res.status(200).json({
      success: true,
      endpoint: '/api/wallet',
      configured: Boolean(env.WALLET_WEBHOOK_SECRET),
    });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ success: false, message: 'Método não permitido' });
  }
  if (!env.WALLET_WEBHOOK_SECRET) {
    return res.status(503).json({ success: false, message: 'Integração do Apple Pay não configurada' });
  }
  if (!secretsMatch(readKey(req), env.WALLET_WEBHOOK_SECRET)) {
    return res.status(401).json({ success: false, message: 'Chave inválida' });
  }

  let body;
  try {
    body = parseBody(req.body);
  } catch {
    return res.status(400).json({ success: false, message: 'JSON inválido' });
  }

  const card = cleanText(body.cartao ?? body.card, 60);
  if (card && isIgnoredCard(card, env)) {
    return res.status(200).json({ success: true, ignored: true, message: 'Cartão fora da contabilidade' });
  }

  const normalized = normalizeWalletPurchase(body, { now });
  if (normalized.error) {
    return res.status(400).json({ success: false, message: normalized.error });
  }

  let result;
  try {
    const activePrisma = prismaClient || await loadDefaultPrisma();
    const userId = await resolveFinanceUserId(activePrisma, env);
    result = await saveWalletPurchase(activePrisma, userId, normalized, now);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Falha ao salvar compra do Apple Pay');
    return res.status(500).json({ success: false, message: 'Não foi possível salvar a compra' });
  }

  if (result.duplicate) {
    return res.status(200).json({ success: true, duplicate: true, message: 'Compra já registrada' });
  }

  const notified = await notifyTelegram(env, normalized, fetchImpl);
  return res.status(201).json({
    success: true,
    id: result.id,
    notified,
    message: `Compra de ${formatBRL(normalized.purchase.amount)} registrada`,
  });
}

export default function handler(req, res) {
  return handleWalletRequest(req, res);
}
