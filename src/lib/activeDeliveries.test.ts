import { describe, expect, it } from 'vitest';
import { isCourierActive, pickActiveDeliveries } from './activeDeliveries';

const row = (id: string, status: string, created_at: string, queue_position?: number | null) =>
  ({ id, status, created_at, queue_position });

describe('pickActiveDeliveries', () => {
  it('mostra aceita, a caminho da coleta e carregando; esconde concluída/cancelada/oferta', () => {
    const rows = [
      row('1', 'courier_assigned', '2026-12-17T22:00:00Z'),
      row('2', 'picked_up', '2026-12-17T22:05:00Z'),
      row('3', 'delivered', '2026-12-17T21:00:00Z'),
      row('4', 'cancelled', '2026-12-17T21:30:00Z'),
      row('5', 'searching', '2026-12-17T22:10:00Z'),
    ];
    expect(pickActiveDeliveries(rows).map((r) => r.id)).toEqual(['1', '2']);
  });

  it('ordena pela fila quando há queue_position, senão pela criação', () => {
    const queued = [
      row('b', 'picked_up', '2026-12-17T22:00:00Z', 2),
      row('a', 'courier_assigned', '2026-12-17T22:05:00Z', 1),
      row('c', 'arrived_pickup', '2026-12-17T21:55:00Z', 3),
    ];
    expect(pickActiveDeliveries(queued).map((r) => r.id)).toEqual(['a', 'b', 'c']);
    const plain = [
      row('b', 'picked_up', '2026-12-17T22:05:00Z'),
      row('a', 'courier_assigned', '2026-12-17T22:00:00Z'),
    ];
    expect(pickActiveDeliveries(plain).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('sem entrega em andamento, lista vazia (sem cartão fantasma)', () => {
    expect(pickActiveDeliveries([row('1', 'delivered', '2026-12-17T21:00:00Z')])).toEqual([]);
    expect(isCourierActive('returning')).toBe(true);
    expect(isCourierActive('delivered')).toBe(false);
  });
});
