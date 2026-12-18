/**
 * Normaliza as rotas de mapa de entregadores (lojista e admin) para um
 * formato único, incluindo OFFLINE na última localização conhecida
 * (marcador vermelho). Aceita os formatos plausíveis da API:
 * { couriers: [...] , offline_couriers: [...], offline_count } ou lista
 * única com status/is_online por item e lat/lng ou last_lat/last_lng.
 */

export type CourierMapStatus = 'available' | 'busy' | 'offline';

export interface CourierMapPoint {
  id: string;
  name: string;
  lat: number;
  lng: number;
  status: CourierMapStatus;
  /** Última atualização da posição (ISO), quando a API fornece. */
  lastSeenAt: string | null;
  distanceM: number | null;
  avatarPath: string | null;
  /** Elegível para receber chamados (assinatura/grátis); null se a API não informou. */
  eligible: boolean | null;
}

export interface CourierMapData {
  points: CourierMapPoint[];
  available: CourierMapPoint[];
  busy: CourierMapPoint[];
  offline: CourierMapPoint[];
  /** Total offline informado pela API (pode ser maior que os com posição). */
  offlineCount: number;
}

type Row = Record<string, unknown>;
const asRow = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function statusOf(r: Row, forced?: CourierMapStatus): CourierMapStatus {
  if (forced) return forced;
  const s = str(r.status)?.toLowerCase();
  if (s === 'offline' || r.is_online === false || r.online === false) return 'offline';
  if (s === 'busy' || s === 'occupied' || r.busy === true) return 'busy';
  return 'available';
}

function pointOf(r: Row, forced?: CourierMapStatus): CourierMapPoint | null {
  const last = asRow(r.last_location ?? r.last_position ?? r.location);
  const lat = num(r.lat) ?? num(r.last_lat) ?? num(r.latitude) ?? num(last.lat);
  const lng = num(r.lng) ?? num(r.last_lng) ?? num(r.longitude) ?? num(last.lng);
  if (lat == null || lng == null) return null;
  const id = str(r.id) ?? str(r.courier_id);
  if (!id) return null;
  return {
    id,
    name: str(r.first_name) ?? str(r.full_name) ?? str(r.name) ?? 'Entregador',
    lat,
    lng,
    status: statusOf(r, forced),
    lastSeenAt: str(r.last_seen_at) ?? str(r.last_location_at) ?? str(r.location_updated_at)
      ?? str(r.recorded_at) ?? str(r.updated_at) ?? str(last.recorded_at) ?? str(last.updated_at),
    distanceM: num(r.distance_m),
    avatarPath: str(r.avatar_path),
    eligible: typeof r.eligible === 'boolean' ? r.eligible : null,
  };
}

export function normalizeCourierMap(payload: unknown): CourierMapData {
  const root = asRow(payload);
  const main = Array.isArray(payload) ? payload
    : Array.isArray(root.couriers) ? root.couriers
    : Array.isArray(root.items) ? root.items : [];
  const offlineList = Array.isArray(root.offline_couriers) ? root.offline_couriers
    : Array.isArray(root.offline) ? root.offline : [];

  const byId = new Map<string, CourierMapPoint>();
  for (const item of main) {
    const p = pointOf(asRow(item));
    if (p) byId.set(p.id, p);
  }
  for (const item of offlineList) {
    const p = pointOf(asRow(item), 'offline');
    if (p && !byId.has(p.id)) byId.set(p.id, p);
  }
  const points = [...byId.values()];
  const offline = points.filter((p) => p.status === 'offline');
  const declared = num(root.offline_count);
  return {
    points,
    available: points.filter((p) => p.status === 'available'),
    busy: points.filter((p) => p.status === 'busy'),
    offline,
    offlineCount: declared != null ? Math.max(declared, offline.length) : offline.length,
  };
}

/**
 * Contagem do selo da home do lojista derivada dos MESMOS pontos desenhados
 * no mapa: disponível (online, não ocupado), elegível para chamados e
 * dentro do raio. Assim selo e marcadores nunca discordam — quem é contado
 * está no mapa com a moto verde.
 */
export function homeAvailableCount(points: CourierMapPoint[], radiusM = 5000): number {
  return points.filter((p) => p.status === 'available' && p.eligible !== false
    && (p.distanceM == null || p.distanceM <= radiusM)).length;
}

/**
 * Status do próprio motoboy para o marcador da posição dele no mapa
 * (home e entrega ativa): em entrega = ocupado (moto amarela), online
 * livre = disponível (verde), offline = vermelho na última posição.
 */
export function ownCourierStatus(online: boolean, hasActiveDelivery: boolean): CourierMapStatus {
  if (hasActiveDelivery) return 'busy';
  return online ? 'available' : 'offline';
}

/**
 * Presença em segundo plano: online é a intenção do motoboy (ligou e não
 * desligou). Sem GPS novo há mais de 2 min ele provavelmente está fora do
 * app — continua online/disponível no painel do lojista, com a última
 * posição conhecida e o "visto há X"; a chamada acorda pelo push.
 */
export const BACKGROUND_AFTER_MS = 2 * 60 * 1000;

export function isBackgroundPresence(p: CourierMapPoint, now = Date.now()): boolean {
  if (p.status === 'offline' || !p.lastSeenAt) return false;
  const t = Date.parse(p.lastSeenAt);
  return Number.isFinite(t) && now - t > BACKGROUND_AFTER_MS;
}

/** "agora", "há 5 min", "há 2 h", "há 1 dia" — idade do último sinal. */
export function seenAgoLabel(lastSeenAt: string | null, now = Date.now()): string | null {
  if (!lastSeenAt) return null;
  const t = Date.parse(lastSeenAt);
  if (!Number.isFinite(t)) return null;
  const mins = Math.max(0, Math.floor((now - t) / 60000));
  if (mins < 1) return 'agora';
  if (mins < 60) return `há ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return `há ${days} dia${days > 1 ? 's' : ''}`;
}
