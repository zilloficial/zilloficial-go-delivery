// Woovi fluxo completo: subconta, recarga, crédito pós-entrega e saque
// (semanal + botão do motoboy, mínimo R$ 150, taxa R$ 1 descontada).
// Fetch e Db mockados — sem rede, sem Postgres, sem chave real.
// Rode: npm run test:unit (dentro de server/).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DATABASE_URL = 'postgres://teste:teste@localhost:5432/teste';
process.env.JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';
process.env.WOOVI_ENABLED = 'true';
process.env.WOOVI_APP_ID = 'app-id-de-teste';
delete process.env.GO_TEST_PAYMENTS;

const woovi = await import('../dist/woovi.js');
const { assertCanCharge } = await import('../dist/monetization.js');
const { closeDueCycles, confirmManualPayout, payoutPeriodDay } = await import('../dist/payouts.js');

const COURIER = '11111111-1111-4111-8111-111111111111';
const DELIVERY = '22222222-2222-4222-8222-222222222222';
const PAYOUT = '33333333-3333-4333-8333-333333333333';
const WITHDRAWAL = '44444444-4444-4444-8444-444444444444';
const CPF = '12345678909';

const CFG_ROW = {
  model: 4, plan_name: 'GO', subscriptions_enabled: true,
  commission_enabled: false, recharge_fee_enabled: true, trial_enabled: true,
  trial_days: 30, coupons_enabled: true, bonuses_enabled: true,
  auto_renew_enabled: true, delinquency_block_enabled: true,
  subscription_price_cents: 9990, grace_days: 0, commission_bps: 0,
  custom_min_cents: 2000, custom_max_cents: null,
  infinitepay_enabled: true, infinitepay_recharges_enabled: true,
  infinitepay_subscription_enabled: true, payout_close_weekday: 1,
  recharge_provider: 'woovi', woovi_withdraw_mode: 'both',
  woovi_withdraw_fee_policy: 'courier', woovi_withdraw_fee_cents: 100,
  woovi_withdraw_min_cents: 15000, version: 9,
};
const cfgRoute = ['from public.monetization_config', [CFG_ROW]];

function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, init, body });
    const out = handler(url, body, init) ?? {};
    if (out.throw) throw new Error('rede fora');
    const { status = 200, data = {} } = out;
    return {
      ok: status >= 200 && status < 300, status,
      text: async () => JSON.stringify(data),
    };
  };
  return calls;
}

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
const runTxFor = (db) => async (fn) => fn(db);
const updates = (db, table) => db.calls.filter((c) => c.text.includes(`update public.${table}`));

// ---------------------------------------------------------------- flag
test('flag desligada: nenhuma chamada à Woovi', async () => {
  process.env.WOOVI_ENABLED = 'false';
  const calls = mockFetch(() => ({ data: {} }));
  const db = mockDb([cfgRoute]);
  assert.equal((await woovi.processWooviSubaccounts({}, runTxFor(db))).enabled, false);
  assert.equal((await woovi.processWooviCredits({}, runTxFor(db))).enabled, false);
  assert.equal((await woovi.processWooviWithdrawals({}, runTxFor(db))).enabled, false);
  assert.equal(calls.length, 0);
  process.env.WOOVI_ENABLED = 'true';
});

// ------------------------------------------------------------ subconta
const subaccountDb = (candidate) => mockDb([
  ['status = \'pendente\', next_attempt_at = now()', []],
  ['s.status = any', [candidate]],
  ['set status = \'processando\', pix_key', [{ attempts: 1 }]],
  ['set status = $2, last_error', []],
]);
const CANDIDATE = {
  courier_id: COURIER, full_name: 'Motoboy Teste', approval_status: 'approved',
  pix_key: CPF, sub_status: 'pendente', sub_pix_key: CPF, attempts: 0,
};

test('subconta: cria via API com AppID cru, CPF e nome GO Delivery', async () => {
  const calls = mockFetch((url) => url.endsWith('/api/v1/subaccount')
    && calls.length === 0
    ? { status: 400, data: { error: 'Não foram encontradas subcontas para esta empresa' } }
    : { data: { subAccount: { name: 'GO Delivery - Motoboy Teste', pixKey: CPF } } });
  const db = subaccountDb(CANDIDATE);
  const result = await woovi.processWooviSubaccounts({}, runTxFor(db));
  assert.equal(result.created, 1);
  const post = calls.find((c) => c.init.method === 'POST');
  assert.equal(post.init.headers.Authorization, 'app-id-de-teste');
  assert.ok(!post.init.headers.Authorization.startsWith('Bearer'));
  assert.match(post.init.headers['User-Agent'], /GO-Delivery/);
  assert.deepEqual(post.body, {
    name: 'GO Delivery - Motoboy Teste', pixKey: CPF, pixKeyType: 'CPF',
  });
  assert.ok(updates(db, 'courier_woovi_subaccounts')
    .some((c) => c.params[1] === 'ativa'));
});

test('subconta: já existe na lista vincula sem POST duplicado', async () => {
  const calls = mockFetch(() => ({ data: { subaccounts: [{ pixKey: CPF }] } }));
  const db = subaccountDb(CANDIDATE);
  const result = await woovi.processWooviSubaccounts({}, runTxFor(db));
  assert.equal(result.linked, 1);
  assert.equal(calls.filter((c) => c.init.method === 'POST').length, 0);
});

test('subconta: chave inválida marca erro sem travar; rede fica pendente', async () => {
  let n = 0;
  mockFetch(() => (++n === 1
    ? { status: 400, data: { error: 'Não foram encontradas subcontas para esta empresa' } }
    : { status: 400, data: { error: 'Chave Pix inválida' } }));
  let db = subaccountDb(CANDIDATE);
  let result = await woovi.processWooviSubaccounts({}, runTxFor(db));
  assert.equal(result.errors, 1);
  assert.ok(updates(db, 'courier_woovi_subaccounts').some((c) => c.params[1] === 'erro'));

  mockFetch(() => ({ throw: true }));
  db = subaccountDb(CANDIDATE);
  result = await woovi.processWooviSubaccounts({}, runTxFor(db));
  assert.equal(result.pending, 1);
  const retry = updates(db, 'courier_woovi_subaccounts')
    .find((c) => c.params[1] === 'pendente' && c.params[3]);
  assert.ok(retry, 'retry com backoff gravado');
});

test('backfill idempotente: quem já está ativa não é chamado', async () => {
  const calls = mockFetch(() => ({ data: {} }));
  const db = mockDb([
    ['limit 2000', [{ courier_id: COURIER }]],
    ['left join public.courier_woovi_subaccounts s on s.courier_id = c.id\n    where c.id',
      [{ ...CANDIDATE, sub_status: 'ativa' }]],
    ['status = \'pendente\', next_attempt_at = now()', []],
    ['s.status = any', []],
  ]);
  const result = await woovi.backfillWooviSubaccounts(runTxFor(db));
  assert.equal(result.eligible, 1);
  assert.equal(result.attempted, 0);
  assert.equal(calls.length, 0);
});

// ------------------------------------------------------------- recarga
test('recarga Woovi: cobrança Pix com correlationID, QR e copia-e-cola', async () => {
  const calls = mockFetch(() => ({
    data: {
      charge: {
        correlationID: 'rec-1', value: 10000, status: 'ACTIVE',
        brCode: '000201copiaecola', qrCodeImage: 'data:image/png;base64,abc',
        paymentLinkUrl: 'https://woovi.com/pay/rec-1',
        expiresDate: '2026-12-16T20:00:00.000Z',
      },
    },
  }));
  const charge = await woovi.createWooviCharge({
    correlationId: 'rec-1', amountCents: 10000, comment: 'GO Delivery - créditos',
    customer: { name: 'Loja Teste', taxId: '12.345.678/0001-90', email: 'loja@teste.com', phone: '66999990000' },
  });
  assert.equal(charge.br_code, '000201copiaecola');
  assert.equal(calls[0].url, 'https://api.woovi.com/api/v1/charge');
  assert.equal(calls[0].body.correlationID, 'rec-1');
  assert.equal(calls[0].body.value, 10000);
  assert.equal(calls[0].body.customer.taxID, '12345678000190');
  assert.equal(calls[0].body.splits, undefined, 'sem split na recarga');
});

test('provedor: recarga Woovi só com flag+chave; mensalidade segue InfinitePay', () => {
  process.env.INFINITEPAY_HANDLE = 'handle-teste';
  process.env.INFINITEPAY_API_KEY = 'chave-teste';
  const cfg = { ...CFG_ROW };
  assert.equal(assertCanCharge(cfg, 'recharge'), 'woovi');
  assert.equal(assertCanCharge(cfg, 'subscription'), 'infinitepay');
  process.env.WOOVI_ENABLED = 'false';
  assert.throws(() => assertCanCharge(cfg, 'recharge'),
    (e) => e.code === 'payments_disabled');
  process.env.WOOVI_ENABLED = 'true';
  delete process.env.INFINITEPAY_HANDLE;
  delete process.env.INFINITEPAY_API_KEY;
});

test('webhook: assinatura RSA sobre o corpo cru', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  process.env.WOOVI_WEBHOOK_PUBLIC_KEY_BASE64 = Buffer.from(pem).toString('base64');
  const raw = JSON.stringify({ event: 'OPENPIX:CHARGE_COMPLETED' });
  const signer = crypto.createSign('sha256');
  signer.write(raw); signer.end();
  const signature = signer.sign(privateKey, 'base64');
  assert.equal(woovi.verifyWooviWebhookSignature(raw, signature), true);
  assert.equal(woovi.verifyWooviWebhookSignature(`${raw} `, signature), false);
  assert.equal(woovi.verifyWooviWebhookSignature(raw, null), false);
  delete process.env.WOOVI_WEBHOOK_PUBLIC_KEY_BASE64;
});

// ------------------------------------------------------ crédito entrega
test('enqueue: entregue e devolvida creditam; cancelada não', async () => {
  for (const [status, expected] of [['delivered', true], ['returned', true], ['cancelled', false]]) {
    const db = mockDb([
      cfgRoute,
      ['from public.deliveries where id', [{
        courier_id: COURIER, status, courier_payout_cents: 1200,
      }]],
      ['left join public.courier_woovi_subaccounts', [{ ...CANDIDATE, sub_status: 'ativa' }]],
      ['insert into public.woovi_delivery_credits', [{ delivery_id: DELIVERY }]],
    ]);
    assert.equal(await woovi.maybeEnqueueWooviCredit(db, DELIVERY), expected, status);
  }
});

const creditDb = (credit) => mockDb([
  ['status = \'pendente\', next_attempt_at = now()', []],
  ['from public.woovi_delivery_credits c', [credit]],
  ['set status = \'processando\', attempts', [{ attempts: credit.attempts + 1 }]],
  ['set status = $2, last_error', []],
]);
const CREDIT = {
  delivery_id: DELIVERY, courier_id: COURIER, amount_cents: 1200,
  gross_amount_cents: 1200, status: 'pendente',
  description: `GO entrega ${DELIVERY}`, attempts: 0,
  pix_key: CPF, sub_status: 'ativa',
};

test('crédito pós-entrega: 100% do frete uma vez, description única', async () => {
  const calls = mockFetch(() => ({ data: { pixKey: CPF, value: 1200, success: 'ok' } }));
  const db = creditDb(CREDIT);
  const result = await woovi.processWooviCredits({}, runTxFor(db));
  assert.equal(result.done, 1);
  assert.equal(calls[0].url, `https://api.woovi.com/api/v1/subaccount/${CPF}/credit`);
  assert.deepEqual(calls[0].body, { value: 1200, description: `GO entrega ${DELIVERY}` });
});

test('crédito: saldo insuficiente fica pendente sem travar a entrega', async () => {
  mockFetch(() => ({ status: 400, data: { error: 'Saldo insuficiente' } }));
  const db = creditDb(CREDIT);
  const result = await woovi.processWooviCredits({}, runTxFor(db));
  assert.equal(result.pending, 1);
  assert.ok(updates(db, 'woovi_delivery_credits')
    .some((c) => c.params[1] === 'pendente' && c.params[3]));
});

test('crédito: retry confere extrato e não duplica', async () => {
  const calls = mockFetch((url) => url.includes('/statement')
    ? { data: { transactions: [{ description: `GO entrega ${DELIVERY}`, value: 1200 }] } }
    : { data: {} });
  const db = creditDb({ ...CREDIT, attempts: 1 });
  const result = await woovi.processWooviCredits({}, runTxFor(db));
  assert.equal(result.done, 1);
  assert.equal(calls.filter((c) => c.url.includes('/credit')).length, 0);
});

// ---------------------------------------------------------------- saque
test('taxa: desconta R$ 1 em todo saque; plataforma e um-grátis configuráveis', () => {
  const base = { woovi_withdraw_fee_cents: 100 };
  assert.deepEqual(
    woovi.wooviWithdrawFee({ ...base, woovi_withdraw_fee_policy: 'courier' }, 15000, 0),
    { fee_cents: 100, send_cents: 14900, payer: 'courier' });
  assert.deepEqual(
    woovi.wooviWithdrawFee({ ...base, woovi_withdraw_fee_policy: 'platform' }, 15000, 3),
    { fee_cents: 100, send_cents: 15000, payer: 'platform' });
  assert.equal(woovi.wooviWithdrawFee(
    { ...base, woovi_withdraw_fee_policy: 'one_free_weekly' }, 15000, 0).send_cents, 15000);
  assert.equal(woovi.wooviWithdrawFee(
    { ...base, woovi_withdraw_fee_policy: 'one_free_weekly' }, 15000, 1).send_cents, 14900);
});

const withdrawDb = (withdrawal) => mockDb([
  cfgRoute,
  ['update public.woovi_withdrawals\n          set status = \'pendente\'', []],
  ['insert into public.woovi_withdrawals', []],
  ['from public.woovi_withdrawals w', [withdrawal]],
  ['set status = \'processando\', attempts', [{ attempts: 1 }]],
  ["set status = 'pago'", [{ id: WITHDRAWAL }]],
  ['select count(*)::int as n from public.woovi_withdrawals', [{ n: 1 }]],
  ['select available_cents from public.wallets', [{ available_cents: 50000 }]],
]);
const WITHDRAWAL_ROW = {
  id: WITHDRAWAL, kind: 'weekly', payout_id: PAYOUT, courier_id: COURIER,
  amount_cents: 20000, correlation_id: `go-woovi-saque-${PAYOUT}`,
  status: 'pendente', attempts: 0, pix_key: CPF, sub_status: 'ativa',
};

test('saque semanal: saca bruto−R$1, debita a taxa de volta, baixa carteira', async () => {
  const calls = mockFetch(() => ({
    data: { transaction: { status: 'CREATED', value: 19900, correlationID: WITHDRAWAL_ROW.correlation_id } },
  }));
  const db = withdrawDb(WITHDRAWAL_ROW);
  const result = await woovi.processWooviWithdrawals({}, runTxFor(db));
  assert.equal(result.done, 1);
  const withdraw = calls.find((c) => c.url.includes('/withdraw'));
  assert.deepEqual(withdraw.body, {
    value: 19900, correlationID: WITHDRAWAL_ROW.correlation_id,
  });
  const debit = calls.find((c) => c.url.includes('/debit'));
  assert.equal(debit.body.value, 100, 'taxa volta da subconta p/ conta principal');
  assert.ok(db.calls.some((c) => c.text.includes('available_cents = available_cents - $2')
    && c.params[1] === 20000), 'carteira baixa o bruto');
  assert.ok(db.calls.some((c) => c.text.includes("set status = 'pago'")));
});

test('saque do motoboy: mínimo R$ 150, parcial deixa resto, acima do saldo recusa', async () => {
  const makeDb = (available) => mockDb([
    cfgRoute,
    ['status in (\'pendente\', \'processando\')\n        order by created_at limit 1', []],
    ['from public.courier_woovi_subaccounts where courier_id', [{ status: 'ativa' }]],
    ['coalesce(sum(amount_cents), 0)::bigint as total', [{ total: available }]],
    ['select count(*)::int as n from public.woovi_withdrawals', [{ n: 0 }]],
    ['insert into public.woovi_withdrawals', [{ id: WITHDRAWAL }]],
    ['from public.woovi_delivery_credits\n      where courier_id = $1 and status = \'creditado\'',
      [{ delivery_id: DELIVERY, amount_cents: available }]],
  ]);
  // R$ 149,99 bloqueia; resto de R$ 50 após parcial também bloqueia.
  await assert.rejects(
    woovi.requestCourierWithdraw(COURIER, {}, runTxFor(makeDb(14999))),
    (e) => e.code === 'below_minimum');
  await assert.rejects(
    woovi.requestCourierWithdraw(COURIER, {}, runTxFor(makeDb(5000))),
    (e) => e.code === 'below_minimum');
  // Acima do saldo recusa no servidor.
  await assert.rejects(
    woovi.requestCourierWithdraw(COURIER, { amountCents: 20001 }, runTxFor(makeDb(20000))),
    (e) => e.code === 'above_balance');
  // Parcial: saldo R$ 200, saca R$ 150, restam R$ 50.
  const db = makeDb(20000);
  const partial = await woovi.requestCourierWithdraw(
    COURIER, { amountCents: 15000 }, runTxFor(db));
  assert.equal(partial.amount_cents, 15000);
  const allocUpdate = updates(db, 'woovi_delivery_credits')
    .find((c) => c.text.includes('set amount_cents = $2'));
  assert.equal(allocUpdate.params[1], 5000, 'restam R$ 50 disponíveis');
  // Sacar tudo zera.
  const dbAll = makeDb(20000);
  const all = await woovi.requestCourierWithdraw(COURIER, {}, runTxFor(dbAll));
  assert.equal(all.amount_cents, 20000);
  assert.equal(updates(dbAll, 'woovi_delivery_credits')
    .find((c) => c.text.includes('set amount_cents = $2')).params[1], 0);
});

test('saque do motoboy: duplo toque devolve o saque já ativo', async () => {
  const db = mockDb([
    cfgRoute,
    ['status in (\'pendente\', \'processando\')\n        order by created_at limit 1',
      [{ id: WITHDRAWAL, amount_cents: 15000, status: 'processando' }]],
  ]);
  const result = await woovi.requestCourierWithdraw(COURIER, {}, runTxFor(db));
  assert.equal(result.already_active, true);
  assert.equal(result.withdrawal_id, WITHDRAWAL);
});

// ------------------------------------------------- fechamento e manual
test('fechamento: abaixo de R$ 150 acumula; acima congela parte Woovi', async () => {
  const makeDb = (creditsCents) => mockDb([
    cfgRoute,
    ['select courier_id from public.wallets', [{ courier_id: COURIER }]],
    ['select available_cents from public.wallets', [{ available_cents: creditsCents }]],
    ['as unpaid_cents', [{ unpaid_cents: creditsCents, frozen_cents: 0, last_cycle_end: null }]],
    ['as n from public.financial_transactions', [{ n: 10 }]],
    ['select pix_key, pix_key_type from public.couriers', [{ pix_key: CPF, pix_key_type: 'cpf' }]],
    ['from public.woovi_delivery_credits',
      [{ delivery_id: DELIVERY, amount_cents: creditsCents }]],
    ['insert into public.payouts', [{ id: PAYOUT }]],
  ]);
  const below = makeDb(14999);
  assert.equal((await closeDueCycles(below)).length, 0, 'não saca nem cai no manual');
  assert.ok(!below.calls.some((c) => c.text.includes('insert into public.payouts')));

  const above = makeDb(20000);
  const closed = await closeDueCycles(above);
  assert.equal(closed.length, 1);
  const insert = above.calls.find((c) => c.text.includes('insert into public.payouts'));
  assert.equal(insert.params[9], 'woovi_subaccount');
  assert.equal(insert.params[10], 20000);
});

test('confirmar manual em ciclo misto baixa só a parte manual', async () => {
  const db = mockDb([
    ['select * from public.payouts where id', [{
      id: PAYOUT, courier_id: COURIER, amount_cents: 25000, status: 'scheduled',
      method: 'misto', provider_transfer_id: null, pix_key_snapshot: `cpf:${CPF}`,
      woovi_amount_cents: 20000, manual_confirmed_at: null,
    }]],
    ['select available_cents from public.wallets', [{ available_cents: 25000 }]],
  ]);
  const result = await confirmManualPayout(db, PAYOUT, COURIER);
  assert.equal(result.manual_amount_cents, 5000);
  assert.equal(result.woovi_amount_cents, 20000);
  assert.ok(db.calls.some((c) => c.text.includes('available_cents = available_cents - $2')
    && c.params[1] === 5000));
  // NÃO fecha o ciclo: grava manual_confirmed_at e mantém scheduled
  // para a parte Woovi sacar; nada de status='done' aqui.
  const upd = updates(db, 'payouts')[0];
  assert.match(upd.text, /manual_confirmed_at = now\(\)/);
  assert.ok(!upd.text.includes("status = 'done'"), 'ciclo misto não vira done');
  assert.match(upd.text, /status = 'scheduled'/);
  // Confirmar de novo: already_confirmed, sem debitar outra vez.
  const db2 = mockDb([
    ['select * from public.payouts where id', [{
      id: PAYOUT, courier_id: COURIER, amount_cents: 25000, status: 'scheduled',
      method: 'misto', provider_transfer_id: null, pix_key_snapshot: `cpf:${CPF}`,
      woovi_amount_cents: 20000, manual_confirmed_at: '2026-12-16T17:39:00.000Z',
    }]],
    ['select available_cents from public.wallets', [{ available_cents: 20000 }]],
  ]);
  const again = await confirmManualPayout(db2, PAYOUT, COURIER);
  assert.equal(again.already_confirmed, true);
  assert.equal(updates(db2, 'wallets').length, 0);
});

test('confirmar manual sem parte Woovi fecha como done (comportamento atual)', async () => {
  const db = mockDb([
    ['select * from public.payouts where id', [{
      id: PAYOUT, courier_id: COURIER, amount_cents: 4080, status: 'scheduled',
      method: 'manual_pix', provider_transfer_id: null, pix_key_snapshot: `cpf:${CPF}`,
      woovi_amount_cents: 0, manual_confirmed_at: null,
    }]],
    ['select available_cents from public.wallets', [{ available_cents: 4080 }]],
  ]);
  const result = await confirmManualPayout(db, PAYOUT, COURIER);
  assert.equal(result.manual_amount_cents, 4080);
  assert.match(updates(db, 'payouts')[0].text, /status = 'done'/);
});

test('subconta em erro: worker não retenta; botão do Admin retenta', async () => {
  const calls = mockFetch(() => ({ data: { subaccounts: [{ pixKey: CPF }] } }));
  // Worker: candidatos só 'pendente' — a query nem pede 'erro'.
  const dbWorker = mockDb([
    ['status = \'pendente\', next_attempt_at = now()', []],
    ['s.status = any', []],
  ]);
  const worker = await woovi.processWooviSubaccounts({}, runTxFor(dbWorker));
  assert.equal(worker.attempted, 0);
  const candQuery = dbWorker.calls.find((c) => c.text.includes('s.status = any'));
  assert.deepEqual(candQuery.params[0], ['pendente']);
  assert.equal(calls.length, 0, 'nenhuma chamada à Woovi pelo worker');
  // Admin (includeReview): pega erro/revisão e vincula.
  const dbAdmin = subaccountDb({ ...CANDIDATE, sub_status: 'erro' });
  const admin = await woovi.processWooviSubaccounts(
    { includeReview: true }, runTxFor(dbAdmin));
  assert.equal(admin.linked, 1);
  const adminQuery = dbAdmin.calls.find((c) => c.text.includes('s.status = any'));
  assert.deepEqual(adminQuery.params[0], ['pendente', 'erro', 'revisao']);
});

test('admin view: erro da subconta com nome e motivo, sem CPF', async () => {
  const db = mockDb([
    cfgRoute,
    ['as eligible', [{
      eligible: 1, ativa: 0, pendente: 0, erro: 1, revisao: 0, sem_subconta: 0,
    }]],
    ['as creditos_pendentes', [{
      creditos_pendentes: 0, creditos_erro: 0, creditos_pendentes_cents: 0,
      saques_pendentes: 0, saques_erro: 0, saques_ciclo_cents: 0, divida_cents: 0,
    }]],
    ['from public.courier_woovi_subaccounts s', [{
      courier_name: 'Motoboy Teste GO', status: 'erro',
      last_error: `Chave Pix inválida ${CPF}`,
      updated_at: '2026-12-16T17:39:00.000Z',
    }]],
    ['from public.woovi_withdrawals w', []],
  ]);
  const view = await woovi.wooviAdminView(db);
  assert.equal(view.subcontas_erro.length, 1);
  assert.equal(view.subcontas_erro[0].courier_name, 'Motoboy Teste GO');
  assert.match(view.subcontas_erro[0].last_error, /Chave Pix inválida/);
  assert.ok(!JSON.stringify(view).includes(CPF), 'CPF nunca exposto');
});

test('saque semanal: abaixo do mínimo atual acumula, não cria saque', async () => {
  const db = mockDb([
    cfgRoute,
    ['from public.payouts p', (text, params) => {
      // A query filtra pelo mínimo atual (R$ 150): parte de R$ 100
      // nem volta como candidata.
      assert.match(text, /woovi_amount_cents >= \$1/);
      assert.equal(params[0], 15000);
      return [];
    }],
  ]);
  assert.equal(await woovi.ensureWeeklyWithdrawals(db), 0);
  assert.ok(!db.calls.some((c) => c.text.includes('insert into public.woovi_withdrawals')));
  // Acima do mínimo cria normalmente.
  const db2 = mockDb([
    cfgRoute,
    ['from public.payouts p', [{ id: PAYOUT, courier_id: COURIER, woovi_amount_cents: 20000 }]],
    ['insert into public.woovi_withdrawals', [{ id: WITHDRAWAL }]],
  ]);
  assert.equal(await woovi.ensureWeeklyWithdrawals(db2), 1);
});

test('rótulo do ciclo: data do Postgres vira YYYY-MM-DD, sem undefined', () => {
  assert.equal(payoutPeriodDay('2026-12-09'), '2026-12-09');
  assert.equal(payoutPeriodDay(new Date(2026, 11, 9)), '2026-12-09');
  assert.equal(payoutPeriodDay(new Date(2026, 11, 15)), '2026-12-15');
  assert.equal(payoutPeriodDay('2026-12-09T04:00:00.000Z'), '2026-12-09');
});

// ------------------------------------------------------------ privacidade
test('privacidade: lojista não vê CPF/subconta; views sem segredo', async () => {
  const merchant = readFileSync(new URL('../src/routes/merchant.ts', import.meta.url), 'utf8');
  assert.ok(!/woovi|courier_woovi|subaccount/i.test(merchant));
  const db = mockDb([
    cfgRoute,
    ['as eligible', [{
      eligible: 1, ativa: 1, pendente: 0, erro: 0, revisao: 0, sem_subconta: 0,
    }]],
    ['as creditos_pendentes', [{
      creditos_pendentes: 0, creditos_erro: 0, creditos_pendentes_cents: 0,
      saques_pendentes: 0, saques_erro: 0, saques_ciclo_cents: 0, divida_cents: 0,
    }]],
    ['from public.woovi_withdrawals w', []],
  ]);
  const view = await woovi.wooviAdminView(db);
  const text = JSON.stringify(view);
  assert.ok(!text.includes('app-id-de-teste'));
  assert.ok(!text.includes(CPF));
  assert.equal(view.key_configured, true);
  assert.equal(woovi.sanitizeWooviError(`falha app-id-de-teste ${CPF}`),
    'falha [oculto] 123***');
});

// ------------------------------------------------- erro de saque 2026-12-16
test('saque em erro: worker não retenta sozinho; só retry do Admin (force)', async () => {
  const calls = mockFetch(() => ({ data: {} }));
  const db = withdrawDb({ ...WITHDRAWAL_ROW, status: 'erro' });
  // Sem force, a query de candidatas exclui 'erro' (mock devolve a
  // linha mesmo assim; o que se confere é o filtro enviado ao PG).
  await woovi.processWooviWithdrawals({}, runTxFor(db));
  const cand = db.calls.find((c) => c.text.includes('left join public.courier_woovi_subaccounts s on s.courier_id = w.courier_id'));
  assert.match(cand.text, /w\.status = 'pendente'/);
  assert.match(cand.text, /\$1::boolean and w\.status = 'erro'/);
  assert.equal(cand.params[0], false);
  assert.equal(calls.filter((c) => c.url.includes('/withdraw')).length, 1,
    'mock ignora o filtro; em PG real o erro nem entra sem force');
});

test('saque do motoboy: deadlock com o worker repete uma vez e registra', async () => {
  let txCalls = 0;
  const db = mockDb([
    cfgRoute,
    ['status in (\'pendente\', \'processando\')\n        order by created_at limit 1', []],
    ['from public.courier_woovi_subaccounts where courier_id', [{ status: 'ativa' }]],
    ['coalesce(sum(amount_cents), 0)::bigint as total', [{ total: 900 }]],
    ['select count(*)::int as n from public.woovi_withdrawals', [{ n: 0 }]],
    ['insert into public.woovi_withdrawals', [{ id: WITHDRAWAL }]],
    ['from public.woovi_delivery_credits\n      where courier_id = $1 and status = \'creditado\'',
      [{ delivery_id: DELIVERY, amount_cents: 900 }]],
  ]);
  const cfgMin9 = { ...CFG_ROW, woovi_withdraw_mode: 'anytime', woovi_withdraw_min_cents: 900 };
  db.calls.length = 0;
  const runTx = async (fn) => {
    txCalls += 1;
    if (txCalls === 1) {
      const e = new Error('deadlock detected'); e.code = '40P01'; throw e;
    }
    return fn({
      calls: db.calls,
      async query(text, params = []) {
        if (text.includes('from public.monetization_config')) return { rows: [cfgMin9] };
        return db.query(text, params);
      },
    });
  };
  const result = await woovi.requestCourierWithdraw(
    COURIER, { amountCents: 900 }, runTx);
  assert.equal(result.withdrawal_id, WITHDRAWAL);
  assert.equal(result.amount_cents, 900, 'mínimo igual ao saldo libera');
  const alloc = db.calls.find((c) => c.text.includes('set amount_cents = $2::bigint'));
  assert.ok(alloc, 'alocação atualiza o crédito');
  assert.match(alloc.text, /\$3::uuid/, 'cast explícito evita parâmetro sem tipo');
  // Regressão 42P08: $2 sem cast era deduzido bigint na atribuição e
  // integer na comparação com 0 — o PG real recusava registrar o saque.
  assert.doesNotMatch(alloc.text, /\$2 = 0/, 'comparação com cast bigint, nunca $2 cru');
});

test('view do motoboy: sem saques de outros; erro do próprio saque visível', async () => {
  const db = mockDb([
    cfgRoute,
    ['select status from public.courier_woovi_subaccounts', [{ status: 'ativa' }]],
    ['as semana_cents', [{ semana_cents: 900, disponivel_cents: 0, pago_cents: 0 }]],
    ['from public.woovi_withdrawals\n      where courier_id = $1 and status in',
      [{ status: 'erro', amount_cents: 900, last_error: `Pagamento nao permitido ${CPF}` }]],
    ['select id, kind, status, amount_cents, fee_cents', []],
    ['select pix_key from public.couriers', [{ pix_key: CPF }]],
  ]);
  const view = await woovi.courierWooviView(db, COURIER);
  assert.equal(view.saques_recentes, undefined, 'nada de outros motoboys');
  assert.equal(view.saque_status, 'erro');
  assert.match(view.saque_erro, /Pagamento nao permitido/);
  assert.ok(!JSON.stringify(view).includes(CPF), 'CPF inteiro nunca exposto');
});

// ------------------------------------- recusa do gateway 2026-12-16
const COURIER_WITHDRAWAL = {
  id: WITHDRAWAL, kind: 'courier', payout_id: null, courier_id: COURIER,
  amount_cents: 900, correlation_id: 'go-woovi-saque-motoboy-teste',
  status: 'pendente', attempts: 0, pix_key: CPF, sub_status: 'ativa',
};
const recusaDb = (withdrawal, extra = []) => mockDb([
  cfgRoute,
  ['update public.woovi_withdrawals\n          set status = \'pendente\'', []],
  ['insert into public.woovi_withdrawals', []],
  ['from public.woovi_withdrawals w', [withdrawal]],
  ['set status = \'processando\', attempts', [{ attempts: 1 }]],
  ["set status = 'pago'", [{ id: WITHDRAWAL }]],
  ['select count(*)::int as n from public.woovi_withdrawals', [{ n: 1 }]],
  ['select available_cents from public.wallets', [{ available_cents: 900 }]],
  ...extra,
]);

test('recusa do gateway: créditos voltam ao saldo sacável', async () => {
  mockFetch(() => ({
    status: 400,
    data: { error: 'Por questões de segurança fale com o suporte para realizar o pagamento' },
  }));
  const db = recusaDb(COURIER_WITHDRAWAL, [
    ['select delivery_id, amount_cents from public.woovi_withdrawal_allocations',
      [{ delivery_id: DELIVERY, amount_cents: 900 }]],
  ]);
  const result = await woovi.processWooviWithdrawals({}, runTxFor(db));
  assert.equal(result.errors, 1);
  const restore = updates(db, 'woovi_delivery_credits')
    .find((c) => c.text.includes('amount_cents = amount_cents + $2'));
  assert.ok(restore, 'crédito restaurado na recusa');
  assert.equal(restore.params[1], 900);
  assert.match(restore.text, /status = 'creditado'/);
  assert.ok(db.calls.some((c) => c.text
    .includes('delete from public.woovi_withdrawal_allocations')),
  'alocação liberada');
});

test('retry do Admin: re-aloca e paga; sem saldo livre não chama o gateway', async () => {
  // Saldo livre cobre: re-aloca atomicamente e o saque sai.
  const calls = mockFetch(() => ({
    data: { transaction: { status: 'CREATED', value: 800 } },
  }));
  const db = recusaDb({ ...COURIER_WITHDRAWAL, status: 'erro' }, [
    ['coalesce(sum(amount_cents), 0)::bigint as total\n       from public.woovi_withdrawal_allocations', [{ total: 0 }]],
    ['from public.woovi_delivery_credits\n      where courier_id = $1 and status = \'creditado\'',
      [{ delivery_id: DELIVERY, amount_cents: 900 }]],
  ]);
  const ok = await woovi.processWooviWithdrawals({ force: true }, runTxFor(db));
  assert.equal(ok.done, 1);
  assert.ok(db.calls.some((c) => c.text
    .includes('insert into public.woovi_withdrawal_allocations')),
  'retry re-alocou antes de chamar o gateway');
  assert.equal(calls.find((c) => c.url.includes('/withdraw')).body.value, 800);

  // Motoboy já sacou por outro saque: retry bloqueia, gateway nem é chamado.
  const calls2 = mockFetch(() => ({ data: {} }));
  const db2 = recusaDb({ ...COURIER_WITHDRAWAL, status: 'erro' }, [
    ['coalesce(sum(amount_cents), 0)::bigint as total\n       from public.woovi_withdrawal_allocations', [{ total: 0 }]],
    ['from public.woovi_delivery_credits\n      where courier_id = $1 and status = \'creditado\'', []],
  ]);
  const blocked = await woovi.processWooviWithdrawals({ force: true }, runTxFor(db2));
  assert.equal(blocked.done, 0);
  assert.equal(blocked.errors, 1);
  assert.equal(calls2.filter((c) => c.url.includes('/withdraw')).length, 0,
    'nunca paga duas vezes o mesmo valor');
  assert.ok(updates(db2, 'woovi_withdrawals')
    .some((c) => String(c.params[0]) === WITHDRAWAL
      && c.text.includes('Saldo já sacado ou insuficiente')));
});
