import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISTANCE_PRICING, fareForDistance, normalizePricing, pricingPayload,
} from './pricing';

describe('tabela de distância (R$8 até 2km, +R$1/km até 14km, +R$1,50 acima, teto R$15)', () => {
  const p = DEFAULT_DISTANCE_PRICING;
  it('tarifa mínima até 2 km', () => {
    expect(fareForDistance(0, p)).toBe(800);
    expect(fareForDistance(2000, p)).toBe(800);
  });
  it('km iniciado na faixa 1', () => {
    expect(fareForDistance(2001, p)).toBe(900);
    expect(fareForDistance(5000, p)).toBe(1100); // média, pela tabela
    expect(fareForDistance(9000, p)).toBe(1500); // 8 + 7×1 = teto exato
  });
  it('rota longa trava no teto de R$ 15 por entrega', () => {
    expect(fareForDistance(10000, p)).toBe(1500);
    expect(fareForDistance(14000, p)).toBe(1500);
    expect(fareForDistance(18700, p)).toBe(1500); // era R$ 27,50 sem teto
    expect(fareForDistance(60000, p)).toBe(1500);
  });
});

describe('normalizePricing', () => {
  it('sem resposta da API usa os padrões da spec', () => {
    expect(normalizePricing(null)).toEqual(DEFAULT_DISTANCE_PRICING);
    expect(normalizePricing(undefined)).toEqual(DEFAULT_DISTANCE_PRICING);
  });
  it('usa os campos de faixa da API quando presentes', () => {
    const p = normalizePricing({
      base_fare_cents: 900, included_distance_m: 3000,
      tier1_km: 10, tier1_per_km_cents: 120, tier2_per_km_cents: 180, max_fare_cents: 2500, per_km_cents: 999,
    });
    expect(p).toMatchObject({ base_fare_cents: 900, included_distance_m: 3000, tier1_km: 10, tier1_per_km_cents: 120, tier2_per_km_cents: 180, max_fare_cents: 2500 });
    expect(fareForDistance(11000, p)).toBe(900 + 7 * 120 + 180);
  });
  it('API antiga sem faixas: per_km vigente vale nas duas faixas', () => {
    const p = normalizePricing({ base_fare_cents: 800, included_distance_m: 2000, per_km_cents: 200 });
    expect(p.tier1_per_km_cents).toBe(200);
    expect(p.tier2_per_km_cents).toBe(200);
    expect(p.tier1_km).toBe(14);
  });
  it('payload leva faixas + per_km legado e comissão zero', () => {
    expect(pricingPayload(DEFAULT_DISTANCE_PRICING)).toEqual({
      base_fare_cents: 800, included_distance_m: 2000, per_km_cents: 100,
      tier1_km: 14, tier1_per_km_cents: 100, tier2_per_km_cents: 150, max_fare_cents: 1500, platform_fee_bps: 0,
    });
  });
});
