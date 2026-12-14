import { describe, expect, it } from 'vitest';
import { eventDeliveryId, eventLatLng, parsePoints } from './delivery';

describe('parsePoints', () => {
  it('aceita formato aninhado', () => {
    expect(parsePoints({ pickup: { lat: 1, lng: 2 }, dropoff: { lat: 3, lng: 4 } }))
      .toEqual({ pickup: { lat: 1, lng: 2 }, dropoff: { lat: 3, lng: 4 } });
  });
  it('aceita formato plano (inclusive em lista)', () => {
    const flat = { pickup_lat: 1, pickup_lng: 2, dropoff_lat: 3, dropoff_lng: 4 };
    expect(parsePoints(flat)).toEqual({ pickup: { lat: 1, lng: 2 }, dropoff: { lat: 3, lng: 4 } });
    expect(parsePoints([flat])).toEqual({ pickup: { lat: 1, lng: 2 }, dropoff: { lat: 3, lng: 4 } });
  });
  it('retorna null para formato desconhecido', () => {
    expect(parsePoints(null)).toBeNull();
    expect(parsePoints({})).toBeNull();
  });
});

describe('eventos SSE', () => {
  it('extrai id da entrega de vários formatos', () => {
    expect(eventDeliveryId({ delivery_id: 'd1' })).toBe('d1');
    expect(eventDeliveryId({ delivery: { id: 'd2' } })).toBe('d2');
    expect(eventDeliveryId({})).toBeNull();
  });
  it('extrai posição do entregador', () => {
    expect(eventLatLng({ lat: -12.5, lng: -55.7 })).toEqual({ lat: -12.5, lng: -55.7 });
    expect(eventLatLng({ location: { lat: 1, lng: 2 } })).toEqual({ lat: 1, lng: 2 });
    expect(eventLatLng({})).toBeNull();
  });
});
