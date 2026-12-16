import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildDailyReminderText,
  monthsUntil,
  resolveAccountName,
  getPlanningSummary,
} from '../lib/finance/planning.js';
import { parseTransactionMessage } from '../lib/telegramFinance.js';
import { handleTelegramRequest } from '../api/telegram.js';

const NOW = new Date('2026-12-17T00:05:00.000Z'); // 16/12/2026 21:05 em São Paulo

function createPlanningPrisma() {
  const contas = [];
  const metas = [];
  let nextId = 1;
  return {
    contas,
    metas,
    usuario: { async findMany() { return [{ id: 7 }]; }, async findUnique() { return null; } },
    contaFinanceira: {
      async count() { return contas.length; },
      async create({ data }) { contas.push({ id: nextId++, ativa: true, ...data }); },
      async findMany() { return contas; },
      async findFirst({ where }) { return contas.find((c) => c.nome === where.nome || c.id === where.id) || null; },
      async update({ where, data }) { Object.assign(contas.find((c) => c.id === where.id), data); },
    },
    metaFinanceira: {
      async count() { return metas.length; },
      async create({ data }) { metas.push({ id: nextId++, ativa: true, ...data }); },
      async findMany() { return metas; },
    },
    despesa: {
      async findMany({ where }) {
        if (where.descricao) return [{ valorParcela: 120 }, { valorParcela: 80 }];
        return [{ valorParcela: 35 }];
      },
    },
    receita: { async findMany() { return []; } },
    orcamento: { async findFirst() { return { limiteCentavos: 65000 }; } },
  };
}

test('compra no cartão vai para a categoria Cartão de crédito', () => {
  const parsed = parseTransactionMessage('gastei 40 no mercado no cartão', NOW);
  assert.equal(parsed.categoryKey, 'cartao_credito');
  assert.equal(parsed.categoryLabel, 'Cartão de crédito');
});

test('conta meses restantes incluindo o mês atual', () => {
  assert.equal(monthsUntil(new Date('2027-12-31T00:00:00Z'), NOW), 13);
});

test('atalhos de conta do comando /saldo', () => {
  assert.equal(resolveAccountName('caixinha'), 'Caixinha Nubank');
  assert.equal(resolveAccountName('Ações'), 'Ações Nubank');
  assert.equal(resolveAccountName('poupança'), 'Poupança Bradesco');
  assert.equal(resolveAccountName('xpto'), null);
});

test('resumo cria saldos iniciais e calcula as metas', async () => {
  const prisma = createPlanningPrisma();
  const summary = await getPlanningSummary(prisma, 7, NOW);
  assert.equal(summary.total_guardado, 1425);
  const familia = summary.metas.find((m) => m.alvo === 15000);
  const caixinha = summary.metas.find((m) => m.alvo === 5000);
  assert.equal(familia.atual, 1425);
  assert.equal(familia.faltante, 13575);
  assert.equal(familia.aporte_mensal, 1044.24);
  assert.equal(caixinha.atual, 405);
  assert.equal(summary.cartao.usado, 200);
  assert.equal(summary.cartao.disponivel, 450);

  // Segunda chamada não duplica os dados iniciais.
  await getPlanningSummary(prisma, 7, NOW);
  assert.equal(prisma.contas.length, 4);
  assert.equal(prisma.metas.length, 2);
});

test('lembrete sem lançamentos pede atualização', async () => {
  const summary = await getPlanningSummary(createPlanningPrisma(), 7, NOW);
  const text = buildDailyReminderText({ today: { quantidade: 0, gastos: 0, entradas: 0 }, summary, now: NOW });
  assert.match(text, /Fechamento do dia — 16\/12/);
  assert.match(text, /Nenhum lançamento registrado hoje/);
  assert.match(text, /Cartão no mês/);
  assert.match(text, /Reserva Marcelo & Gisele/);
});

function createResponse() {
  return {
    statusCode: 200,
    headers: {},
    setHeader(n, v) { this.headers[n] = v; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const env = {
  TELEGRAM_BOT_TOKEN: 'test-token',
  TELEGRAM_WEBHOOK_SECRET: 'test-secret',
  TELEGRAM_ALLOWED_USER_IDS: '111,222',
  CRON_SECRET: 'cron-secret-1234567890',
};

test('agendamento com CRON_SECRET envia o lembrete para os usuários autorizados', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { ok: true, status: 200, async json() { return { ok: true, result: {} }; } };
  };
  const res = createResponse();
  await handleTelegramRequest(
    { method: 'POST', headers: { authorization: `Bearer ${env.CRON_SECRET}` }, body: {} },
    res,
    { prismaClient: createPlanningPrisma(), fetchImpl, env }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.sent, 2);
  assert.deepEqual(calls.map((c) => c.body.chat_id), [111, 222]);
  assert.ok(calls[0].url.endsWith('/sendMessage'));
});

test('agendamento com segredo errado é recusado', async () => {
  const res = createResponse();
  await handleTelegramRequest(
    { method: 'POST', headers: { authorization: 'Bearer errado' }, body: {} },
    res,
    { prismaClient: createPlanningPrisma(), fetchImpl: async () => { throw new Error('não deveria chamar'); }, env }
  );
  assert.equal(res.statusCode, 401);
});

test('comando /metas responde com o resumo', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: true, status: 200, async json() { return { ok: true, result: {} }; } };
  };
  const res = createResponse();
  await handleTelegramRequest(
    {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'test-secret' },
      body: {
        update_id: 1,
        message: { message_id: 1, chat: { id: 111, type: 'private' }, from: { id: 111 }, text: '/metas' },
      },
    },
    res,
    { prismaClient: createPlanningPrisma(), fetchImpl, env }
  );
  assert.equal(res.statusCode, 200);
  assert.match(calls[0].text, /Total guardado/);
});
