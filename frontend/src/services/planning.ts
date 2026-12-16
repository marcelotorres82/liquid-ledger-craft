const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');
const PLANNING_PATH = `${API_BASE}/caixinhas?recurso=planejamento`;

export interface PlanningAccount {
  id: number;
  nome: string;
  tipo: string;
  instituicao: string;
  saldo: number;
  atualizado_em: string | null;
}

export interface PlanningGoal {
  id: number;
  nome: string;
  alvo: number;
  atual: number;
  faltante: number;
  progresso: number;
  prazo: string | null;
  meses_restantes: number;
  aporte_mensal: number;
}

export interface CardStatus {
  mes: number;
  ano: number;
  usado: number;
  limite: number | null;
  disponivel: number | null;
  lancamentos: number;
}

export interface PlanningSummary {
  success: boolean;
  total_guardado: number;
  contas: PlanningAccount[];
  metas: PlanningGoal[];
  cartao: CardStatus;
  message?: string;
}

async function call(options: RequestInit = {}): Promise<PlanningSummary> {
  const response = await fetch(PLANNING_PATH, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = (await response.json().catch(() => ({}))) as PlanningSummary;
  if (!response.ok || data.success === false) {
    throw new Error(data.message || `Erro na requisição (${response.status})`);
  }
  return data;
}

export const getPlanning = () => call();

export const updateAccount = (contaId: number, saldo: number) =>
  call({ method: 'PUT', body: JSON.stringify({ conta_id: contaId, saldo }) });

export const updateGoal = (metaId: number, alvo: number) =>
  call({ method: 'PUT', body: JSON.stringify({ meta_id: metaId, alvo }) });
