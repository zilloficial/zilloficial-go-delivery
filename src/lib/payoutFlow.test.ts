import { describe, expect, it } from 'vitest';
import {
  applyConfirmedPayout, cycleLabel, dueQueue, remainingDue, searchHistory,
  type PayoutFlowCourier, type PayoutFlowView,
} from './payoutFlow';

const due = (id: string, cents: number) => ({
  id, amount_cents: cents, deliveries_count: 3, status: 'scheduled',
  method: 'manual_pix', period_start: '2026-12-07', period_end: '2026-12-13',
  cycle_start_at: null, cycle_end_at: null, closed_at: null,
  confirmed_at: null, created_at: '2026-12-14T03:00:00Z',
});
const courier = (id: string, name: string, dues: ReturnType<typeof due>[], acc = 0): PayoutFlowCourier => ({
  courier_id: id, name, email: null, pix_key: '12345678901', pix_key_type: 'cpf',
  pix_holder_name: name, payout_terms_accepted_at: null,
  wallet_cents: dues.reduce((s, p) => s + p.amount_cents, 0) + acc,
  due_cents: dues.reduce((s, p) => s + p.amount_cents, 0),
  due_payouts: dues, accumulating_cents: acc, accumulating_deliveries: 1,
  total_cents: dues.reduce((s, p) => s + p.amount_cents, 0) + acc,
});
const view = (): PayoutFlowView => {
  const couriers = [
    courier('c1', 'João Silva', [due('p1', 500000)], 7000),
    courier('c2', 'Maria Souza', [due('p2', 12000)]),
    courier('c3', 'Pedro Acumulando', [], 9000),
  ];
  return {
    couriers,
    history: [{ ...due('p0', 8000), status: 'done', confirmed_at: '2026-12-08T12:00:00Z', courier_id: 'c2', courier_name: 'Maria Souza' }],
    totals: { due_cents: 512000, due_couriers: 2, accumulating_cents: 16000, wallet_cents: 528000 },
  };
};

describe('busca de repasses', () => {
  it('fila a repassar filtra por nome sem acento e ignora quem só acumula', () => {
    expect(dueQueue(view().couriers, 'joao').map((c) => c.courier_id)).toEqual(['c1']);
    expect(dueQueue(view().couriers, '').map((c) => c.courier_id)).toEqual(['c1', 'c2']);
    expect(dueQueue(view().couriers, 'pedro')).toEqual([]);
  });
  it('histórico acha quem já recebeu pelo nome', () => {
    expect(searchHistory(view().history, 'maria')).toHaveLength(1);
    expect(searchHistory(view().history, 'joao')).toHaveLength(0);
  });
});

describe('confirmar risca da lista', () => {
  it('sai da fila, entra no histórico e o restante atualiza; semana atual intacta', () => {
    const after = applyConfirmedPayout(view(), 'p1', '2026-12-15T12:00:00Z');
    expect(dueQueue(after.couriers, '').map((c) => c.courier_id)).toEqual(['c2']);
    expect(after.history[0]).toMatchObject({ id: 'p1', status: 'done', courier_name: 'João Silva' });
    expect(remainingDue(after.couriers)).toEqual({ couriers: 1, cents: 12000 });
    expect(after.totals.due_cents).toBe(12000);
    const joao = after.couriers.find((c) => c.courier_id === 'c1')!;
    expect(joao.accumulating_cents).toBe(7000);
    expect(joao.wallet_cents).toBe(7000);
  });
  it('confirmar de novo não duplica histórico nem debita outra vez', () => {
    const once = applyConfirmedPayout(view(), 'p1', '2026-12-15T12:00:00Z');
    const twice = applyConfirmedPayout(once, 'p1', '2026-12-15T12:01:00Z');
    expect(twice.history.filter((h) => h.id === 'p1')).toHaveLength(1);
    expect(twice.totals).toEqual(once.totals);
  });
});

describe('rótulo do ciclo', () => {
  it('dd/mm a dd/mm, sem undefined', () => {
    expect(cycleLabel('2026-12-09', '2026-12-15')).toBe('Ciclo 09/12 a 15/12');
    expect(cycleLabel('2026-12-09T04:00:00.000Z', '2026-12-15T04:00:00.000Z'))
      .toBe('Ciclo 09/12 a 15/12');
    expect(cycleLabel(null, undefined)).toBe('Ciclo — a —');
    expect(cycleLabel('Wed Dec 09 2026', 'Tue Dec 15 2026'))
      .toBe('Ciclo 09/12 a 15/12');
  });
});
