// Google Routes API — distância REAL pelas vias (nunca linha reta)
// https://developers.google.com/maps/documentation/routes/compute_route_directions
import { env, HttpError, requireEnv } from './http.ts';

export interface LatLng { lat: number; lng: number }
export interface RouteResult { distance_m: number; duration_s: number; polyline: string | null }

export async function computeRoute(origin: LatLng, destination: LatLng): Promise<RouteResult> {
  requireEnv(['GOOGLE_ROUTES_API_KEY'], 'Cálculo de rota (Google Routes API)');
  const body = {
    origin: { location: { latLng: { latitude: origin.lat, longitude: origin.lng } } },
    destination: { location: { latLng: { latitude: destination.lat, longitude: destination.lng } } },
    travelMode: 'TWO_WHEELER',
    routingPreference: 'TRAFFIC_AWARE',
    languageCode: 'pt-BR',
    units: 'METRIC',
  };
  const call = async (mode: string) => {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': env('GOOGLE_ROUTES_API_KEY')!,
        'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
      },
      body: JSON.stringify({ ...body, travelMode: mode }),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  };
  // Moto (TWO_WHEELER) tem cobertura no Brasil; se a região não suportar, cai para DRIVE.
  let r = await call('TWO_WHEELER');
  if (!r.ok || !r.data?.routes?.length) r = await call('DRIVE');
  if (!r.ok) throw new HttpError(502, 'routes_error', r.data?.error?.message ?? 'Falha ao calcular rota');
  const route = r.data?.routes?.[0];
  if (!route || typeof route.distanceMeters !== 'number') {
    throw new HttpError(422, 'route_not_found', 'Não encontramos uma rota entre os endereços');
  }
  return {
    distance_m: route.distanceMeters,
    duration_s: parseInt(String(route.duration ?? '0s').replace('s', ''), 10) || 0,
    polyline: route.polyline?.encodedPolyline ?? null,
  };
}

export function validLatLng(p: unknown): p is LatLng {
  const o = p as LatLng;
  return !!o && Number.isFinite(o.lat) && Number.isFinite(o.lng) && Math.abs(o.lat) <= 90 && Math.abs(o.lng) <= 180;
}
