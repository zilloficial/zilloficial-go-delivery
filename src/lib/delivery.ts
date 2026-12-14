import type { LatLng } from './geo';

export interface DeliveryPoints { pickup: LatLng; dropoff: LatLng }

interface FlatPoints { pickup_lat: number; pickup_lng: number; dropoff_lat: number; dropoff_lng: number }

/**
 * Normaliza o campo `points` de GET /deliveries/:id, aceitando
 * { pickup: {lat,lng}, dropoff: {lat,lng} } ou o formato plano
 * { pickup_lat, pickup_lng, dropoff_lat, dropoff_lng } (inclusive em lista).
 */
export function parsePoints(raw: unknown): DeliveryPoints | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || typeof value !== 'object') return null;
  const nested = value as { pickup?: LatLng; dropoff?: LatLng };
  if (nested.pickup && nested.dropoff) return { pickup: nested.pickup, dropoff: nested.dropoff };
  const flat = value as Partial<FlatPoints>;
  if ([flat.pickup_lat, flat.pickup_lng, flat.dropoff_lat, flat.dropoff_lng].every((n) => typeof n === 'number')) {
    return {
      pickup: { lat: flat.pickup_lat!, lng: flat.pickup_lng! },
      dropoff: { lat: flat.dropoff_lat!, lng: flat.dropoff_lng! },
    };
  }
  return null;
}

/** Id da entrega num evento SSE, se o payload trouxer (senão, recarregar mesmo assim). */
export function eventDeliveryId(data: Record<string, unknown>): string | null {
  const delivery = data.delivery as { id?: string } | undefined;
  const id = data.delivery_id ?? delivery?.id ?? data.id;
  return typeof id === 'string' ? id : null;
}

/** Posição do entregador num evento delivery.location.updated. */
export function eventLatLng(data: Record<string, unknown>): LatLng | null {
  const loc = (data.location ?? data) as { lat?: unknown; lng?: unknown };
  return typeof loc.lat === 'number' && typeof loc.lng === 'number' ? { lat: loc.lat, lng: loc.lng } : null;
}
