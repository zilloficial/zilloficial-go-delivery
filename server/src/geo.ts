import { env, osrmProfile, osrmUrl } from './config';

export interface LatLng { lat: number; lng: number }
export interface RouteResult {
  distance_m: number;
  duration_s: number;
  polyline: string | null;
  legs?: Array<{ distance_m: number; duration_s: number }>;
  /** 'osrm'/'google' = distância real pelas vias; 'estimate' = haversine × fator viário. */
  source: 'osrm' | 'google' | 'estimate';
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

// Fallback honesto quando nenhum motor de rotas responde: linha reta × 1,3
// (fator viário típico urbano) e duração a 30 km/h médios de moto na cidade.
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

/** Codifica coordenadas [lng,lat] no formato encoded polyline (precisão 5). */
export function encodePolyline(coords: Array<[number, number]>): string {
  let out = '';
  let prevLat = 0;
  let prevLng = 0;
  const encodeValue = (v: number) => {
    let value = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (value >= 0x20) {
      s += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    return s + String.fromCharCode(value + 63);
  };
  for (const [lng, lat] of coords) {
    const iLat = Math.round(lat * 1e5);
    const iLng = Math.round(lng * 1e5);
    out += encodeValue(iLat - prevLat) + encodeValue(iLng - prevLng);
    prevLat = iLat;
    prevLng = iLng;
  }
  return out;
}

/**
 * Rota pelo OSRM (padrão: servidor público; OSRM_URL aponta para um
 * osrm-backend próprio). Retorna null se o serviço falhar — quem chama
 * decide o fallback, a cotação nunca trava por causa do roteador.
 */
export async function osrmRoute(origin: LatLng, destination: LatLng): Promise<RouteResult | null> {
  const base = osrmUrl();
  if (!base) return null;
  const url = `${base}/${osrmProfile()}/${origin.lng},${origin.lat};${destination.lng},${destination.lat}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'GO-Delivery/1.0 (entregas Sorriso/MT)' } });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      code?: string;
      routes?: Array<{ distance?: number; duration?: number; geometry?: { coordinates?: Array<[number, number]> } }>;
    } | null;
    const route = data?.code === 'Ok' ? data.routes?.[0] : undefined;
    if (!route || typeof route.distance !== 'number') return null;
    const coords = route.geometry?.coordinates ?? [];
    return {
      distance_m: Math.round(route.distance),
      duration_s: Math.round(route.duration ?? 0),
      polyline: coords.length > 1 ? encodePolyline(coords) : null,
      source: 'osrm',
    };
  } catch {
    return null;
  }
}

/** Google Routes API (opcional, se houver chave); null em qualquer falha. */
async function googleRoute(origin: LatLng, destination: LatLng): Promise<RouteResult | null> {
  const key = env('GOOGLE_ROUTES_API_KEY');
  if (!key) return null;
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
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      routes?: Array<{ distanceMeters?: number; duration?: string; polyline?: { encodedPolyline?: string } }>;
    };
    return { ok: res.ok, data };
  };
  try {
    // Moto (TWO_WHEELER) tem cobertura no Brasil; se a região não suportar, cai para DRIVE.
    let r = await call('TWO_WHEELER');
    if (!r.ok || !r.data?.routes?.length) r = await call('DRIVE');
    const route = r.ok ? r.data?.routes?.[0] : undefined;
    if (!route || typeof route.distanceMeters !== 'number') return null;
    return {
      distance_m: route.distanceMeters,
      duration_s: parseInt(String(route.duration ?? '0s').replace('s', ''), 10) || 0,
      polyline: route.polyline?.encodedPolyline ?? null,
      source: 'google',
    };
  } catch {
    return null;
  }
}

/** OSRM primeiro, Google se houver chave, estimativa como último recurso. */
export async function computeRoute(origin: LatLng, destination: LatLng): Promise<RouteResult> {
  return (await osrmRoute(origin, destination)) ?? (await googleRoute(origin, destination)) ?? estimateRoute(origin, destination);
}

/**
 * Rota com várias paradas na ordem dada (coleta → 01 → 02 → ...), via OSRM
 * com waypoints. Fallback: soma das estimativas trecho a trecho.
 */
export async function computeRouteMulti(points: LatLng[]): Promise<RouteResult> {
  if (points.length < 2) return { distance_m: 0, duration_s: 0, polyline: null, source: 'estimate', legs: [] };
  if (points.length === 2) {
    const r = await computeRoute(points[0], points[1]);
    return { ...r, legs: [{ distance_m: r.distance_m, duration_s: r.duration_s }] };
  }
  const base = osrmUrl();
  if (base) {
    const coords = points.map((p) => `${p.lng},${p.lat}`).join(';');
    try {
      const res = await fetch(`${base}/${osrmProfile()}/${coords}?overview=full&geometries=geojson&steps=false`,
        { signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'GO-Delivery/1.0 (entregas Sorriso/MT)' } });
      const data = res.ok ? (await res.json().catch(() => null)) as {
        code?: string;
        routes?: Array<{ distance?: number; duration?: number;
          geometry?: { coordinates?: Array<[number, number]> };
          legs?: Array<{ distance?: number; duration?: number }> }>;
      } | null : null;
      const route = data?.code === 'Ok' ? data.routes?.[0] : undefined;
      if (route && typeof route.distance === 'number') {
        const c = route.geometry?.coordinates ?? [];
        return {
          distance_m: Math.round(route.distance),
          duration_s: Math.round(route.duration ?? 0),
          polyline: c.length > 1 ? encodePolyline(c) : null,
          source: 'osrm',
          legs: (route.legs ?? []).map((l) => ({
            distance_m: Math.round(l.distance ?? 0), duration_s: Math.round(l.duration ?? 0),
          })),
        };
      }
    } catch { /* cai para estimativa */ }
  }
  const legs = points.slice(1).map((p, i) => {
    const e = estimateRoute(points[i], p);
    return { distance_m: e.distance_m, duration_s: e.duration_s };
  });
  return {
    distance_m: legs.reduce((a, l) => a + l.distance_m, 0),
    duration_s: legs.reduce((a, l) => a + l.duration_s, 0),
    polyline: null, source: 'estimate', legs,
  };
}
