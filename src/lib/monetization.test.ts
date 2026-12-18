import { describe, expect, it } from 'vitest';
import {
  balanceWarning, centsToInput, effectiveRechargeStatus, feeCentsFor, isConfirmedStatus, isFailedStatus,
  parseMoneyToCents, parsePercentToBps, parseReturnParams, paymentWaitPhase, pctFromBps,
  quoteCustomRecharge, ridesForBalance, stripReturnParams, tierFor, validatePackageDraft,
  PAYMENT_POLL_TIMEOUT_MS, type RechargeTier,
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
    // Taxa embutida: paga 100, taxa 9,99 dentro, saldo 90,01.
    expect(small).toEqual({ amount_cents: 10000, credits_cents: 9001, fee_bps: 999, fee_cents: 999, total_cents: 10000 });
    expect(big.total_cents).toBe(big.credits_cents + big.fee_cents);
  });

  it('sem taxa ligada, saldo é o valor inteiro', () => {
    expect(quoteCustomRecharge(10000, tiers, false))
      .toEqual({ amount_cents: 10000, credits_cents: 10000, fee_bps: 0, fee_cents: 0, total_cents: 10000 });
  });

  it('tabela padrão embutida e corridas na tarifa de R$ 8', () => {
    const table: Array<[number, number, number, number]> = [
      // paga, taxa, saldo, corridas
      [5000, 500, 4500, 5], [10000, 900, 9100, 11], [25000, 2000, 23000, 28],
      [50000, 3500, 46500, 58], [100000, 6000, 94000, 117], [200000, 10000, 190000, 237],
    ];
    const std: RechargeTier[] = [
      { min_cents: 2000, max_cents: 9999, fee_bps: 1000 },
      { min_cents: 10000, max_cents: 24999, fee_bps: 900 },
      { min_cents: 25000, max_cents: 49999, fee_bps: 800 },
      { min_cents: 50000, max_cents: 99999, fee_bps: 700 },
      { min_cents: 100000, max_cents: 199999, fee_bps: 600 },
      { min_cents: 200000, max_cents: null, fee_bps: 500 },
    ];
    for (const [pay, fee, balance, rides] of table) {
      const q = quoteCustomRecharge(pay, std, true);
      expect(q).toMatchObject({ amount_cents: pay, fee_cents: fee, credits_cents: balance, total_cents: pay });
      expect(ridesForBalance(q.credits_cents, 800)).toBe(rides);
    }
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
  it('converte percentual digitado para bps', () => {
    expect(parsePercentToBps('7,5')).toBe(750);
    expect(parsePercentToBps('10')).toBe(1000);
    expect(parsePercentToBps('')).toBeNull();
    expect(parsePercentToBps('abc')).toBeNull();
  });
});

describe('validação do pacote de créditos (Admin › Planos)', () => {
  const ok = { name: 'GOLEVA PLUS', amountCents: 25000, feeBps: 800, otherActiveAmounts: [5000, 10000] };
  it('aceita pacote válido', () => {
    expect(validatePackageDraft(ok)).toBeNull();
    expect(validatePackageDraft({ ...ok, feeBps: 0 })).toBeNull();
    expect(validatePackageDraft({ ...ok, feeBps: 9999 })).toBeNull();
  });
  it('recusa nome vazio, valor zerado e taxa de 100% ou mais', () => {
    expect(validatePackageDraft({ ...ok, name: ' ' })).toMatch(/nome/);
    expect(validatePackageDraft({ ...ok, amountCents: 0 })).toMatch(/maior que zero/);
    expect(validatePackageDraft({ ...ok, amountCents: null })).toMatch(/maior que zero/);
    expect(validatePackageDraft({ ...ok, feeBps: 10000 })).toMatch(/menos de 100%/);
    expect(validatePackageDraft({ ...ok, feeBps: -1 })).toMatch(/menos de 100%/);
  });
  it('recusa valor duplicado entre pacotes ativos', () => {
    expect(validatePackageDraft({ ...ok, amountCents: 10000 })).toMatch(/já existe/i);
  });
});

describe('InfinitePay: status e tela de espera (polling)', () => {
  const t0 = 1_700_000_000_000;
  it('confirmed é o pago do contrato; paid/approved valem por compat', () => {
    expect(isConfirmedStatus('confirmed')).toBe(true);
    expect(isConfirmedStatus('paid')).toBe(true);
    expect(isConfirmedStatus('approved')).toBe(true);
    expect(isConfirmedStatus('pending')).toBe(false);
    expect(isConfirmedStatus(null)).toBe(false);
  });
  it('espera enquanto pendente e dentro do prazo', () => {
    expect(paymentWaitPhase({ status: 'pending', startedAt: t0, now: t0 + 4000 })).toBe('waiting');
    expect(paymentWaitPhase({
      status: 'pending', expiresAt: new Date(t0 + 3600_000).toISOString(),
      startedAt: t0, now: t0 + 60_000,
    })).toBe('waiting');
  });
  it('confirma, expira e falha param a espera', () => {
    expect(paymentWaitPhase({ status: 'confirmed', startedAt: t0, now: t0 })).toBe('confirmed');
    expect(paymentWaitPhase({ status: 'expired', startedAt: t0, now: t0 })).toBe('expired');
    expect(paymentWaitPhase({ status: 'cancelled', startedAt: t0, now: t0 })).toBe('failed');
    expect(isFailedStatus('refused')).toBe(true);
    expect(isFailedStatus('pending')).toBe(false);
  });
  it('link vencido sem confirmação vira expirado', () => {
    expect(paymentWaitPhase({
      status: 'pending', expiresAt: new Date(t0 - 1000).toISOString(),
      startedAt: t0, now: t0,
    })).toBe('expired');
  });
  it('timeout de ~10 min sem confirmação', () => {
    expect(paymentWaitPhase({ status: 'pending', startedAt: t0, now: t0 + PAYMENT_POLL_TIMEOUT_MS }))
      .toBe('timeout');
    // confirmado depois do timeout continua confirmado
    expect(paymentWaitPhase({
      status: 'confirmed', startedAt: t0, now: t0 + PAYMENT_POLL_TIMEOUT_MS + 1,
    })).toBe('confirmed');
  });
});

describe('InfinitePay: params de retorno do checkout', () => {
  it('lê order_nsu/transaction_nsu/slug/capture_method/receipt_url', () => {
    const p = parseReturnParams(
      '?order_nsu=abc&transaction_nsu=tx1&slug=inv-9&capture_method=pix&receipt_url=https%3A%2F%2Fx.y%2Fr');
    expect(p).toEqual({
      order_nsu: 'abc', transaction_nsu: 'tx1', slug: 'inv-9',
      capture_method: 'pix', receipt_url: 'https://x.y/r',
    });
  });
  it('sem order_nsu não é retorno; receipt não-https é descartado', () => {
    expect(parseReturnParams('?nova=1')).toBeNull();
    expect(parseReturnParams('')).toBeNull();
    expect(parseReturnParams('?order_nsu=a&receipt_url=javascript:alert(1)'))
      .toEqual({ order_nsu: 'a' });
  });
  it('limpa só os params de retorno e preserva o resto', () => {
    expect(stripReturnParams('?nova=1&order_nsu=a&slug=s&capture_method=pix')).toBe('?nova=1');
    expect(stripReturnParams('?order_nsu=a&transaction_nsu=t&receipt_url=https://x.y')).toBe('');
  });
});

describe('aviso de saldo do lojista', () => {
  it('campos do servidor mandam: bloqueado e baixo', () => {
    expect(balanceWarning({ availableCents: 500, canCallCouriers: false, estimatedRidesLeft: 0 }))
      .toEqual({ level: 'blocked', ridesLeft: 0 });
    expect(balanceWarning({
      availableCents: 6400, canCallCouriers: true, lowBalanceWarning: true, estimatedRidesLeft: 8,
    })).toEqual({ level: 'low', ridesLeft: 8 });
    expect(balanceWarning({
      availableCents: 6400, canCallCouriers: true, lowBalanceWarning: false, estimatedRidesLeft: 8,
    }).level).toBe('none');
  });
  it('sem campos novos, estima pela tarifa mínima (~10 entregas)', () => {
    expect(balanceWarning({ availableCents: 8000, baseFareCents: 800 }))
      .toEqual({ level: 'low', ridesLeft: 10 });
    expect(balanceWarning({ availableCents: 8800, baseFareCents: 800 }).level).toBe('none');
    expect(balanceWarning({ availableCents: 799, baseFareCents: 800 }).level).toBe('blocked');
    expect(balanceWarning({ availableCents: 0, baseFareCents: 800 }).level).toBe('blocked');
  });
  it('saldo desconhecido não inventa aviso nem bloqueio', () => {
    expect(balanceWarning({ availableCents: null })).toEqual({ level: 'none', ridesLeft: null });
    expect(balanceWarning({ availableCents: undefined, baseFareCents: 800 }).level).toBe('none');
  });
});

describe('histórico de recargas: status honesto, nada some', () => {
  const now = new Date('2026-12-15T22:55:00-04:00').getTime();
  it('pendente com link válido continua aguardando (visível e retomável)', () => {
    expect(effectiveRechargeStatus('pending', '2026-12-15T23:55:00-04:00', now)).toBe('pending');
    expect(effectiveRechargeStatus('pending', null, now)).toBe('pending');
  });
  it('pendente com link vencido vira Expirado, não desaparece', () => {
    expect(effectiveRechargeStatus('pending', '2026-12-15T21:55:00-04:00', now)).toBe('expired');
  });
  it('cancelada e paga passam como estão', () => {
    expect(effectiveRechargeStatus('cancelled', '2026-12-15T21:55:00-04:00', now)).toBe('cancelled');
    expect(effectiveRechargeStatus('confirmed', null, now)).toBe('confirmed');
  });
});
