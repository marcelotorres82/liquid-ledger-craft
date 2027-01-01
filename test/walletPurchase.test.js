import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DUPLICATE_WINDOW_MS,
  handleWalletRequest,
  isIgnoredCard,
  normalizeWalletPurchase,
  parseWalletAmount,
  parseWalletDate,
} from '../routes/wallet.js';

const NOW = new Date('2027-01-01T14:35:00.000Z'); // 11h35 em São Paulo
const SECRET = 'chave-de-teste-wallet';
const BASE_ENV = {
  WALLET_WEBHOOK_SECRET: SECRET,
  TELEGRAM_BOT_TOKEN: 'bot-token',
  TELEGRAM_ALLOWED_USER_IDS: '111',
};

function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function uniqueError() {
  const error = new Error('Unique constraint failed');
  error.code = 'P2002';
  return error;
}

function createPrismaMock() {
  const state = { despesas: [], importacoes: [] };
  const client = {
    state,
    usuario: {
      async findUnique() { return null; },
      async findMany() { return [{ id: 7 }]; },
    },
    importacaoFinanceira: {
      async findUnique({ where }) {
        const { usuarioId, hash } = where.usuarioId_hash;
        return state.importacoes.find((row) => row.usuarioId === usuarioId && row.hash === hash) || null;
      },
      async create({ data }) {
        if (state.importacoes.some((row) => row.usuarioId === data.usuarioId && row.hash === data.hash)) {
          throw uniqueError();
        }
        state.importacoes.push(data);
        return { id: state.importacoes.length };
      },
    },
    despesa: {
      async create({ data }) {
        state.despesas.push(data);
        return { id: 100 + state.despesas.length };
      },
    },
    receita: {
      async create() { throw new Error('não deveria criar receita'); },
    },
    async $transaction(fn) {
      const before = { despesas: state.despesas.length, importacoes: state.importacoes.length };
      try {
        return await fn(client);
      } catch (error) {
        state.despesas.length = before.despesas;
        state.importacoes.length = before.importacoes;
        throw error;
      }
    },
  };
  return client;
}

function createFetchMock() {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  };
}

let ipCounter = 0;
function nextIp() {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

function walletRequest(body, key = SECRET, ip = nextIp()) {
  return {
    method: 'POST',
    headers: { 'x-forwarded-for': ip, ...(key ? { 'x-wallet-key': key } : {}) },
    body,
  };
}

const PURCHASE = {
  valor: 'R$ 40,25',
  estabelecimento: 'Super Samy. Palmares do Sul, RS',
  cartao: 'Nubank',
  data: '2027-01-01T11:34:00-03:00',
};

test('parseWalletAmount aceita número e texto em reais', () => {
  assert.equal(parseWalletAmount(40.25), 40.25);
  assert.equal(parseWalletAmount('R$ 40,25'), 40.25);
  assert.equal(parseWalletAmount('R$ 1.234,56'), 1234.56);
  assert.equal(parseWalletAmount('354.30'), 354.3);
  assert.equal(parseWalletAmount('abc'), null);
  assert.equal(parseWalletAmount(0), null);
  assert.equal(parseWalletAmount(-5), null);
  assert.equal(parseWalletAmount('-R$ 10,00'), null);
  assert.equal(parseWalletAmount('R$ -10,00'), null);
  assert.equal(parseWalletAmount('-10'), null);
  assert.equal(parseWalletAmount(0.001), null);
  assert.equal(parseWalletAmount('0,001'), null);
});

test('parseWalletDate usa a data enviada e cai para agora quando inválida', () => {
  assert.equal(parseWalletDate('2027-01-01T11:34:00-03:00', NOW).toISOString(), '2027-01-01T14:34:00.000Z');
  assert.equal(parseWalletDate('texto solto', NOW), NOW);
  assert.equal(parseWalletDate('', NOW), NOW);
  assert.equal(parseWalletDate('2030-05-01T10:00:00Z', NOW), NOW);
  assert.equal(parseWalletDate('2027-01-01', NOW).toISOString(), '2027-01-01T15:00:00.000Z');
  assert.equal(parseWalletDate('2026-02-30', NOW), NOW);
  assert.equal(parseWalletDate('2026-13-01', NOW), NOW);
});

test('normalizeWalletPurchase monta despesa do cartão com dia de São Paulo', () => {
  const late = normalizeWalletPurchase(
    { valor: 12, estabelecimento: 'Padaria', cartao: 'Itaú', data: '2027-01-01T23:30:00-03:00' },
    { now: new Date('2027-01-02T03:00:00.000Z') }
  );
  assert.equal(late.transaction.date, '2027-01-01');
  assert.equal(late.transaction.categoryKey, 'cartao_credito');
  assert.equal(late.transaction.account, 'Itaú');
  assert.equal(late.transaction.merchant, 'Padaria');
  assert.equal(late.transaction.kind, 'expense');
  assert.equal(late.transaction.recordType, 'avulsa');

  const custom = normalizeWalletPurchase({ valor: 30, estabelecimento: 'Farmácia', categoria: 'saude' }, { now: NOW });
  assert.equal(custom.transaction.categoryKey, 'saude');

  const incomeCategory = normalizeWalletPurchase({ valor: 30, categoria: 'salario' }, { now: NOW });
  assert.equal(incomeCategory.transaction.categoryKey, 'cartao_credito');

  const unknownCategory = normalizeWalletPurchase({ valor: 30, categoria: 'qualquer' }, { now: NOW });
  assert.equal(unknownCategory.transaction.categoryKey, 'cartao_credito');
  assert.equal(unknownCategory.transaction.description, 'Compra no cartão');

  assert.ok(normalizeWalletPurchase({ valor: 'zero' }, { now: NOW }).error);
});

test('isIgnoredCard ignora o Ticket por padrão e respeita a variável', () => {
  assert.equal(isIgnoredCard('Ticket Alimentação', {}), true);
  assert.equal(isIgnoredCard('Nubank', {}), false);
  assert.equal(isIgnoredCard('Bradesco Elo', { WALLET_IGNORED_CARDS: 'elo, ticket' }), true);
  assert.equal(isIgnoredCard('Ticket', { WALLET_IGNORED_CARDS: '' }), false);
});

test('recusa quando a chave não está configurada ou está errada', async () => {
  const prisma = createPrismaMock();

  const notConfigured = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE), notConfigured, { prismaClient: prisma, env: {}, now: NOW });
  assert.equal(notConfigured.statusCode, 503);

  const wrong = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE, 'errada'), wrong, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  assert.equal(wrong.statusCode, 401);

  const missing = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE, null), missing, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  assert.equal(missing.statusCode, 401);

  assert.equal(prisma.state.despesas.length, 0);
});

test('aceita a chave no cabeçalho Authorization: Bearer', async () => {
  const prisma = createPrismaMock();
  const { fetchImpl } = createFetchMock();
  const res = createResponse();
  await handleWalletRequest(
    { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'x-forwarded-for': nextIp() }, body: PURCHASE },
    res,
    { prismaClient: prisma, env: BASE_ENV, fetchImpl, now: NOW }
  );
  assert.equal(res.statusCode, 201);
});

test('registra a compra como despesa e avisa no Telegram', async () => {
  const prisma = createPrismaMock();
  const { calls, fetchImpl } = createFetchMock();
  const res = createResponse();

  await handleWalletRequest(walletRequest(JSON.stringify(PURCHASE)), res, {
    prismaClient: prisma, env: BASE_ENV, fetchImpl, now: NOW,
  });

  assert.equal(res.statusCode, 201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.notified, 1);
  assert.equal(prisma.state.despesas.length, 1);
  const [despesa] = prisma.state.despesas;
  assert.equal(despesa.usuarioId, 7);
  assert.equal(despesa.valorParcela, 40.25);
  assert.equal(despesa.descricao, '[cat:cartao_credito] Super Samy. Palmares do Sul, RS');
  assert.equal(despesa.categoria, 'cartao_credito');
  assert.equal(despesa.conta, 'Nubank');
  assert.equal(despesa.origem, 'apple-wallet');
  assert.equal(despesa.tipo, 'avulsa');
  assert.equal(despesa.dataInicio.toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(prisma.state.importacoes.length, 2);
  assert.ok(prisma.state.importacoes.every((row) => row.formato === 'apple-wallet'));

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/botbot-token\/sendMessage$/);
  assert.equal(calls[0].body.chat_id, 111);
  assert.match(calls[0].body.text, /Super Samy/);
  assert.match(calls[0].body.text, /40,25/);
});

test('não duplica quando o atalho dispara duas vezes', async () => {
  const prisma = createPrismaMock();
  const { calls, fetchImpl } = createFetchMock();
  const options = { prismaClient: prisma, env: BASE_ENV, fetchImpl };

  const first = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE), first, { ...options, now: NOW });
  const second = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE), second, { ...options, now: new Date(NOW.getTime() + 5_000) });
  // Mesmo com a janela virando entre os dois disparos.
  const third = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE), third, {
    ...options, now: new Date(NOW.getTime() + DUPLICATE_WINDOW_MS),
  });

  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal(third.body.duplicate, true);
  assert.equal(prisma.state.despesas.length, 1);
  assert.equal(calls.length, 1);
});

test('disparos quase juntos nas duas pontas da virada da janela contam uma vez só', async () => {
  const prisma = createPrismaMock();
  const { fetchImpl } = createFetchMock();
  const options = { prismaClient: prisma, env: BASE_ENV, fetchImpl };
  const boundary = Math.ceil(NOW.getTime() / DUPLICATE_WINDOW_MS) * DUPLICATE_WINDOW_MS;

  // O pedido da janela seguinte chega primeiro; o da janela anterior, logo depois.
  const later = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE), later, { ...options, now: new Date(boundary + 1_000) });
  const earlier = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE), earlier, { ...options, now: new Date(boundary - 1_000) });

  assert.equal(later.statusCode, 201);
  assert.equal(earlier.body.duplicate, true);
  assert.equal(prisma.state.despesas.length, 1);
});

test('compras diferentes ou bem mais tarde entram normalmente', async () => {
  const prisma = createPrismaMock();
  const { fetchImpl } = createFetchMock();
  const options = { prismaClient: prisma, env: BASE_ENV, fetchImpl };

  await handleWalletRequest(walletRequest(PURCHASE), createResponse(), { ...options, now: NOW });
  await handleWalletRequest(walletRequest({ ...PURCHASE, valor: 'R$ 41,00' }), createResponse(), { ...options, now: NOW });
  await handleWalletRequest(walletRequest(PURCHASE), createResponse(), {
    ...options, now: new Date(NOW.getTime() + 3 * DUPLICATE_WINDOW_MS),
  });

  assert.equal(prisma.state.despesas.length, 3);
});

test('ignora cartões do Ticket sem gravar nada', async () => {
  const prisma = createPrismaMock();
  const { calls, fetchImpl } = createFetchMock();
  const res = createResponse();
  await handleWalletRequest(walletRequest({ ...PURCHASE, cartao: 'Ticket' }), res, {
    prismaClient: prisma, env: BASE_ENV, fetchImpl, now: NOW,
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ignored, true);
  assert.equal(prisma.state.despesas.length, 0);
  assert.equal(calls.length, 0);
});

test('valor inválido ou JSON quebrado voltam 400', async () => {
  const prisma = createPrismaMock();
  const badValue = createResponse();
  await handleWalletRequest(walletRequest({ ...PURCHASE, valor: '' }), badValue, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  assert.equal(badValue.statusCode, 400);

  const nullBody = createResponse();
  await handleWalletRequest(walletRequest('null'), nullBody, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  assert.equal(nullBody.statusCode, 400);

  const arrayBody = createResponse();
  await handleWalletRequest(walletRequest('[1,2]'), arrayBody, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  assert.equal(arrayBody.statusCode, 400);

  const negative = createResponse();
  await handleWalletRequest(walletRequest({ ...PURCHASE, valor: '-R$ 40,25' }), negative, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  assert.equal(negative.statusCode, 400);

  const badJson = createResponse();
  await handleWalletRequest(walletRequest('{quebrado'), badJson, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  assert.equal(badJson.statusCode, 400);
  assert.equal(prisma.state.despesas.length, 0);
});

test('sem aviso no Telegram quando desligado e falha no aviso não derruba o registro', async () => {
  const prisma = createPrismaMock();
  const off = createResponse();
  await handleWalletRequest(walletRequest(PURCHASE), off, {
    prismaClient: prisma,
    env: { ...BASE_ENV, WALLET_TELEGRAM_NOTIFY: 'false' },
    fetchImpl: async () => { throw new Error('não deveria chamar'); },
    now: NOW,
  });
  assert.equal(off.statusCode, 201);
  assert.equal(off.body.notified, 0);

  const failing = createResponse();
  await handleWalletRequest(walletRequest({ ...PURCHASE, valor: 99 }), failing, {
    prismaClient: prisma,
    env: BASE_ENV,
    fetchImpl: async () => { throw new Error('Telegram fora do ar'); },
    now: NOW,
  });
  assert.equal(failing.statusCode, 201);
  assert.equal(prisma.state.despesas.length, 2);
});

test('muitas tentativas do mesmo endereço voltam 429', async () => {
  const prisma = createPrismaMock();
  const ip = '10.9.9.9';
  let last;
  for (let attempt = 0; attempt < 21; attempt += 1) {
    last = createResponse();
    await handleWalletRequest(walletRequest(PURCHASE, `chute-${attempt}`, ip), last, { prismaClient: prisma, env: BASE_ENV, now: NOW });
  }
  assert.equal(last.statusCode, 429);
  assert.equal(prisma.state.despesas.length, 0);
});

test('GET mostra só se está configurado e outros métodos voltam 405', async () => {
  const get = createResponse();
  await handleWalletRequest({ method: 'GET', headers: {} }, get, { env: BASE_ENV });
  assert.deepEqual(get.body, { success: true, endpoint: '/api/wallet', configured: true });

  const put = createResponse();
  await handleWalletRequest({ method: 'PUT', headers: {} }, put, { env: BASE_ENV });
  assert.equal(put.statusCode, 405);
});
