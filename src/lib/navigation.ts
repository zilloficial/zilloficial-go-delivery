import { haversine, type LatLng } from './geo';

/**
 * Navegação dentro do app: rota pelas ruas com instruções passo a passo,
 * da mesma fonte que o app já usa para distância/preço — OSRM (público por
 * padrão, ou o próprio via VITE_OSRM_URL), sem custo novo.
 */

const OSRM_URL = (import.meta.env.VITE_OSRM_URL as string | undefined) || 'https://router.project-osrm.org/route/v1';

export interface NavStep {
  /** Instrução em português, ex.: "Vire à direita na Av. Porto Alegre". */
  instruction: string;
  /** Tipo da manobra do OSRM (depart, turn, arrive, roundabout...). */
  maneuverType: string;
  /** Modificador (left, right, straight, uturn...), quando houver. */
  modifier: string | null;
  /** Onde a manobra acontece. */
  location: LatLng;
  /** Distância do trecho que começa nesta manobra, em metros. */
  distance_m: number;
  /** Tempo do trecho, em segundos. */
  duration_s: number;
  name: string;
}

export interface NavRoute {
  distance_m: number;
  duration_s: number;
  /** Linha da rota pelas ruas. */
  path: LatLng[];
  steps: NavStep[];
}

interface OsrmStep {
  name?: string;
  distance?: number;
  duration?: number;
  maneuver?: { type?: string; modifier?: string; location?: [number, number]; exit?: number };
}

/** Traduz a manobra do OSRM para uma instrução curta em português. */
export function instructionForStep(step: OsrmStep): string {
  const type = step.maneuver?.type ?? '';
  const modifier = step.maneuver?.modifier ?? '';
  const name = (step.name ?? '').trim();
  const on = name ? ` na ${name}` : '';
  const into = name ? ` para ${name}` : '';
  switch (type) {
    case 'depart':
      return name ? `Siga pela ${name}` : 'Siga em frente';
    case 'arrive':
      return 'Você chegou ao destino';
    case 'turn':
    case 'end of road':
      if (modifier.includes('left')) return `Vire à esquerda${into}`;
      if (modifier.includes('right')) return `Vire à direita${into}`;
      if (modifier === 'uturn') return `Faça o retorno${into}`;
      return `Siga em frente${on}`;
    case 'fork':
      if (modifier.includes('left')) return `Mantenha-se à esquerda${into}`;
      if (modifier.includes('right')) return `Mantenha-se à direita${into}`;
      return `Siga em frente${on}`;
    case 'merge':
      return `Entre${into}`;
    case 'on ramp':
      return `Pegue a entrada${into}`;
    case 'off ramp':
      return `Pegue a saída${into}`;
    case 'roundabout':
    case 'rotary': {
      const exit = step.maneuver?.exit;
      return exit ? `Na rotatória, pegue a ${exit}ª saída${into}` : `Entre na rotatória${into}`;
    }
    case 'continue':
    case 'new name':
      return name ? `Continue pela ${name}` : 'Continue em frente';
    default:
      return name ? `Siga pela ${name}` : 'Siga em frente';
  }
}

export function parseOsrmRoute(data: unknown): NavRoute | null {
  const route = (data as { routes?: unknown[] })?.routes?.[0] as {
    distance?: number; duration?: number;
    geometry?: { coordinates?: [number, number][] };
    legs?: { steps?: OsrmStep[] }[];
  } | undefined;
  if (!route || typeof route.distance !== 'number') return null;
  const path = (route.geometry?.coordinates ?? []).map(([lng, lat]) => ({ lat, lng }));
  const steps: NavStep[] = (route.legs ?? []).flatMap((leg) => leg.steps ?? []).map((s) => ({
    instruction: instructionForStep(s),
    maneuverType: s.maneuver?.type ?? '',
    modifier: s.maneuver?.modifier ?? null,
    location: s.maneuver?.location
      ? { lat: s.maneuver.location[1], lng: s.maneuver.location[0] }
      : (path[0] ?? { lat: 0, lng: 0 }),
    distance_m: s.distance ?? 0,
    duration_s: s.duration ?? 0,
    name: (s.name ?? '').trim(),
  }));
  return { distance_m: route.distance, duration_s: route.duration ?? 0, path, steps };
}

export async function fetchNavRoute(from: LatLng, to: LatLng, fetchFn: typeof fetch = fetch): Promise<NavRoute | null> {
  const url = `${OSRM_URL}/driving/${from.lng},${from.lat};${to.lng},${to.lat}`
    + '?overview=full&geometries=geojson&steps=true';
  const res = await fetchFn(url);
  if (!res.ok) return null;
  return parseOsrmRoute(await res.json());
}

/**
 * Próxima instrução a partir da posição atual: a primeira manobra ainda não
 * alcançada (a mais de 25 m), com a distância até ela e o restante da rota.
 * Sem passos, devolve a distância direta até o destino — sem inventar manobra.
 */
export function nextInstruction(route: NavRoute, position: LatLng, destination: LatLng): {
  step: NavStep | null; distanceToStep_m: number; remaining_m: number; remaining_s: number; arrived: boolean;
} {
  const toDest = haversine(position, destination);
  if (toDest <= 35) {
    return { step: null, distanceToStep_m: toDest, remaining_m: toDest, remaining_s: 0, arrived: true };
  }
  // manobras que ainda vêm pela frente (ignora "depart" inicial já passado)
  for (let i = 0; i < route.steps.length; i++) {
    const step = route.steps[i];
    if (step.maneuverType === 'arrive') continue;
    const d = haversine(position, step.location);
    // A manobra atual é a última já alcançada; a próxima é a seguinte.
    const next = route.steps[i + 1];
    if (d <= 25 && next) {
      const rest = route.steps.slice(i + 1);
      return {
        step: next,
        distanceToStep_m: haversine(position, next.location),
        remaining_m: rest.reduce((acc, s) => acc + s.distance_m, 0),
        remaining_s: rest.reduce((acc, s) => acc + s.duration_s, 0),
        arrived: false,
      };
    }
    if (d > 25) {
      const rest = route.steps.slice(i);
      return {
        step,
        distanceToStep_m: d,
        remaining_m: Math.max(d, rest.reduce((acc, s) => acc + s.distance_m, 0) - step.distance_m + d),
        remaining_s: rest.reduce((acc, s) => acc + s.duration_s, 0),
        arrived: false,
      };
    }
  }
  return {
    step: null, distanceToStep_m: toDest,
    remaining_m: route.distance_m, remaining_s: route.duration_s, arrived: false,
  };
}

/** Distância (m) do ponto até o trecho mais próximo da linha da rota. */
export function distanceToRoute(position: LatLng, path: LatLng[]): number {
  if (path.length === 0) return Infinity;
  if (path.length === 1) return haversine(position, path[0]);
  const kx = 111320 * Math.cos((position.lat * Math.PI) / 180);
  const ky = 110540;
  const px = position.lng * kx, py = position.lat * ky;
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const ax = path[i - 1].lng * kx, ay = path[i - 1].lat * ky;
    const bx = path[i].lng * kx, by = path[i].lat * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    const cx = ax + t * dx, cy = ay + t * dy;
    best = Math.min(best, Math.hypot(px - cx, py - cy));
  }
  return best;
}

/** Fora da rota o bastante para recalcular (com folga para erro de GPS). */
export function shouldRecalculate(position: LatLng, path: LatLng[], threshold_m = 60): boolean {
  return path.length > 1 && distanceToRoute(position, path) > threshold_m;
}
