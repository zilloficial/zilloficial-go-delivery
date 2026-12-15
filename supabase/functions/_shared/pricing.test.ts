import { describe, expect, it } from 'vitest';
import { calculatePrice, DEFAULT_PRICING, platformFee } from './pricing';

describe('cálculo de frete', () => {
  const cases: Array<[number, number]> = [
    [0, 800],
    [1500, 800],
    [2000, 800],
    [3000, 1000],
    [4000, 1200],
    [5000, 1400],
    [10000, 2400],
  ];
  it.each(cases)('%i m custa %i centavos', (m, cents) => {
    expect(calculatePrice(m, DEFAULT_PRICING).total_cents).toBe(cents);
  });

  it('arredonda o adicional para cima ao centavo', () => {
    // 2 km + 1 m = R$ 8,00 + 0,002 → R$ 8,01
    expect(calculatePrice(2001, DEFAULT_PRICING).total_cents).toBe(801);
    // 3,4 km → 8 + 1,4 × 2 = 10,80
    expect(calculatePrice(3400, DEFAULT_PRICING).total_cents).toBe(1080);
  });

  it('sem comissão: R$ 20,00 de frete são 100% do entregador', () => {
    const p = calculatePrice(8000, DEFAULT_PRICING);
    expect(p.total_cents).toBe(2000);
    expect(p.platform_fee_cents).toBe(0);
    expect(p.courier_payout_cents).toBe(2000);
    // Mesmo se uma tarifa antiga trouxer comissão, ela é ignorada.
    const legacy = calculatePrice(8000, { ...DEFAULT_PRICING, platform_fee_bps: 1500 });
    expect(legacy.platform_fee_cents).toBe(0);
    expect(legacy.courier_payout_cents).toBe(legacy.total_cents);
  });

  it('a soma das partes é sempre igual ao total', () => {
    for (let m = 0; m <= 50000; m += 137) {
      const p = calculatePrice(m, DEFAULT_PRICING);
      expect(p.platform_fee_cents + p.courier_payout_cents).toBe(p.total_cents);
    }
  });

  it('taxa da plataforma é sempre zero', () => {
    expect(platformFee(1010, 1500)).toBe(0);
    expect(platformFee(1003)).toBe(0);
  });

  it('rejeita distância e configuração inválidas', () => {
    expect(() => calculatePrice(-1, DEFAULT_PRICING)).toThrow();
    expect(() => calculatePrice(1000, { ...DEFAULT_PRICING, base_fare_cents: 0 })).toThrow();
  });
});
