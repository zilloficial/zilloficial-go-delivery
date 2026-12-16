/**
 * Cálculo de frete GO Delivery — portado de supabase/functions/_shared/pricing.ts.
 * Valores monetários em CENTAVOS (inteiros).
 * Tabela por distância real da rota: até km_inclusos = tarifa mínima;
 * +tier1/km INICIADO até tier1_km; acima, +tier2/km iniciado excedente,
 * com teto por entrega (dono 16/12/2026: mínimo R$ 8, máximo R$ 15).
 * (comissão half-up;
 * motoboy = total − comissão). A comissão efetiva vem do modelo de
 * monetização vigente (ver monetization.ts): nos modelos assinatura/GO
 * ela é 0 e o entregador fica com 100% do frete; no modelo atual
 * (comissão) vale o platform_fee_bps configurado, preservado.
 */
export interface PricingSettings {
  base_fare_cents: number;
  included_distance_m: number;
  /** Legado = tier1_per_km_cents. */
  per_km_cents: number;
  tier1_km?: number;
  tier1_per_km_cents?: number;
  tier2_per_km_cents?: number;
  /** Teto do frete por entrega; ausente = padrão R$ 15,00. */
  max_fare_cents?: number;
  platform_fee_bps: number;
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

function assertInt(name: string, v: number, min = 0) {
  if (!Number.isFinite(v) || !Number.isInteger(v) || v < min) {
    throw new Error(`Valor inválido para ${name}: ${v}`);
  }
}

/** Comissão da plataforma (half-up). feeBps 0 = 100% do entregador. */
export function platformFee(totalCents: number, feeBps: number): number {
  assertInt('totalCents', totalCents);
  assertInt('feeBps', feeBps);
  if (feeBps > 10000) throw new Error('Comissão acima de 100%');
  return Math.floor((totalCents * feeBps + 5000) / 10000);
}

export function calculatePrice(distanceMeters: number, settings: PricingSettings): PriceBreakdown {
  assertInt('base_fare_cents', settings.base_fare_cents, 1);
  assertInt('included_distance_m', settings.included_distance_m);
  assertInt('per_km_cents', settings.per_km_cents);
  assertInt('platform_fee_bps', settings.platform_fee_bps);
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) throw new Error('Distância inválida');
  const distance_m = Math.round(distanceMeters);
  const extra_distance_m = Math.max(0, distance_m - settings.included_distance_m);
  // Km iniciado: qualquer fração conta como km inteiro.
  const started_km = Math.ceil(distance_m / 1000);
  const included_km = Math.ceil(settings.included_distance_m / 1000);
  const tier1_km = settings.tier1_km ?? 14;
  const tier1_rate = settings.tier1_per_km_cents ?? settings.per_km_cents;
  const tier2_rate = settings.tier2_per_km_cents ?? 150;
  const tier1_started = Math.max(0, Math.min(started_km, tier1_km) - included_km);
  const tier2_started = Math.max(0, started_km - Math.max(tier1_km, included_km));
  const cap = settings.max_fare_cents ?? 1500;
  assertInt('max_fare_cents', cap, 1);
  const raw_total = settings.base_fare_cents + tier1_started * tier1_rate + tier2_started * tier2_rate;
  const total_cents = Math.min(Math.max(raw_total, Math.min(settings.base_fare_cents, cap)), cap);
  const base_cents = Math.min(settings.base_fare_cents, total_cents);
  const extra_cents = total_cents - base_cents;
  const platform_fee_cents = platformFee(total_cents, settings.platform_fee_bps);
  return {
    distance_m,
    base_fare_cents: base_cents,
    extra_distance_m,
    extra_cents,
    total_cents,
    platform_fee_cents,
    courier_payout_cents: total_cents - platform_fee_cents,
  };
}
