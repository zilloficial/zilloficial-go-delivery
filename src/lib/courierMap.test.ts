import { describe, expect, it } from 'vitest';
import { normalizeCourierMap } from './courierMap';

describe('mapa de entregadores com offline', () => {
  it('separa disponível/ocupado/offline da lista única com status', () => {
    const data = normalizeCourierMap({
      couriers: [
        { id: '1', first_name: 'Ana', lat: -12.5, lng: -55.7, busy: false },
        { id: '2', first_name: 'Beto', lat: -12.51, lng: -55.71, busy: true },
        { id: '3', first_name: 'Caio', last_lat: -12.52, last_lng: -55.72, status: 'offline', last_seen_at: '2026-12-15T10:00:00Z' },
      ],
      offline_count: 1,
    });
    expect(data.available.map((p) => p.id)).toEqual(['1']);
    expect(data.busy.map((p) => p.id)).toEqual(['2']);
    expect(data.offline[0]).toMatchObject({ id: '3', name: 'Caio', lat: -12.52, lastSeenAt: '2026-12-15T10:00:00Z' });
    expect(data.offlineCount).toBe(1);
  });

  it('aceita offline_couriers separado e is_online=false', () => {
    const data = normalizeCourierMap({
      couriers: [{ courier_id: '9', full_name: 'Duda', lat: -12.5, lng: -55.7, is_online: true, recorded_at: '2026-12-15T11:00:00Z' }],
      offline_couriers: [{ courier_id: '10', full_name: 'Enzo', last_location: { lat: -12.6, lng: -55.8 }, location_updated_at: '2026-12-15T09:30:00Z' }],
    });
    expect(data.available).toHaveLength(1);
    expect(data.offline[0]).toMatchObject({ id: '10', status: 'offline', lat: -12.6 });
    expect(data.offlineCount).toBe(1);
  });

  it('descarta quem não tem posição e mantém o contador declarado', () => {
    const data = normalizeCourierMap({
      couriers: [{ id: '1', first_name: 'Sem GPS', status: 'offline' }],
      offline_count: 4,
    });
    expect(data.points).toHaveLength(0);
    expect(data.offlineCount).toBe(4);
  });
});
