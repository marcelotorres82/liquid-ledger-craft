// Planejamento: metas do casal, contas/investimentos, controle do cartão e
// lembrete diário enviado pelo Telegram.

export const TIME_ZONE = 'America/Sao_Paulo';
export const CARD_CATEGORY = 'cartao_credito';

export const GOAL_FAMILY = 'Reserva Marcelo & Gisele';
export const GOAL_CAIXINHA = 'Caixinha Nubank';

// Saldos informados em 16/12/2026. Só são criados se o usuário ainda não
// tiver nenhuma conta/meta cadastrada (idempotente).
export const DEFAULT_ACCOUNTS = [
  { nome: 'Caixinha Nubank', tipo: 'caixinha', instituicao: 'Nubank', saldo: 405 },
  { nome: 'Ações Nubank', tipo: 'acoes', instituicao: 'Nubank · BTLG11, UTB4, TAEE11F, KNCR11', saldo: 669 },
  { nome: 'CDB Itaú', tipo: 'cdb', instituicao: 'Itaú', saldo: 301 },
  { nome: 'Poupança Bradesco', tipo: 'poupanca', instituicao: 'Bradesco', saldo: 50 },
];

export const DEFAULT_GOALS = [
  { nome: GOAL_FAMILY, alvo: 15000, prazo: '2027-12-31', prioridade: 1 },
  { nome: GOAL_CAIXINHA, alvo: 5000, prazo: '2027-12-31', prioridade: 2 },
];

// Atalhos aceitos em "/saldo <conta> <valor>".
const ACCOUNT_ALIASES = {
  caixinha: 'Caixinha Nubank',
  nubank: 'Caixinha Nubank',
  acoes: 'Ações Nubank',
  acao: 'Ações Nubank',
  cdb: 'CDB Itaú',
  itau: 'CDB Itaú',
  poupanca: 'Poupança Bradesco',
  bradesco: 'Poupança Bradesco',
};

const toCents = (value) => Math.round(Number(value) * 100);
const fromCents = (cents) => Math.round(Number(cents || 0)) / 100;

export function normalizeKey(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

export function formatBRL(value) {
  return Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function zonedParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const v = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return { year: Number(v.year), month: Number(v.month), day: Number(v.day) };
}

// Início e fim do dia em São Paulo (UTC-3, sem horário de verão desde 2019).
export function dayRange(now = new Date()) {
  const { year, month, day } = zonedParts(now);
  const start = new Date(Date.UTC(year, month - 1, day, 3, 0, 0));
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end, year, month, day };
}

export function monthRange(year, month) {
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

// Meses restantes até o prazo, contando o mês atual.
export function monthsUntil(deadline, now = new Date()) {
  if (!deadline) return 12;
  const d = new Date(deadline);
  const { year, month } = zonedParts(now);
  const diff = (d.getUTCFullYear() - year) * 12 + (d.getUTCMonth() + 1 - month) + 1;
  return Math.max(1, diff);
}

export function resolveAccountName(input) {
  const key = normalizeKey(input);
  return ACCOUNT_ALIASES[key] || null;
}

export async function ensurePlanningDefaults(prisma, userId) {
  const [accounts, goals] = await Promise.all([
    prisma.contaFinanceira.count({ where: { usuarioId: userId } }),
    prisma.metaFinanceira.count({ where: { usuarioId: userId } }),
  ]);

  if (accounts === 0) {
    for (const account of DEFAULT_ACCOUNTS) {
      await prisma.contaFinanceira.create({
        data: {
          usuarioId: userId,
          nome: account.nome,
          tipo: account.tipo,
          instituicao: account.instituicao,
          saldoInicialCentavos: toCents(account.saldo),
        },
      });
    }
  }

  if (goals === 0) {
    for (const goal of DEFAULT_GOALS) {
      await prisma.metaFinanceira.create({
        data: {
          usuarioId: userId,
          nome: goal.nome,
          valorAlvoCentavos: toCents(goal.alvo),
          prazo: new Date(`${goal.prazo}T00:00:00.000Z`),
          prioridade: goal.prioridade,
        },
      });
    }
  }
}

function buildGoal(row, current, now) {
  const target = fromCents(row.valorAlvoCentavos);
  const remaining = Math.max(0, target - current);
  const months = monthsUntil(row.prazo, now);
  return {
    id: row.id,
    nome: row.nome,
    alvo: target,
    atual: Math.round(current * 100) / 100,
    faltante: Math.round(remaining * 100) / 100,
    progresso: target > 0 ? Math.min(100, Math.round((current / target) * 1000) / 10) : 0,
    prazo: row.prazo ? new Date(row.prazo).toISOString().slice(0, 10) : null,
    meses_restantes: months,
    aporte_mensal: Math.ceil((remaining / months) * 100) / 100,
  };
}

export async function getCardStatus(prisma, userId, now = new Date()) {
  const { year, month } = zonedParts(now);
  const { start, end } = monthRange(year, month);
  const [expenses, budget] = await Promise.all([
    prisma.despesa.findMany({
      where: {
        usuarioId: userId,
        dataInicio: { gte: start, lt: end },
        descricao: { startsWith: `[cat:${CARD_CATEGORY}]` },
      },
      select: { valorParcela: true },
    }),
    prisma.orcamento.findFirst({
      where: { usuarioId: userId, categoria: CARD_CATEGORY, ativo: true },
      orderBy: [{ ano: 'desc' }, { mes: 'desc' }],
      select: { limiteCentavos: true },
    }),
  ]);

  const used = expenses.reduce((sum, row) => sum + Number(row.valorParcela || 0), 0);
  const limit = budget ? fromCents(budget.limiteCentavos) : null;
  return {
    mes: month,
    ano: year,
    usado: Math.round(used * 100) / 100,
    limite: limit,
    disponivel: limit == null ? null : Math.round((limit - used) * 100) / 100,
    lancamentos: expenses.length,
  };
}

export async function getPlanningSummary(prisma, userId, now = new Date()) {
  await ensurePlanningDefaults(prisma, userId);

  const [accountRows, goalRows, card] = await Promise.all([
    prisma.contaFinanceira.findMany({
      where: { usuarioId: userId, ativa: true },
      orderBy: { id: 'asc' },
    }),
    prisma.metaFinanceira.findMany({
      where: { usuarioId: userId, ativa: true },
      orderBy: [{ prioridade: 'asc' }, { id: 'asc' }],
    }),
    getCardStatus(prisma, userId, now),
  ]);

  const contas = accountRows.map((row) => ({
    id: row.id,
    nome: row.nome,
    tipo: row.tipo,
    instituicao: row.instituicao || '',
    saldo: fromCents(row.saldoInicialCentavos),
    atualizado_em: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  }));
  const total = contas.reduce((sum, c) => sum + c.saldo, 0);

  const metas = goalRows.map((row) => {
    // A meta do casal soma todas as contas; as demais usam a conta de mesmo nome.
    const account = contas.find((c) => normalizeKey(c.nome) === normalizeKey(row.nome));
    const current = account ? account.saldo : total;
    return buildGoal(row, current, now);
  });

  return {
    total_guardado: Math.round(total * 100) / 100,
    contas,
    metas,
    cartao: card,
  };
}

export async function updateAccountBalance(prisma, userId, { id, nome, saldo }) {
  const value = Number(saldo);
  if (!Number.isFinite(value) || value < 0) throw new Error('Saldo inválido.');

  const where = id
    ? { id: Number(id), usuarioId: userId }
    : { usuarioId: userId, nome: String(nome || '') };
  const account = await prisma.contaFinanceira.findFirst({ where, select: { id: true, nome: true } });
  if (!account) throw new Error('Conta não encontrada.');

  await prisma.contaFinanceira.update({
    where: { id: account.id },
    data: { saldoInicialCentavos: toCents(value) },
  });
  return { id: account.id, nome: account.nome, saldo: value };
}

export async function updateGoalTarget(prisma, userId, { id, alvo, prazo }) {
  const value = Number(alvo);
  if (!Number.isFinite(value) || value <= 0) throw new Error('Valor da meta inválido.');
  const goal = await prisma.metaFinanceira.findFirst({
    where: { id: Number(id), usuarioId: userId },
    select: { id: true },
  });
  if (!goal) throw new Error('Meta não encontrada.');
  const data = { valorAlvoCentavos: toCents(value) };
  if (prazo) data.prazo = new Date(`${String(prazo).slice(0, 10)}T00:00:00.000Z`);
  await prisma.metaFinanceira.update({ where: { id: goal.id }, data });
  return { id: goal.id };
}

export async function getTodayActivity(prisma, userId, now = new Date()) {
  const { start, end } = dayRange(now);
  const [receitas, despesas] = await Promise.all([
    prisma.receita.findMany({
      where: { usuarioId: userId, createdAt: { gte: start, lt: end }, tipo: { not: 'caixinha_guardado' } },
      select: { valor: true },
    }),
    prisma.despesa.findMany({
      where: { usuarioId: userId, createdAt: { gte: start, lt: end } },
      select: { valorParcela: true },
    }),
  ]);
  return {
    entradas: receitas.reduce((s, r) => s + Number(r.valor || 0), 0),
    gastos: despesas.reduce((s, d) => s + Number(d.valorParcela || 0), 0),
    quantidade: receitas.length + despesas.length,
  };
}

export function buildDailyReminderText({ today, summary, now = new Date() }) {
  const { day, month } = zonedParts(now);
  const date = `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`;
  const lines = [`🌙 Fechamento do dia — ${date}`, ''];

  if (today.quantidade === 0) {
    lines.push(
      'Nenhum lançamento registrado hoje.',
      'Teve gasto ou entrada? Responda aqui, ex.: "gastei 40 no mercado no cartão" ou "recebi 200 de comissão".'
    );
  } else {
    lines.push(
      `Hoje: ${today.quantidade} lançamento(s)`,
      `• Gastos: ${formatBRL(today.gastos)}`,
      `• Entradas: ${formatBRL(today.entradas)}`,
      'Faltou algum? É só mandar aqui.'
    );
  }

  const card = summary.cartao;
  lines.push('');
  if (card.limite != null) {
    const pct = card.limite > 0 ? Math.round((card.usado / card.limite) * 100) : 0;
    lines.push(
      `💳 Cartão no mês: ${formatBRL(card.usado)} de ${formatBRL(card.limite)} (${pct}%)`,
      card.disponivel >= 0
        ? `   Disponível: ${formatBRL(card.disponivel)}`
        : `   ⚠️ Passou ${formatBRL(Math.abs(card.disponivel))} do limite planejado`
    );
  } else {
    lines.push(
      `💳 Cartão no mês: ${formatBRL(card.usado)}`,
      '   Defina o limite com /limite 650 para acompanhar o disponível.'
    );
  }

  if (summary.metas.length) {
    lines.push('');
    for (const meta of summary.metas) {
      lines.push(
        `🎯 ${meta.nome}: ${formatBRL(meta.atual)} de ${formatBRL(meta.alvo)} (${meta.progresso}%)`,
        meta.faltante > 0
          ? `   Guardar ~${formatBRL(meta.aporte_mensal)}/mês por ${meta.meses_restantes} meses`
          : '   ✅ Meta batida!'
      );
    }
  }

  lines.push('', 'Saldos mudaram? Use /saldo caixinha 450 (ou acoes, cdb, poupanca).');
  return lines.join('\n');
}

export function buildPlanningText(summary) {
  const lines = [`💰 Total guardado: ${formatBRL(summary.total_guardado)}`, ''];
  for (const conta of summary.contas) {
    lines.push(`• ${conta.nome}: ${formatBRL(conta.saldo)}`);
  }
  for (const meta of summary.metas) {
    lines.push(
      '',
      `🎯 ${meta.nome}: ${formatBRL(meta.atual)} / ${formatBRL(meta.alvo)} (${meta.progresso}%)`,
      meta.faltante > 0
        ? `   Faltam ${formatBRL(meta.faltante)} → ~${formatBRL(meta.aporte_mensal)}/mês`
        : '   ✅ Meta batida!'
    );
  }
  return lines.join('\n');
}
