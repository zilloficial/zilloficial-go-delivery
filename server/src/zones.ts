import { haversineM } from './geo';
import { calculatePrice, platformFee, type PriceBreakdown, type PricingSettings } from './pricing';

/** Zona de dinâmica desenhada no mapa pelo Super Admin (círculo ou polígono). */
export interface DynamicsZone {
  id: string;
  name: string;
  kind: 'circle' | 'polygon';
  center_lat: number | null;
  center_lng: number | null;
  radius_m: number | null;
  polygon: { lat: number; lng: number }[];
  multiplier_bps: number;
  base_fare_cents: number | null;
  per_km_cents: number | null;
  dispatch_radius_initial_m: number | null;
  color: string;
  active: boolean;
}

export function pointInPolygon(p: { lat: number; lng: number }, poly: { lat: number; lng: number }[]): boolean {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].lng, yi = poly[i].lat;
    const xj = poly[j].lng, yj = poly[j].lat;
    if ((yi > p.lat) !== (yj > p.lat)
      && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInZone(p: { lat: number; lng: number }, z: DynamicsZone): boolean {
  if (z.kind === 'circle') {
    if (z.center_lat == null || z.center_lng == null || z.radius_m == null) return false;
    return haversineM(p, { lat: Number(z.center_lat), lng: Number(z.center_lng) }) <= z.radius_m;
  }
  return pointInPolygon(p, z.polygon);
}

/** Área aproximada (m²) — zona menor/more específica vence em sobreposição. */
export function zoneAreaM2(z: DynamicsZone): number {
  if (z.kind === 'circle' && z.radius_m) return Math.PI * z.radius_m * z.radius_m;
  const poly = z.polygon ?? [];
  if (poly.length < 3) return Number.MAX_SAFE_INTEGER;
  const lat0 = poly[0].lat * Math.PI / 180;
  const pts = poly.map((p) => ({ x: p.lng * 111320 * Math.cos(lat0), y: p.lat * 110540 }));
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  }
  return Math.abs(a / 2);
}

/** Zona ativa que contém o ponto (a menor, se houver sobreposição). */
export function pickZone(p: { lat: number; lng: number }, zones: DynamicsZone[]): DynamicsZone | null {
  const hits = zones.filter((z) => z.active && pointInZone(p, z));
  if (!hits.length) return null;
  return hits.sort((a, b) => zoneAreaM2(a) - zoneAreaM2(b))[0];
}

/**
 * Preço com a dinâmica da zona: tarifa mínima/km próprios substituem os
 * gerais quando definidos; o multiplicador (10000 = 1×) vale sobre o total.
 */
export function priceWithZone(
  distanceM: number, settings: PricingSettings, zone: DynamicsZone | null,
): PriceBreakdown {
  if (!zone) return calculatePrice(distanceM, settings);
  const effective: PricingSettings = {
    ...settings,
    base_fare_cents: zone.base_fare_cents ?? settings.base_fare_cents,
    per_km_cents: zone.per_km_cents ?? settings.per_km_cents,
    tier1_per_km_cents: zone.per_km_cents ?? settings.tier1_per_km_cents,
  };
  const base = calculatePrice(distanceM, effective);
  const mult = Number(zone.multiplier_bps ?? 10000);
  if (mult === 10000) return base;
  const cap = settings.max_fare_cents ?? 1500;
  const floor = Math.min(effective.base_fare_cents, cap);
  const total = Math.min(Math.max(Math.round((base.total_cents * mult) / 10000), floor), cap);
  // Comissão do modelo vigente sobre o total com dinâmica (0 no GO:
  // 100% do frete, inclusive o adicional da zona, é do entregador).
  const fee = platformFee(total, settings.platform_fee_bps);
  return { ...base, total_cents: total, platform_fee_cents: fee, courier_payout_cents: total - fee };
}
