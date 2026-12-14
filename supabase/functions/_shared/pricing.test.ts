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

  it('divide R$ 20,00 em R$ 17,00 para o motoboy e R$ 3,00 para a plataforma', () => {
    const p = calculatePrice(8000, DEFAULT_PRICING);
    expect(p.total_cents).toBe(2000);
    expect(p.platform_fee_cents).toBe(300);
    expect(p.courier_payout_cents).toBe(1700);
  });

  it('a soma das partes é sempre igual ao total', () => {
    for (let m = 0; m <= 50000; m += 137) {
      const p = calculatePrice(m, DEFAULT_PRICING);
      expect(p.platform_fee_cents + p.courier_payout_cents).toBe(p.total_cents);
    }
  });

  it('comissão usa arredondamento half-up', () => {
    expect(platformFee(1010, 1500)).toBe(152); // 151,5 → 152
    expect(platformFee(1003, 1500)).toBe(150); // 150,45 → 150
  });

  it('rejeita distância e configuração inválidas', () => {
    expect(() => calculatePrice(-1, DEFAULT_PRICING)).toThrow();
    expect(() => calculatePrice(1000, { ...DEFAULT_PRICING, platform_fee_bps: 20000 })).toThrow();
    expect(() => calculatePrice(1000, { ...DEFAULT_PRICING, base_fare_cents: 0 })).toThrow();
  });
});
