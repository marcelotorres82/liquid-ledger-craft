import { useCallback, useEffect, useState } from 'react';
import { Check, Pencil, X } from 'lucide-react';
import GlassCard from '@/components/GlassCard';
import GlassProgressBar from '@/components/GlassProgressBar';
import {
  getPlanning,
  updateAccount,
  type PlanningSummary,
} from '@/services/planning';

const brl = (value: number) =>
  Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const iconByType: Record<string, string> = {
  caixinha: '📦',
  acoes: '📈',
  cdb: '🏦',
  poupanca: '🐷',
};

const PlanningCard = () => {
  const [data, setData] = useState<PlanningSummary | null>(null);
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await getPlanning());
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar o planejamento.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (id: number) => {
    const value = Number.parseFloat(input.replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(value) || value < 0) {
      setError('Informe um saldo válido.');
      return;
    }
    setSaving(true);
    try {
      setData(await updateAccount(id, value));
      setEditingId(null);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  };

  if (!data) {
    return error ? (
      <GlassCard className="mb-6 oppo-card glass-refractive">
        <p className="text-caption text-destructive">{error}</p>
      </GlassCard>
    ) : null;
  }

  const card = data.cartao;
  const cardPct = card.limite ? Math.min(100, Math.round((card.usado / card.limite) * 100)) : 0;

  return (
    <>
      {data.metas.map((meta, index) => (
        <GlassCard key={meta.id} delay={0.08 + index * 0.04} className="mb-4 oppo-card glass-refractive">
          <div className="flex items-start justify-between gap-3 mb-3">
            <div>
              <p className="text-caption text-muted-foreground uppercase tracking-[0.14em]">🎯 Meta</p>
              <p className="text-headline font-bold text-foreground">{meta.nome}</p>
              <p className="text-caption text-muted-foreground mt-1">
                {brl(meta.atual)} de {brl(meta.alvo)}
                {meta.prazo ? ` • até ${meta.prazo.split('-').reverse().join('/')}` : ''}
              </p>
            </div>
            <span className="text-subhead font-black text-foreground">{meta.progresso}%</span>
          </div>
          <GlassProgressBar value={meta.atual} max={meta.alvo || 1} variant="savings" />
          <p className="text-caption font-bold text-muted-foreground/80 mt-3">
            {meta.faltante > 0
              ? `Faltam ${brl(meta.faltante)} → guardar ~${brl(meta.aporte_mensal)}/mês (${meta.meses_restantes} meses)`
              : '✅ Meta batida!'}
          </p>
        </GlassCard>
      ))}

      <GlassCard delay={0.16} className="mb-4 oppo-card glass-refractive">
        <p className="text-caption text-muted-foreground uppercase tracking-[0.14em] mb-3">
          Onde está o dinheiro • {brl(data.total_guardado)}
        </p>
        <div className="space-y-3">
          {data.contas.map((conta) => (
            <div key={conta.id} className="flex items-center gap-3">
              <span className="text-xl">{iconByType[conta.tipo] || '💰'}</span>
              <div className="min-w-0 flex-1">
                <p className="text-subhead font-semibold text-foreground">{conta.nome}</p>
                {conta.instituicao && (
                  <p className="text-[11px] text-muted-foreground truncate">{conta.instituicao}</p>
                )}
              </div>
              {editingId === conta.id ? (
                <div className="flex items-center gap-1">
                  <input
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                    inputMode="decimal"
                    className="w-24 px-2 py-1 rounded-lg bg-secondary text-foreground outline-none"
                    aria-label={`Saldo de ${conta.nome}`}
                  />
                  <button
                    type="button"
                    onClick={() => save(conta.id)}
                    disabled={saving}
                    className="w-8 h-8 rounded-full bg-success/20 text-success flex items-center justify-center disabled:opacity-50"
                    aria-label="Salvar saldo"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center"
                    aria-label="Cancelar"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(conta.id);
                    setInput(String(conta.saldo).replace('.', ','));
                  }}
                  className="flex items-center gap-2 text-subhead font-bold text-foreground"
                  aria-label={`Atualizar saldo de ${conta.nome}`}
                >
                  {brl(conta.saldo)}
                  <Pencil className="w-3.5 h-3.5 text-primary" />
                </button>
              )}
            </div>
          ))}
        </div>
        {error && <p className="text-caption text-destructive mt-3">{error}</p>}
      </GlassCard>

      <GlassCard delay={0.2} className="mb-6 oppo-card glass-refractive">
        <p className="text-caption text-muted-foreground uppercase tracking-[0.14em]">💳 Cartão de crédito no mês</p>
        <p className="text-title-2 font-bold text-foreground mt-1">
          {brl(card.usado)}
          {card.limite != null && (
            <span className="text-subhead text-muted-foreground font-medium"> de {brl(card.limite)}</span>
          )}
        </p>
        {card.limite != null ? (
          <>
            <div className="mt-3">
              <GlassProgressBar value={Math.min(card.usado, card.limite)} max={card.limite || 1} variant="expense" />
            </div>
            <p className="text-caption text-muted-foreground mt-2">
              {card.disponivel != null && card.disponivel >= 0
                ? `Disponível: ${brl(card.disponivel)} (${cardPct}% usado)`
                : `⚠️ ${brl(Math.abs(card.disponivel || 0))} acima do limite planejado`}
            </p>
          </>
        ) : (
          <p className="text-caption text-muted-foreground mt-2">
            Defina o limite mensal pelo Telegram com /limite 650.
          </p>
        )}
      </GlassCard>
    </>
  );
};

export default PlanningCard;
