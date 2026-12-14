import { env } from './config';
import { ApiError } from './errors';

export interface LatLng { lat: number; lng: number }
export interface RouteResult {
  distance_m: number;
  duration_s: number;
  polyline: string | null;
  /** 'google' = distância real pelas vias; 'estimate' = haversine × fator viário. */
  source: 'google' | 'estimate';
}

export function validLatLng(p: unknown): p is LatLng {
  const o = p as LatLng;
  return !!o && Number.isFinite(o.lat) && Number.isFinite(o.lng) && Math.abs(o.lat) <= 90 && Math.abs(o.lng) <= 180;
}

/** Distância em linha reta (metros) — mesma fórmula de haversine_m() no banco. */
export function haversineM(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

// Sem GOOGLE_ROUTES_API_KEY: estimativa documentada — linha reta × 1,3 (fator
// viário típico urbano) e duração a 30 km/h médios de moto na cidade.
// capabilities.routes=false avisa o front que é estimativa, não rota real.
const ROAD_FACTOR = 1.3;
const AVG_SPEED_MPS = 30_000 / 3600;

function estimateRoute(origin: LatLng, destination: LatLng): RouteResult {
  const distance_m = Math.round(haversineM(origin, destination) * ROAD_FACTOR);
  return {
    distance_m,
    duration_s: Math.round(distance_m / AVG_SPEED_MPS),
    polyline: null,
    source: 'estimate',
  };
}

/** Google Routes API (portado de _shared/routes.ts); sem chave, estimativa. */
export async function computeRoute(origin: LatLng, destination: LatLng): Promise<RouteResult> {
  const key = env('GOOGLE_ROUTES_API_KEY');
  if (!key) return estimateRoute(origin, destination);
  const body = {
    origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
    destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
    routingPreference: 'TRAFFIC_AWARE',
    languageCode: 'pt-BR',
    units: 'METRIC',
  };
  const call = async (mode: string) => {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
      },
      body: JSON.stringify({ ...body, travelMode: mode }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      routes?: Array<{ distanceMeters?: number; duration?: string; polyline?: { encodedPolyline?: string } }>;
      error?: { message?: string };
    };
    return { ok: res.ok, data };
  };
  // Moto (TWO_WHEELER) tem cobertura no Brasil; se a região não suportar, cai para DRIVE.
  let r = await call('TWO_WHEELER');
  if (!r.ok || !r.data?.routes?.length) r = await call('DRIVE');
  if (!r.ok) throw new ApiError(502, 'routes_error', r.data?.error?.message ?? 'Falha ao calcular rota');
  const route = r.data?.routes?.[0];
  if (!route || typeof route.distanceMeters !== 'number') {
    throw new ApiError(422, 'route_not_found', 'Não encontramos uma rota entre os endereços');
  }
  return {
    distance_m: route.distanceMeters,
    duration_s: parseInt(String(route.duration ?? '0s').replace('s', ''), 10) || 0,
    polyline: route.polyline?.encodedPolyline ?? null,
    source: 'google',
  };
}
