/**
 * Cálculo de frete GO Delivery — portado de supabase/functions/_shared/pricing.ts.
 * Valores monetários em CENTAVOS (inteiros).
 * Regra: valor = tarifa_mínima + max(0, distância_km − km_inclusos) × valor_km_adicional
 * (adicional arredondado PARA CIMA ao centavo; comissão half-up;
 * motoboy = total − comissão). A comissão efetiva vem do modelo de
 * monetização vigente (ver monetization.ts): nos modelos assinatura/GO
 * ela é 0 e o entregador fica com 100% do frete; no modelo atual
 * (comissão) vale o platform_fee_bps configurado, preservado.
 */
export interface PricingSettings {
  base_fare_cents: number;
  included_distance_m: number;
  per_km_cents: number;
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
  const extra_cents = Math.ceil((extra_distance_m * settings.per_km_cents) / 1000);
  const total_cents = settings.base_fare_cents + extra_cents;
  const platform_fee_cents = platformFee(total_cents, settings.platform_fee_bps);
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
