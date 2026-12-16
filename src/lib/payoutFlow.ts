/**
 * Fluxo rápido de repasse semanal (Admin): busca por nome nas listas
 * "a repassar" e "já repassados" e a riscada imediata da lista ao
 * confirmar — o motoboy pago sai da fila e entra no histórico na hora,
 * com contador/total restantes atualizados, sem recarregar a tela.
 */

export interface PayoutFlowDue {
  id: string; amount_cents: number; deliveries_count: number; status: string;
  method: string; period_start: string; period_end: string;
  cycle_start_at: string | null; cycle_end_at: string | null;
  closed_at: string | null; confirmed_at: string | null; created_at: string;
}
export interface PayoutFlowCourier {
  courier_id: string; name: string; email: string | null;
  pix_key: string | null; pix_key_type: string | null; pix_holder_name: string | null;
  payout_terms_accepted_at: string | null;
  wallet_cents: number; due_cents: number; due_payouts: PayoutFlowDue[];
  accumulating_cents: number; accumulating_deliveries: number; total_cents: number;
}
export type PayoutFlowHistory = PayoutFlowDue & { courier_id: string; courier_name: string };
export interface PayoutFlowView {
  totals: { due_cents: number; due_couriers: number; accumulating_cents: number; wallet_cents: number };
  couriers: PayoutFlowCourier[];
  history: PayoutFlowHistory[];
}

/** Minúsculas sem acento: "joao" acha "João". */
export const normalizeSearch = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export const matchesName = (name: string, query: string) => {
  const q = normalizeSearch(query);
  return !q || normalizeSearch(name).includes(q);
};

/** Fila de pagamento: só quem tem ciclo fechado a repassar, filtrado por nome. */
export const dueQueue = <T extends PayoutFlowCourier>(couriers: T[], query: string): T[] =>
  couriers.filter((c) => c.due_cents > 0 && matchesName(c.name, query));

/** Quem só está acumulando na semana atual (ainda não é fila de pagamento). */
export const accumulatingOnly = <T extends PayoutFlowCourier>(couriers: T[], query: string): T[] =>
  couriers.filter((c) => c.due_cents <= 0 && matchesName(c.name, query));

/** Histórico de já repassados, filtrado por nome de quem recebeu. */
export const searchHistory = <T extends PayoutFlowHistory>(history: T[], query: string): T[] =>
  history.filter((h) => matchesName(h.courier_name, query));

/** Restante da fila: quantos motoboys e quanto falta pagar no ciclo. */
export const remainingDue = (couriers: PayoutFlowCourier[]) => {
  const queue = couriers.filter((c) => c.due_cents > 0);
  return {
    couriers: queue.length,
    cents: queue.reduce((s, c) => s + c.due_cents, 0),
  };
};

/**
 * Aplica a confirmação na tela: tira o ciclo pago da fila do motoboy
 * (se era o último, ele some da lista a repassar), joga no topo do
 * histórico como repassado e recalcula os totais. A semana atual
 * (acumulando) não é tocada. Idempotente: confirmar de novo não duplica
 * o histórico nem debita outra vez na tela.
 */
export function applyConfirmedPayout<V extends PayoutFlowView>(
  view: V, payoutId: string, confirmedAt: string,
): V {
  let paid: PayoutFlowHistory | null = null;
  const couriers = view.couriers.map((c) => {
    const target = c.due_payouts.find((p) => p.id === payoutId);
    if (!target) return c;
    paid = {
      ...target, status: 'done', confirmed_at: confirmedAt,
      courier_id: c.courier_id, courier_name: c.name,
    };
    const due_payouts = c.due_payouts.filter((p) => p.id !== payoutId);
    const due_cents = due_payouts.reduce((s, p) => s + p.amount_cents, 0);
    return {
      ...c,
      due_payouts,
      due_cents,
      wallet_cents: Math.max(0, c.wallet_cents - target.amount_cents),
      total_cents: Math.max(0, c.total_cents - target.amount_cents),
    };
  });
  if (!paid) return view;
  const history = view.history.some((h) => h.id === payoutId)
    ? view.history
    : [paid, ...view.history];
  const remaining = remainingDue(couriers);
  return {
    ...view,
    couriers,
    history,
    totals: {
      ...view.totals,
      due_cents: remaining.cents,
      due_couriers: remaining.couriers,
      wallet_cents: couriers.reduce((s, c) => s + c.wallet_cents, 0),
    },
  };
}

/**
 * Rótulo do ciclo "dd/mm a dd/mm". Aceita YYYY-MM-DD, ISO completo e
 * até o formato antigo quebrado ("Wed Dec 09...") sem mostrar
 * "undefined/undefined" na tela.
 */
export function cycleDayLabel(value: string | null | undefined): string {
  if (!value) return '—';
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}`;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  const dd = String(parsed.getDate()).padStart(2, '0');
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}`;
}
export const cycleLabel = (
  start: string | null | undefined, end: string | null | undefined,
): string => `Ciclo ${cycleDayLabel(start)} a ${cycleDayLabel(end)}`;
