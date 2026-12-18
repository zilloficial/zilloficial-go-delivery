import type { LatLng } from './geo';

/**
 * Pinos das entregas que ainda faltam no mapa do entregador.
 *
 * Com mais de uma entrega ativa, o mapa mostra o pino de todas as que
 * faltam, numeradas na ordem da fila (1ª, 2ª, 3ª), com a entrega da vez
 * em destaque. Concluiu uma, o pino dela some na hora e os demais
 * continuam — a próxima vira o destaque. Cancelada/devolvida também sai.
 * Paradas de uma mesma entrega seguem a mesma regra: parada entregue
 * perde o pino, as pendentes ficam.
 */

export const ACTIVE_DELIVERY_STATUSES = [
  'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning',
] as const;

export function isActiveDeliveryStatus(status: string | null | undefined): boolean {
  return !!status && (ACTIVE_DELIVERY_STATUSES as readonly string[]).includes(status);
}

/** Antes da coleta o pino é a loja; depois, o cliente. Devolução volta à loja. */
export function deliveryPinTarget(status: string | null | undefined): 'pickup' | 'dropoff' {
  return ['picked_up', 'arrived_dropoff'].includes(status ?? '') ? 'dropoff' : 'pickup';
}

export interface QueueDelivery {
  id: string;
  status?: string | null;
  pickup_name?: string | null;
  recipient_name?: string | null;
  pickup_lat?: number | string | null;
  pickup_lng?: number | string | null;
  dropoff_lat?: number | string | null;
  dropoff_lng?: number | string | null;
}

export interface QueuePin {
  id: string;
  deliveryId: string;
  /** Posição na fila de entregas ativas (1 = primeira). */
  order: number;
  kind: 'store' | 'dest';
  position: LatLng;
  label: string;
  title: string;
  /** Entrega da vez (a aberta na tela): pino maior, em destaque. */
  current: boolean;
}

function point(lat: number | string | null | undefined, lng: number | string | null | undefined): LatLng | null {
  const la = typeof lat === 'string' ? Number(lat) : lat;
  const ln = typeof lng === 'string' ? Number(lng) : lng;
  if (la == null || ln == null || !Number.isFinite(la) || !Number.isFinite(ln)) return null;
  if (la === 0 && ln === 0) return null;
  return { lat: la, lng: ln };
}

/**
 * Pinos das entregas ativas da fila, na ordem recebida (a mesma ordem dos
 * chips "Suas entregas ativas"). Entrega concluída/cancelada/devolvida
 * não entra — é assim que o pino some ao concluir e os demais ficam.
 * A entrega aberta (`currentId`) vai em destaque; sem ela na lista
 * (ex.: acabou de concluir), a primeira restante vira o destaque.
 */
export function queuePins(deliveries: QueueDelivery[], currentId?: string | null): QueuePin[] {
  const active = deliveries.filter((d) => isActiveDeliveryStatus(d.status));
  const pins: QueuePin[] = [];
  active.forEach((d, i) => {
    const target = deliveryPinTarget(d.status);
    const position = target === 'pickup'
      ? point(d.pickup_lat, d.pickup_lng)
      : point(d.dropoff_lat, d.dropoff_lng);
    if (!position) return;
    const order = i + 1;
    const name = target === 'pickup' ? d.pickup_name : d.recipient_name;
    pins.push({
      id: `queue-${d.id}`,
      deliveryId: d.id,
      order,
      kind: target === 'pickup' ? 'store' : 'dest',
      position,
      label: String(order),
      title: `${order}ª entrega${name ? ` · ${name}` : ''}${target === 'pickup' ? ' · coleta' : ' · cliente'}`,
      current: currentId ? d.id === currentId : i === 0,
    });
  });
  // A aberta pode estar sem coordenadas na lista (ex.: servidor antigo):
  // nesse caso a primeira restante assume o destaque, nunca fica sem.
  if (pins.length && !pins.some((p) => p.current)) pins[0].current = true;
  return pins;
}

export interface StopPinInput {
  seq: number;
  status: string;
  lat: number;
  lng: number;
  recipient_name?: string | null;
}

export interface StopPin {
  id: string;
  seq: number;
  position: LatLng;
  label: string;
  title: string;
  /** Parada da vez: pino em destaque. */
  current: boolean;
}

/** Pinos das paradas que ainda faltam: entregue some, pendentes ficam. */
export function remainingStopPins(stops: StopPinInput[]): StopPin[] {
  const pending = stops.filter((s) => s.status === 'pending');
  return pending.map((s, i) => ({
    id: `stop${s.seq}`,
    seq: s.seq,
    position: { lat: s.lat, lng: s.lng },
    label: String(s.seq),
    title: `Parada ${s.seq}${s.recipient_name ? ` · ${s.recipient_name}` : ''}`,
    current: i === 0,
  }));
}
