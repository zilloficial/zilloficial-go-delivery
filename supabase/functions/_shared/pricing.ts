/**
 * Cálculo de frete GO Delivery.
 * Código puro (sem dependências de Deno ou Node) — usado pela Edge Function `quote-delivery`
 * e pelos testes automatizados. Todos os valores monetários em CENTAVOS (inteiros).
 *
 * Regra: valor = tarifa_mínima + max(0, distância_km − km_inclusos) × valor_km_adicional
 * Arredondamento: o adicional é calculado em metros e arredondado PARA CIMA ao centavo.
 * Sem comissão por corrida (modelo do dono, 15/12/2026): o entregador recebe
 * 100% do frete e paga mensalidade; platform_fee_bps é ignorado/forçado a 0.
 */

export interface PricingSettings {
  base_fare_cents: number; // tarifa mínima
  included_distance_m: number; // distância inclusa na tarifa mínima
  per_km_cents: number; // valor por km adicional
  platform_fee_bps: number; // comissão em basis points (1500 = 15%)
}

export interface PriceBreakdown {
  distance_m: number;
  base_fare_cents: number;
  extra_distance_m: number;
  extra_cents: number;
  total_cents: number;
  platform_fee_cents: number;
  courier_payout_cents: number;
}

export const DEFAULT_PRICING: PricingSettings = {
  base_fare_cents: 800,
  included_distance_m: 2000,
  per_km_cents: 200,
  platform_fee_bps: 0,
};

function assertInt(name: string, v: number, min = 0) {
  if (!Number.isFinite(v) || !Number.isInteger(v) || v < min) {
    throw new Error(`Valor inválido para ${name}: ${v}`);
  }
}

export function validateSettings(s: PricingSettings): void {
  assertInt('base_fare_cents', s.base_fare_cents, 1);
  assertInt('included_distance_m', s.included_distance_m);
  assertInt('per_km_cents', s.per_km_cents);
  assertInt('platform_fee_bps', s.platform_fee_bps);
}

/** Sem comissão por corrida: a taxa da plataforma é sempre 0. */
export function platformFee(totalCents: number, _feeBps?: number): number {
  assertInt('totalCents', totalCents);
  return 0;
}

export function calculatePrice(distanceMeters: number, settings: PricingSettings): PriceBreakdown {
  validateSettings(settings);
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    throw new Error('Distância inválida');
  }
  const distance_m = Math.round(distanceMeters);
  const extra_distance_m = Math.max(0, distance_m - settings.included_distance_m);
  // ceil(extra_m * per_km_cents / 1000) usando apenas inteiros
  const extra_cents = Math.ceil((extra_distance_m * settings.per_km_cents) / 1000);
  const total_cents = settings.base_fare_cents + extra_cents;
  const platform_fee_cents = 0; // 100% do frete é do entregador
  return {
    distance_m,
    base_fare_cents: settings.base_fare_cents,
    extra_distance_m,
    extra_cents,
    total_cents,
    platform_fee_cents,
    courier_payout_cents: total_cents - platform_fee_cents,
  };
}

export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
