// Nível de acesso Grátis/Pro + vencimento até 23:59 America/Cuiaba.
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DATABASE_URL ??= 'postgres://u:p@localhost:5432/db';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret-1234';

const { deriveSubscription, dueDayBlockAt, SUBSCRIPTION_BLOCK_MESSAGE } =
  await import('../dist/subscription.js');

const CFG = {
  model: 4, plan_name: 'GO Entregador', subscriptions_enabled: false,
  commission_enabled: false, recharge_fee_enabled: true, trial_enabled: true,
  trial_days: 30, coupons_enabled: true, bonuses_enabled: true,
  auto_renew_enabled: false, delinquency_block_enabled: true,
  subscription_price_cents: 9990, grace_days: 0, commission_bps: 0,
  custom_min_cents: 2000, custom_max_cents: null, version: 1,
  infinitepay_enabled: true, infinitepay_recharges_enabled: true,
  infinitepay_subscription_enabled: true,
};
const sub = (paidUntil) => ({
  courier_id: 'c1', plan_name: 'GO Entregador', price_cents: 9990,
  status: 'active', discount_bps: 0, trial_ends_at: null,
  paid_until: paidUntil, exempt_until: null, exempt_permanent: false,
  suspended_at: null, cancelled_at: null, trial_started_at: null,
  current_period_start: null, next_due_at: paidUntil,
});

test('Grátis recebe sempre, mesmo sem pagar e sem assinatura', () => {
  const d = deriveSubscription(null, CFG, new Date(), 'free');
  assert.equal(d.eligible, true);
  assert.equal(d.blocked, false);
  assert.equal(d.status, 'free');
});

test('Pro sem pagar não recebe chamados, com o aviso do dono', () => {
  const d = deriveSubscription(sub(null), CFG, new Date(), 'pro');
  assert.equal(d.eligible, false);
  assert.equal(d.blocked, true);
  assert.equal(d.block_message, 'Mensalidade vencida. Pague e volte a receber chamados.');
  assert.equal(SUBSCRIPTION_BLOCK_MESSAGE, d.block_message);
});

test('Pro vence dia 10: recebe 23:59 do dia 10 Cuiaba, bloqueia 00:00 do dia 11', () => {
  // paid_until dia 10/12 (qualquer hora); Cuiaba = UTC-4.
  const paidUntil = '2026-12-10T14:00:00.000Z'; // 10:00 Cuiaba
  assert.equal(dueDayBlockAt(new Date(paidUntil)).toISOString(), '2026-12-11T04:00:00.000Z');
  const at2359 = new Date('2026-12-11T03:59:59.000Z'); // 23:59:59 Cuiaba dia 10
  assert.equal(deriveSubscription(sub(paidUntil), CFG, at2359, 'pro').eligible, true);
  const at0000 = new Date('2026-12-11T04:00:00.000Z'); // 00:00 Cuiaba dia 11
  const d = deriveSubscription(sub(paidUntil), CFG, at0000, 'pro');
  assert.equal(d.eligible, false);
  assert.equal(d.status, 'expired');
  assert.equal(d.blocked, true);
});

test('Pro pagou: volta a receber na hora (período novo vigente)', () => {
  const now = new Date('2026-12-11T15:00:00.000Z');
  const d = deriveSubscription(sub('2027-01-11T15:00:00.000Z'), CFG, now, 'pro');
  assert.equal(d.eligible, true);
  assert.equal(d.blocked, false);
});
