import { describe, expect, it } from 'vitest';
import {
  acceptErrorRemoves, OFFERS_POLL_MS, OFFERS_POLL_REALTIME_MS, PENDING_POLL_MS,
  removePending, waitingLabel, type PendingDelivery,
} from './pending';

const row = (id: string): PendingDelivery => ({
  delivery_id: id, waiting_since: '2026-12-15T22:40:00.000Z', payout_cents: 1200,
  merchant_name: 'Holy Burguer', pickup_address: 'Av. Brasil, 100',
  distance_to_pickup_m: 800, trip_distance_m: 3200, trip_duration_s: 600,
  dropoff_district: 'Centro', package_category: 'food',
});

describe('aba Pendentes: ritmo de atualização', () => {
  it('corrida nova aparece em poucos segundos (polling ≤ 5 s)', () => {
    expect(PENDING_POLL_MS).toBeLessThanOrEqual(5_000);
    expect(OFFERS_POLL_MS).toBeLessThanOrEqual(5_000);
    expect(OFFERS_POLL_REALTIME_MS).toBeLessThanOrEqual(5_000);
  });
});

describe('aba Pendentes: tempo de espera', () => {
  it('mostra há quanto tempo aguarda, sem contagem regressiva', () => {
    const t0 = new Date('2026-12-15T22:40:00.000Z').getTime();
    expect(waitingLabel('2026-12-15T22:40:00.000Z', t0 + 12_000)).toBe('aguardando há 12s');
    // Timer da oferta (~20 s) vencido: continua pendente, só o tempo cresce.
    expect(waitingLabel('2026-12-15T22:40:00.000Z', t0 + 65_000)).toBe('aguardando há 1min 05s');
  });
});

describe('aba Pendentes: aceite', () => {
  it('aceita por outro / cancelada / expirada sai da lista dele', () => {
    expect(acceptErrorRemoves('already_taken')).toBe(true);
    expect(acceptErrorRemoves('delivery_cancelled')).toBe(true);
    expect(acceptErrorRemoves('offer_expired')).toBe(true);
    expect(acceptErrorRemoves('network_error')).toBe(false);
    expect(acceptErrorRemoves(undefined)).toBe(false);
  });

  it('remove só a corrida aceita, mantém as outras pendentes', () => {
    expect(removePending([row('a'), row('b')], 'a').map((p) => p.delivery_id)).toEqual(['b']);
  });
});
