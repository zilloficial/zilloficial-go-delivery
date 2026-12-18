import { describe, expect, it } from 'vitest';
import { queuePins, remainingStopPins, type QueueDelivery } from './queuePins';

const d = (id: string, status: string, extra: Partial<QueueDelivery> = {}): QueueDelivery => ({
  id, status,
  pickup_name: `Loja ${id}`, recipient_name: `Cliente ${id}`,
  pickup_lat: -12.54, pickup_lng: -55.72,
  dropoff_lat: -12.55, dropoff_lng: -55.73,
  ...extra,
});

describe('queuePins — pinos das entregas que faltam', () => {
  it('três entregas ativas: três pinos numerados na ordem, aberta em destaque', () => {
    const pins = queuePins(
      [d('a', 'picked_up'), d('b', 'courier_assigned'), d('c', 'picked_up')],
      'a',
    );
    expect(pins.map((p) => p.label)).toEqual(['1', '2', '3']);
    expect(pins.map((p) => p.deliveryId)).toEqual(['a', 'b', 'c']);
    expect(pins.filter((p) => p.current).map((p) => p.deliveryId)).toEqual(['a']);
    // Antes da coleta o pino é a loja; carregando, é o cliente.
    expect(pins.map((p) => p.kind)).toEqual(['dest', 'store', 'dest']);
  });

  it('concluiu a primeira: o pino dela some e os demais ficam, próxima em destaque', () => {
    const pins = queuePins(
      [d('a', 'delivered'), d('b', 'picked_up'), d('c', 'courier_assigned')],
      'a',
    );
    expect(pins.map((p) => p.deliveryId)).toEqual(['b', 'c']);
    expect(pins.map((p) => p.label)).toEqual(['1', '2']);
    expect(pins.filter((p) => p.current).map((p) => p.deliveryId)).toEqual(['b']);
  });

  it('cancelada e devolvida também saem do mapa', () => {
    const pins = queuePins(
      [d('a', 'cancelled'), d('b', 'returned'), d('c', 'arrived_dropoff')],
      'c',
    );
    expect(pins.map((p) => p.deliveryId)).toEqual(['c']);
    expect(pins[0].current).toBe(true);
  });

  it('uma entrega só: um pino, sem fantasma depois de concluir', () => {
    expect(queuePins([d('a', 'picked_up')], 'a')).toHaveLength(1);
    expect(queuePins([d('a', 'delivered')], 'a')).toHaveLength(0);
  });

  it('sem coordenadas não inventa pino; destaque cai para a primeira restante', () => {
    const pins = queuePins(
      [d('a', 'picked_up', { dropoff_lat: null, dropoff_lng: null }), d('b', 'picked_up')],
      'a',
    );
    expect(pins.map((p) => p.deliveryId)).toEqual(['b']);
    expect(pins[0].current).toBe(true);
  });

  it('coordenadas em texto do servidor viram número', () => {
    const pins = queuePins([d('a', 'courier_assigned', { pickup_lat: '-12.5400', pickup_lng: '-55.7200' })], 'a');
    expect(pins[0].position).toEqual({ lat: -12.54, lng: -55.72 });
  });
});

describe('remainingStopPins — paradas que faltam', () => {
  const stop = (seq: number, status: string) => ({
    seq, status, lat: -12.54 - seq / 100, lng: -55.72, recipient_name: `Cliente ${seq}`,
  });

  it('três paradas pendentes: três pinos, primeira em destaque', () => {
    const pins = remainingStopPins([stop(1, 'pending'), stop(2, 'pending'), stop(3, 'pending')]);
    expect(pins.map((p) => p.label)).toEqual(['1', '2', '3']);
    expect(pins.filter((p) => p.current).map((p) => p.seq)).toEqual([1]);
  });

  it('entregou a primeira parada: pino some, ficam as demais', () => {
    const pins = remainingStopPins([stop(1, 'delivered'), stop(2, 'pending'), stop(3, 'pending')]);
    expect(pins.map((p) => p.seq)).toEqual([2, 3]);
    expect(pins.filter((p) => p.current).map((p) => p.seq)).toEqual([2]);
  });

  it('todas entregues: nenhum pino', () => {
    expect(remainingStopPins([stop(1, 'delivered')])).toHaveLength(0);
  });
});
