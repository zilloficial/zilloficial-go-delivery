import { describe, expect, it } from 'vitest';
import {
  centsToInput, feeCentsFor, parseMoneyToCents, pctFromBps, quoteCustomRecharge, tierFor,
  type RechargeTier,
} from './monetization';

const tiers: RechargeTier[] = [
  { min_cents: 5000, max_cents: 19999, fee_bps: 999 },
  { min_cents: 20000, max_cents: 49999, fee_bps: 699 },
  { min_cents: 50000, max_cents: null, fee_bps: 499 },
];

describe('taxa de recarga por faixas', () => {
  it('escolhe a faixa pelos limites inclusivos', () => {
    expect(tierFor(tiers, 5000)?.fee_bps).toBe(999);
    expect(tierFor(tiers, 19999)?.fee_bps).toBe(999);
    expect(tierFor(tiers, 20000)?.fee_bps).toBe(699);
    expect(tierFor(tiers, 10_000_000)?.fee_bps).toBe(499);
    expect(tierFor(tiers, 4999)).toBeNull();
  });

  it('quanto maior a recarga, menor a taxa percentual', () => {
    const small = quoteCustomRecharge(10000, tiers, true);
    const big = quoteCustomRecharge(100000, tiers, true);
    expect(small.fee_bps).toBeGreaterThan(big.fee_bps);
    expect(small).toEqual({ credits_cents: 10000, fee_bps: 999, fee_cents: 999, total_cents: 10999 });
    expect(big.total_cents).toBe(big.credits_cents + big.fee_cents);
  });

  it('sem taxa ligada, total é só os créditos', () => {
    expect(quoteCustomRecharge(10000, tiers, false))
      .toEqual({ credits_cents: 10000, fee_bps: 0, fee_cents: 0, total_cents: 10000 });
  });

  it('arredonda a taxa em centavos', () => {
    expect(feeCentsFor(9990, 499)).toBe(499);
    expect(feeCentsFor(10000, 0)).toBe(0);
  });
});

describe('valores digitados', () => {
  it('converte texto pt-BR para centavos', () => {
    expect(parseMoneyToCents('99,90')).toBe(9990);
    expect(parseMoneyToCents('R$ 1.234,56')).toBe(123456);
    expect(parseMoneyToCents('50')).toBe(5000);
    expect(parseMoneyToCents('')).toBeNull();
    expect(parseMoneyToCents('abc')).toBeNull();
  });
  it('formata centavos para o campo e bps para percentual', () => {
    expect(centsToInput(9990)).toBe('99,90');
    expect(pctFromBps(999)).toBe('9,99%');
    expect(pctFromBps(500)).toBe('5%');
  });
});
