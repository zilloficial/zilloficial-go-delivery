/**
 * Corridas pendentes do motoboy (aba Pendentes).
 *
 * A oferta com timer (~20 s) continua aparecendo na tela inicial; quando o
 * timer vence, a corrida NÃO some: fica na aba Pendentes até alguém
 * aceitar, o lojista cancelar ou a busca expirar de verdade no servidor.
 * A lista vem de GET /courier/pending-deliveries (elegibilidade no banco).
 */

export interface PendingDelivery {
  delivery_id: string;
  waiting_since: string;
  payout_cents: number;
  merchant_name: string;
  pickup_address: string;
  pickup_lat?: number;
  pickup_lng?: number;
  distance_to_pickup_m: number;
  trip_distance_m: number;
  trip_duration_s: number;
  dropoff_district: string;
  dropoff_lat?: number;
  dropoff_lng?: number;
  dropoff_address?: string | null;
  dropoff_number?: string | null;
  dropoff_city?: string | null;
  dropoff_state?: string | null;
  package_category: string;
  stops_count?: number;
  stops?: { seq: number; address: string; number: string | null; district: string | null; city: string | null; state: string | null }[];
  /** Vencimento da oferta com timer dele, se houver uma ativa agora. */
  offer_expires_at?: string | null;
}

/** Ritmo de atualização da aba e das ofertas: corrida nova aparece em
 * poucos segundos mesmo com o tempo real (SSE) fora do ar. */
export const PENDING_POLL_MS = 3_000;
export const OFFERS_POLL_MS = 3_000;
export const OFFERS_POLL_REALTIME_MS = 4_000;

/** "aguardando há 12s" / "aguardando há 1min 05s" — sem timer regressivo:
 * a corrida fica na aba até ser aceita/cancelada/expirar de verdade. */
export function waitingLabel(waitingSince: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.floor((now - new Date(waitingSince).getTime()) / 1000));
  if (s < 60) return `aguardando há ${s}s`;
  return `aguardando há ${Math.floor(s / 60)}min ${String(s % 60).padStart(2, '0')}s`;
}

/** Erros de aceite que tiram a corrida da lista dele na hora. */
export function acceptErrorRemoves(code: string | undefined): boolean {
  return code === 'already_taken' || code === 'delivery_cancelled' || code === 'offer_expired';
}

export function removePending(list: PendingDelivery[], deliveryId: string): PendingDelivery[] {
  return list.filter((p) => p.delivery_id !== deliveryId);
}
