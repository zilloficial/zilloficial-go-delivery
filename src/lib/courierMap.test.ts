import { describe, expect, it } from 'vitest';
import { homeAvailableCount, isBackgroundPresence, normalizeCourierMap, ownCourierStatus, seenAgoLabel } from './courierMap';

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

describe('selo da home do lojista bate com os marcadores', () => {
  it('conta só disponível elegível no raio, e todo contado está nos pontos do mapa', () => {
    const data = normalizeCourierMap({
      couriers: [
        { id: '1', first_name: 'Ana', lat: -12.54, lng: -55.72, distance_m: 1200, eligible: true },
        { id: '2', first_name: 'Beto', lat: -12.55, lng: -55.73, distance_m: 900, busy: true, eligible: true },
        { id: '3', first_name: 'Caio', lat: -12.56, lng: -55.74, distance_m: 800, eligible: false },
        { id: '4', first_name: 'Duda', lat: -12.60, lng: -55.80, distance_m: 9000, eligible: true },
        { id: '5', first_name: 'Enzo', lat: -12.53, lng: -55.71, distance_m: 500, status: 'offline', eligible: true },
      ],
    });
    // 5 marcadores desenhados (verde/amarelo/vermelho); selo conta só a Ana.
    expect(data.points).toHaveLength(5);
    expect(homeAvailableCount(data.points)).toBe(1);
    const counted = data.points.filter((p) => p.status === 'available' && p.eligible !== false
      && (p.distanceM == null || p.distanceM <= 5000));
    expect(counted.map((p) => p.id)).toEqual(['1']);
    expect(data.points).toContain(counted[0]);
  });
});

describe('marcador da própria posição do motoboy', () => {
  it('online livre = moto verde (available)', () => {
    expect(ownCourierStatus(true, false)).toBe('available');
  });
  it('em entrega = moto amarela (busy), mesmo online', () => {
    expect(ownCourierStatus(true, true)).toBe('busy');
    expect(ownCourierStatus(false, true)).toBe('busy');
  });
  it('offline sem entrega = moto vermelha (offline)', () => {
    expect(ownCourierStatus(false, false)).toBe('offline');
  });
});

describe('presença em segundo plano', () => {
  const now = Date.parse('2026-12-17T23:00:00Z');
  const point = (status: 'available' | 'busy' | 'offline', lastSeenAt: string | null) => ({
    id: '1', name: 'Ana', lat: -12.5, lng: -55.7, status, lastSeenAt, distanceM: 800, avatarPath: null, eligible: true,
  });

  it('online sem GPS novo há mais de 2 min é segundo plano, mas continua disponível', () => {
    const bg = point('available', '2026-12-17T22:25:00Z'); // visto há 35 min
    expect(isBackgroundPresence(bg, now)).toBe(true);
    expect(homeAvailableCount([bg])).toBe(1); // não some da contagem do lojista
  });

  it('GPS fresco ou offline não é segundo plano', () => {
    expect(isBackgroundPresence(point('available', '2026-12-17T22:59:30Z'), now)).toBe(false);
    expect(isBackgroundPresence(point('offline', '2026-12-17T20:00:00Z'), now)).toBe(false);
    expect(isBackgroundPresence(point('available', null), now)).toBe(false);
  });

  it('rótulo visto há X', () => {
    expect(seenAgoLabel('2026-12-17T22:59:40Z', now)).toBe('agora');
    expect(seenAgoLabel('2026-12-17T22:25:00Z', now)).toBe('há 35 min');
    expect(seenAgoLabel('2026-12-17T20:30:00Z', now)).toBe('há 2 h');
    expect(seenAgoLabel('2026-12-15T23:00:00Z', now)).toBe('há 2 dias');
    expect(seenAgoLabel(null, now)).toBeNull();
  });
});
