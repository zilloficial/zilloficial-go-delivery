// Segurança do dinheiro: cupom, mensalidade R$ 0/cancelada, valor do
// webhook, estorno empilhado e modo de teste. Db mockado (sem Postgres).
// Rode: npm run test:unit (dentro de server/).
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DATABASE_URL = 'postgres://teste:teste@127.0.0.1:5432/teste';
process.env.JWT_SECRET = 'k7f2m9x4q8w1z6v3n5b0p9s2d4g7h1j6';

const { prepareRecharge, confirmRecharge, failRecharge } = await import('../dist/recharge.js');
const { prepareSubscriptionPayment, refundSubscriptionPayment } = await import('../dist/subscription.js');
const { testPaymentsEnabled } = await import('../dist/monetization.js');
const { assertPaidAmount } = await import('../dist/routes/webhooks.js');

/** Db falso: rotas por trecho do SQL, na ordem; registra as chamadas. */
function mockDb(routes) {
  const calls = [];
  return {
    calls,
    async query(text, params = []) {
      calls.push({ text, params });
      for (const [needle, rows] of routes) {
        if (text.includes(needle)) {
          return { rows: typeof rows === 'function' ? rows(text, params) : rows };
        }
      }
      return { rows: [] };
    },
  };
}

const CFG = {
  model: 4, plan_name: 'GO Entregador', subscriptions_enabled: true,
  commission_enabled: false, recharge_fee_enabled: true, trial_enabled: true,
  trial_days: 30, coupons_enabled: true, bonuses_enabled: true,
  auto_renew_enabled: true, delinquency_block_enabled: true,
  subscription_price_cents: 9990, grace_days: 0, commission_bps: 0,
  custom_min_cents: 2000, custom_max_cents: null, version: 2,
};

test('webhook: valor pago menor que o esperado não confirma', () => {
  assert.throws(() => assertPaidAmount(100, 9990), (e) => e.code === 'payment_amount_mismatch');
  assert.doesNotThrow(() => assertPaidAmount(9990, 9990));
  assert.doesNotThrow(() => assertPaidAmount(10000, 9990));
  assert.throws(() => assertPaidAmount(null, 9990), (e) => e.code === 'payment_amount_mismatch');
});

test('pagamentos de teste nunca em produção', () => {
  process.env.GO_TEST_PAYMENTS = '1';
  process.env.ASAAS_ENVIRONMENT = 'production';
  assert.equal(testPaymentsEnabled(), false);
  process.env.ASAAS_ENVIRONMENT = 'sandbox';
  assert.equal(testPaymentsEnabled(), false, 'sem GO_ENV explícito não liga');
  process.env.GO_ENV = 'test';
  assert.equal(testPaymentsEnabled(), true);
  delete process.env.GO_TEST_PAYMENTS;
  assert.equal(testPaymentsEnabled(), false);
});

function rechargeDb(reserveRows) {
  // Recarga/assinatura cobram via InfinitePay ou modo de teste local:
  // sem nenhum dos dois, prepare responde 503 (não cai p/ outro gateway).
  process.env.GO_TEST_PAYMENTS = '1';
  process.env.ASAAS_ENVIRONMENT = 'sandbox';
  process.env.GO_ENV = 'test';
  return mockDb([
    ['from public.merchants where id', [{ trade_name: 'Loja', cnpj: null, asaas_customer_id: 'cus_1' }]],
    ['from public.profiles where id', [{ full_name: 'Lojista', cpf: null, email: null, phone: null }]],
    ['merchant_recharges where idempotency_key', []],
    ['from public.monetization_config', [CFG]],
    ['merchant_fee_overrides', []],
    ['from public.recharge_tiers', [{ min_cents: 2000, max_cents: null, fee_bps: 1000 }]],
    ['from public.monetization_coupons', [{ id: 'c1', code: 'GO10', discount_bps: 1000 }]],
    ['update public.monetization_coupons', reserveRows],
    ['insert into public.merchant_recharges', [{ id: 'rec-1' }]],
  ]);
}

test('cupom: uso é reservado na criação; esgotado recusa sem criar recarga', async () => {
  const db = rechargeDb([]);
  await assert.rejects(
    prepareRecharge(db, 'm1', 'pix', { amount_cents: 10000, coupon_code: 'GO10' }),
    (e) => e.code === 'coupon_invalid');
  assert.equal(db.calls.some((c) => c.text.includes('insert into public.merchant_recharges')), false);
});

test('cupom: reserva atômica antes do insert, com marca no metadata', async () => {
  const db = rechargeDb([{ id: 'c1' }]);
  const prepared = await prepareRecharge(db, 'm1', 'pix', { amount_cents: 10000, coupon_code: 'GO10' });
  assert.equal(prepared.recharge_id, 'rec-1');
  const reserveIdx = db.calls.findIndex((c) => c.text.includes('update public.monetization_coupons'));
  const insertIdx = db.calls.findIndex((c) => c.text.includes('insert into public.merchant_recharges'));
  assert.ok(reserveIdx >= 0 && reserveIdx < insertIdx);
  assert.match(db.calls[reserveIdx].text, /used_count < max_uses/);
  assert.deepEqual(JSON.parse(db.calls[insertIdx].params.at(-1)), { coupon_reserved: true });
});

test('cupom: falha libera a reserva; recarga antiga sem marca não libera', async () => {
  const reserved = mockDb([
    ['update public.merchant_recharges', [{ coupon_code: 'GO10', metadata: { coupon_reserved: true } }]],
  ]);
  await failRecharge(reserved, 'rec-1', 'failed', 'x');
  assert.equal(reserved.calls.filter((c) => c.text.includes('update public.monetization_coupons')).length, 1);

  const legacy = mockDb([
    ['update public.merchant_recharges', [{ coupon_code: 'GO10', metadata: {} }]],
  ]);
  await failRecharge(legacy, 'rec-1', 'failed', 'x');
  assert.equal(legacy.calls.filter((c) => c.text.includes('update public.monetization_coupons')).length, 0);
});

test('cupom: confirmação não conta de novo quem já reservou', async () => {
  const base = {
    id: 'rec-1', merchant_id: 'm1', status: 'pending', credits_cents: 9190,
    fee_cents: 810, fee_bps: 1000, discount_cents: 810, package_name: null, coupon_code: 'GO10',
    gateway_fee_cents: 0,
  };
  for (const [metadata, expected] of [[{ coupon_reserved: true }, 0], [{}, 1]]) {
    const db = mockDb([
      ['from public.merchant_recharges where id', [{ ...base, metadata }]],
      ['from public.merchant_credit_wallets', [{ balance_cents: 0 }]],
    ]);
    await confirmRecharge(db, 'rec-1');
    assert.equal(
      db.calls.filter((c) => c.text.includes('update public.monetization_coupons')).length,
      expected, JSON.stringify(metadata));
  }
});

function subscriptionDb(sub, cfg = CFG) {
  return mockDb([
    ['from public.monetization_config', [cfg]],
    ['from public.couriers where id', [{ approval_status: 'approved', asaas_customer_id: null, access_level: 'pro' }]],
    ['ensure_courier_subscription', [{}]],
    ['from public.courier_subscriptions', [sub]],
    ['subscription_payments where idempotency_key', []],
    ['from public.profiles where id', [{ full_name: 'Motoboy', cpf: null, email: null, phone: null }]],
  ]);
}

const SUB = {
  courier_id: 'c1', plan_name: 'GO Entregador', price_cents: 9990, status: 'active',
  started_at: null, current_period_start: null, current_period_end: null,
  trial_started_at: null, trial_ends_at: null, paid_until: null, next_due_at: null,
  auto_renew: false, cancelled_at: null, exempt_until: null, exempt_permanent: false,
  suspended_at: null, discount_bps: 0, trial_used: true, last_payment_at: null,
  provider_subscription_id: null,
};

test('assinatura cancelada pelo admin não se reativa pagando', async () => {
  const db = subscriptionDb({ ...SUB, status: 'cancelled', cancelled_at: new Date().toISOString() });
  await assert.rejects(
    prepareSubscriptionPayment(db, 'c1', 'pix', {}),
    (e) => e.code === 'subscription_cancelled');
});

test('mensalidade R$ 0 não empilha meses grátis', async () => {
  const paidUntil = new Date(Date.now() + 20 * 86400_000).toISOString();
  const db = subscriptionDb(
    { ...SUB, price_cents: 0, paid_until: paidUntil, current_period_end: paidUntil },
    { ...CFG, subscription_price_cents: 0 });
  await assert.rejects(
    prepareSubscriptionPayment(db, 'c1', 'pix', {}),
    (e) => e.code === 'subscription_already_active');
  assert.equal(db.calls.some((c) => c.text.includes('insert into public.subscription_payments')), false);
});

test('estorno de mensalidade empilhada encurta o paid_until', async () => {
  const pay = {
    id: 'p1', courier_id: 'c1', status: 'confirmed', amount_cents: 9990,
    period_start: '2026-01-01T00:00:00.000Z', period_end: '2026-02-01T00:00:00.000Z',
  };
  const sub = { ...SUB, paid_until: '2026-03-01T00:00:00.000Z' };
  const db = mockDb([
    ['from public.subscription_payments where id', [pay]],
    ['from public.monetization_config', [CFG]],
    ['from public.courier_subscriptions', [sub]],
    ['period_start, period_end from public.subscription_payments', [
      { status: 'refunded', period_start: '2026-01-01T00:00:00.000Z', period_end: '2026-02-01T00:00:00.000Z' },
      { status: 'confirmed', period_start: '2026-02-01T00:00:00.000Z', period_end: '2026-03-01T00:00:00.000Z' }]],
  ]);
  await refundSubscriptionPayment(db, 'p1', 'refunded');
  const update = db.calls.find((c) => c.text.includes('set paid_until'));
  assert.ok(update, 'paid_until atualizado');
  // Recomputo: âncora 01/jan + duração do mês restante (28 dias) = 29/jan,
  // sem depender da ordem dos estornos.
  assert.equal(update.params[1], '2026-01-29T00:00:00.000Z');
});
