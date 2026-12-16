/**
 * Tabela de distância GO Delivery (spec do dono, 15/12/2026):
 * tarifa mínima até a distância inclusa (padrão R$ 8,00 até 2 km),
 * + tier1_per_km por km INICIADO até tier1_km (padrão +R$ 1,00/km até 14 km),
 * + tier2_per_km por km INICIADO acima disso (padrão +R$ 1,50/km),
 * com teto por entrega (decisão do dono 16/12/2026: mínimo R$ 8,00,
 * máximo R$ 15,00 — rota longa trava no teto).
 * Os valores vigentes vêm da API (/pricing, /admin/pricing, /admin/dynamics);
 * os padrões abaixo só entram quando a API ainda não respondeu/não traz o campo.
 * Dinheiro sempre em centavos inteiros.
 */

export interface DistancePricing {
  base_fare_cents: number;
  included_distance_m: number;
  /** Limite (km da rota) da faixa 1 de km adicional. */
  tier1_km: number;
  tier1_per_km_cents: number;
  tier2_per_km_cents: number;
  /** Teto do frete por entrega (a tarifa mínima é o piso). */
  max_fare_cents: number;
  /** Legado: espelho da faixa 1 p/ APIs/telas antigas. */
  per_km_cents: number;
}

/** Resposta crua da API: campos novos podem faltar até o backend publicar. */
export interface RawPricing {
  base_fare_cents?: number | null;
  included_distance_m?: number | null;
  per_km_cents?: number | null;
  tier1_km?: number | null;
  tier1_per_km_cents?: number | null;
  tier2_per_km_cents?: number | null;
  max_fare_cents?: number | null;
  platform_fee_bps?: number | null;
}

export const DEFAULT_DISTANCE_PRICING: DistancePricing = {
  base_fare_cents: 800,
  included_distance_m: 2000,
  tier1_km: 14,
  tier1_per_km_cents: 100,
  tier2_per_km_cents: 150,
  max_fare_cents: 1500,
  per_km_cents: 100,
};

const valid = (v: number | null | undefined, min = 0): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min;

/**
 * Normaliza a resposta da API. Sem campos de faixa, o per_km_cents vigente
 * vale para as duas faixas (preço real atual, sem inventar desconto);
 * sem resposta nenhuma, valem os padrões da spec do dono.
 */
export function normalizePricing(raw: RawPricing | null | undefined): DistancePricing {
  const d = DEFAULT_DISTANCE_PRICING;
  if (!raw) return { ...d };
  const tier1 = valid(raw.tier1_per_km_cents)
    ? raw.tier1_per_km_cents
    : valid(raw.per_km_cents) ? raw.per_km_cents : d.tier1_per_km_cents;
  return {
    base_fare_cents: valid(raw.base_fare_cents, 1) ? raw.base_fare_cents : d.base_fare_cents,
    included_distance_m: valid(raw.included_distance_m) ? raw.included_distance_m : d.included_distance_m,
    tier1_km: valid(raw.tier1_km, 0.1) ? raw.tier1_km : d.tier1_km,
    tier1_per_km_cents: tier1,
    tier2_per_km_cents: valid(raw.tier2_per_km_cents) ? raw.tier2_per_km_cents : tier1,
    max_fare_cents: valid(raw.max_fare_cents, 1) ? raw.max_fare_cents : d.max_fare_cents,
    per_km_cents: tier1,
  };
}

/**
 * Frete pela tabela de distância, mesma conta do servidor: km iniciado da
 * rota inteira (fração conta como km inteiro), descontados os km inclusos;
 * os iniciados até tier1_km pagam a faixa 1, os excedentes a faixa 2.
 */
export function fareForDistance(distanceM: number, p: DistancePricing): number {
  const cap = valid(p.max_fare_cents, 1) ? p.max_fare_cents : DEFAULT_DISTANCE_PRICING.max_fare_cents;
  if (!Number.isFinite(distanceM) || distanceM <= p.included_distance_m) return Math.min(p.base_fare_cents, cap);
  const startedKm = Math.ceil(distanceM / 1000);
  const includedKm = Math.ceil(p.included_distance_m / 1000);
  const tier1Started = Math.max(0, Math.min(startedKm, p.tier1_km) - includedKm);
  const tier2Started = Math.max(0, startedKm - Math.max(p.tier1_km, includedKm));
  const total = p.base_fare_cents
    + tier1Started * p.tier1_per_km_cents
    + tier2Started * p.tier2_per_km_cents;
  return Math.min(Math.max(total, Math.min(p.base_fare_cents, cap)), cap);
}

/** Corpo p/ PUT /admin/dynamics (pricing) e POST /admin/pricing. */
export function pricingPayload(p: DistancePricing) {
  return {
    base_fare_cents: p.base_fare_cents,
    included_distance_m: p.included_distance_m,
    per_km_cents: p.tier1_per_km_cents,
    tier1_km: p.tier1_km,
    tier1_per_km_cents: p.tier1_per_km_cents,
    tier2_per_km_cents: p.tier2_per_km_cents,
    max_fare_cents: p.max_fare_cents,
    platform_fee_bps: 0, // sem comissão por corrida: 100% do frete é do entregador
  };
}

/** 2000 -> "2"; 2500 -> "2,5" (km sem zeros desnecessários). */
export function kmLabel(km: number): string {
  return km.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}
