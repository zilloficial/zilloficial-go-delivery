// Rota obrigatória após a coleta: avaliação pura do desvio (sem banco),
// para testar sem Postgres. O servidor chama a cada GPS do entregador
// enquanto a entrega está 'picked_up'.
export interface LatLng { lat: number; lng: number }

// Haversine local (sem importar geo.ts, que puxa config/env) — módulo puro.
function haversineM(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

export interface DeviationConfig {
  toleranceM: number;      // afastamento da rota tolerado
  warnAfterS: number;      // fora da rota por esse tempo -> aviso
  cancelAfterWarnS: number;// após o aviso, persistindo -> cancela
  maxAccuracyM: number;    // GPS pior que isso não conta (nem a favor nem contra)
  minPoints: number;       // pontos consistentes mínimos
}
export const DEVIATION_DEFAULTS: DeviationConfig = {
  toleranceM: 300, warnAfterS: 120, cancelAfterWarnS: 180, maxAccuracyM: 50, minPoints: 3,
};

export interface DeviationState {
  sinceMs: number | null;
  warnedAtMs: number | null;
  points: number;
  maxOffRouteM: number;
  riddenM: number;
  last: LatLng | null;
}
export const emptyDeviationState = (): DeviationState => ({
  sinceMs: null, warnedAtMs: null, points: 0, maxOffRouteM: 0, riddenM: 0, last: null,
});

export interface GpsPoint extends LatLng { accuracyM: number | null }
export type DeviationAction = 'none' | 'warn' | 'cancel';
export interface DeviationResult {
  state: DeviationState;
  action: DeviationAction;
  offRouteM: number | null; // null = ponto ignorado (GPS ruim / sem rota)
}

/** Decodifica encoded polyline (precisão 5), mesmo formato do front. */
export function decodePolyline(encoded: string | null | undefined): LatLng[] {
  if (!encoded) return [];
  const pts: LatLng[] = [];
  let index = 0, lat = 0, lng = 0;
  while (index < encoded.length) {
    let result = 0, shift = 0, b: number;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    result = 0; shift = 0;
    do { b = encoded.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    pts.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return pts;
}

/** Distância do ponto ao segmento, projeção local (suficiente em escala urbana). */
function distToSegmentM(p: LatLng, a: LatLng, b: LatLng): number {
  const kx = 111320 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110540;
  const px = p.lng * kx, py = p.lat * ky;
  const ax = a.lng * kx, ay = a.lat * ky;
  const bx = b.lng * kx, by = b.lat * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function distanceToRouteM(p: LatLng, route: LatLng[]): number | null {
  if (route.length === 0) return null;
  if (route.length === 1) return haversineM(p, route[0]);
  let min = Infinity;
  for (let i = 0; i + 1 < route.length; i++) {
    const d = distToSegmentM(p, route[i], route[i + 1]);
    if (d < min) min = d;
  }
  return min;
}

/**
 * Um ponto de GPS por vez. Proteções contra falso positivo:
 * - precisão ruim/sem precisão: ponto ignorado (não conta, não reseta);
 * - sem rota planejada (polyline vazia): não monitora;
 * - voltou para a rota: episódio zera (aviso incluso);
 * - aviso só com minPoints pontos consistentes E warnAfterS fora da rota;
 * - cancela só depois do aviso + cancelAfterWarnS ainda fora da rota,
 *   ou rodando muito além do cobrado (ridden > 150% + 1 km) já avisado.
 * Silêncio de GPS (segundo plano) nunca cancela: sem ponto, sem decisão.
 */
export function evaluateDeviation(
  prev: DeviationState,
  point: GpsPoint,
  route: LatLng[],
  chargedDistanceM: number,
  cfg: DeviationConfig,
  nowMs: number,
): DeviationResult {
  const state: DeviationState = { ...prev };
  if (point.accuracyM == null || point.accuracyM > cfg.maxAccuracyM) {
    return { state, action: 'none', offRouteM: null };
  }
  const off = distanceToRouteM(point, route);
  if (off == null) return { state, action: 'none', offRouteM: null };

  // Km rodados desde a coleta (salto absurdo de GPS não entra na soma).
  if (state.last) {
    const seg = haversineM(state.last, point);
    if (seg <= 1000) state.riddenM += seg;
  }
  state.last = { lat: point.lat, lng: point.lng };

  if (off <= cfg.toleranceM) {
    state.sinceMs = null; state.warnedAtMs = null; state.points = 0; state.maxOffRouteM = 0;
    return { state, action: 'none', offRouteM: off };
  }

  if (state.sinceMs == null) state.sinceMs = nowMs;
  state.points += 1;
  state.maxOffRouteM = Math.max(state.maxOffRouteM, Math.round(off));

  const offForS = (nowMs - state.sinceMs) / 1000;
  if (state.warnedAtMs == null) {
    if (state.points >= cfg.minPoints && offForS >= cfg.warnAfterS) {
      state.warnedAtMs = nowMs;
      return { state, action: 'warn', offRouteM: off };
    }
    return { state, action: 'none', offRouteM: off };
  }

  const sinceWarnS = (nowMs - state.warnedAtMs) / 1000;
  const rodeTooMuch = state.riddenM > chargedDistanceM * 1.5 + 1000;
  if (state.points >= cfg.minPoints && (sinceWarnS >= cfg.cancelAfterWarnS || rodeTooMuch)) {
    return { state, action: 'cancel', offRouteM: off };
  }
  return { state, action: 'none', offRouteM: off };
}
