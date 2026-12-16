// InfinitePay (etapa A): link, payment_check, confirmação idempotente,
// toggles e handle mascarado. Fetch e Db mockados — sem rede, sem Postgres.
// Rode: npm run test:unit (dentro de server/).
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DATABASE_URL = 'postgres://teste:teste@localhost:5432/teste';
process.env.JWT_SECRET = 'k7f2'.repeat(10);
process.env.INFINITEPAY_HANDLE = 'estefane-silva-722';
process.env.INFINITEPAY_API_KEY = 'chave-de-teste-nao-real';
process.env.PUBLIC_BASE_URL = 'https://api.exemplo.com.br';
delete process.env.GO_TEST_PAYMENTS;

const {
  createInfinitePayLink, derivePublicBaseUrl, infinitepayWebhookUrl,
  maskHandle, normalizePhoneE164, normalizeTaxId, validatePaymentCheck,
} = await import('../dist/infinitepay.js');
const { confirmInfinitePayPayment } = await import('../dist/infinitepay-payments.js');
const { assertCanCharge } = await import('../dist/monetization.js');
const { cancelRecharge, prepareRecharge, rechargeCheckoutCustomer } = await import('../dist/recharge.js');
const {
  cancelSubscriptionPayment, deriveSubscription, subscriptionCheckoutCustomer,
} = await import('../dist/subscription.js');

const CFG = {
  model: 4, plan_name: 'GO Entregador', subscriptions_enabled: true,
  commission_enabled: false, recharge_fee_enabled: true, trial_enabled: true,
  trial_days: 30, coupons_enabled: true, bonuses_enabled: true,
  auto_renew_enabled: true, delinquency_block_enabled: true,
  subscription_price_cents: 9990, grace_days: 0, commission_bps: 0,
  custom_min_cents: 2000, custom_max_cents: null, version: 3,
  infinitepay_enabled: true, infinitepay_recharges_enabled: true,
  infinitepay_subscription_enabled: true,
};

/** Mock de fetch: registra chamadas e responde o corpo programado. */
function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, init, body });
    const { status = 200, data = {} } = handler(url, body) ?? {};
    return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
  };
  return calls;
}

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
const runTxFor = (db) => async (fn) => fn(db);
const auditsOf = (db) => db.calls
  .filter((c) => c.text.includes('insert into public.audit_logs'))
  .map((c) => ({ action: c.params[1], data: JSON.parse(c.params[4]) }));

test('handle mascarado nunca expõe handle inteiro nem chave', () => {
  assert.equal(maskHandle('estefane-silva-722'), 'estef•••-722');
  assert.equal(maskHandle('loja-1'), 'lo•••-1');
  assert.equal(maskHandle(null), null);
  assert.ok(!maskHandle(process.env.INFINITEPAY_HANDLE).includes('silva'));
});

test('criação de link: payload, options e header X-Api-Key', async () => {
  const calls = mockFetch(() => ({ data: { url: 'https://checkout.infinitepay.io/abc' } }));
  const link = await createInfinitePayLink({
    orderNsu: '11111111-1111-4111-8111-111111111111',
    amountCents: 10000,
    description: 'GO Delivery - créditos',
    redirectUrl: 'https://app.exemplo.com.br/lojista/financeiro',
    webhookUrl: infinitepayWebhookUrl(),
    customer: { name: 'Loja Teste', email: 'loja@exemplo.com', phone: '(66) 99999-0000' },
  });
  assert.equal(link.checkout_url, 'https://checkout.infinitepay.io/abc');
  assert.ok(new Date(link.expires_at).getTime() > Date.now() + 50 * 60_000);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.checkout.infinitepay.io/links');
  assert.equal(calls[0].init.headers['X-Api-Key'], process.env.INFINITEPAY_API_KEY);
  const b = calls[0].body;
  assert.equal(b.handle, 'estefane-silva-722');
  assert.deepEqual(b.items, [{ description: 'GO Delivery - créditos', price: 10000, quantity: 1 }]);
  assert.equal(b.order_nsu, '11111111-1111-4111-8111-111111111111');
  assert.equal(b.redirect_url, 'https://app.exemplo.com.br/lojista/financeiro');
  assert.equal(b.webhook_url, 'https://api.exemplo.com.br/webhooks/infinitepay');
  assert.deepEqual(b.customer, { name: 'Loja Teste', email: 'loja@exemplo.com', phone_number: '+5566999990000' });
  assert.equal(b.options.single_payment, true);
  assert.equal(b.options.require_delivery_address, false);
  assert.equal(b.options.assured_installments, 0);
  assert.equal(b.options.valid_until, link.expires_at);
});

test('criação de link: aceita checkout_url e erro não vaza a chave', async () => {
  mockFetch(() => ({ data: { checkout_url: 'https://checkout.infinitepay.io/xyz' } }));
  const link = await createInfinitePayLink({
    orderNsu: 'x', amountCents: 100, description: 'd',
    redirectUrl: 'https://a.exemplo.com', webhookUrl: 'https://b.exemplo.com/webhooks/infinitepay',
  });
  assert.equal(link.checkout_url, 'https://checkout.infinitepay.io/xyz');

  mockFetch(() => ({ status: 400, data: { message: `falha ${process.env.INFINITEPAY_API_KEY}` } }));
  await assert.rejects(
    createInfinitePayLink({
      orderNsu: 'x', amountCents: 100, description: 'd',
      redirectUrl: 'https://a.exemplo.com', webhookUrl: 'https://b.exemplo.com/webhooks/infinitepay',
    }),
    (e) => e.code === 'payment_provider_error' && !e.message.includes(process.env.INFINITEPAY_API_KEY));
});

test('validatePaymentCheck: paid_amount maior passa; divergente não', () => {
  const base = { success: true, paid: true, amount: 9990, paid_amount: 9990, installments: 1, capture_method: 'pix' };
  assert.deepEqual(validatePaymentCheck(base, 9990), { ok: true });
  // Parcelado com taxa repassada: paid_amount MAIOR é o esperado.
  assert.deepEqual(validatePaymentCheck({ ...base, paid_amount: 10990, installments: 3 }, 9990), { ok: true });
  assert.equal(validatePaymentCheck({ ...base, paid: false }, 9990).reason, 'not_paid');
  assert.equal(validatePaymentCheck({ ...base, success: false }, 9990).reason, 'check_failed');
  assert.equal(validatePaymentCheck({ ...base, amount: 5000 }, 9990).reason, 'amount_mismatch');
  assert.equal(validatePaymentCheck({ ...base, paid_amount: 9000 }, 9990).reason, 'paid_amount_below');
});

test('webhook_url: PUBLIC_BASE_URL manda; derivação só https/localhost', () => {
  assert.equal(infinitepayWebhookUrl(), 'https://api.exemplo.com.br/webhooks/infinitepay');
  assert.equal(derivePublicBaseUrl('api.exemplo.com.br', 'https'), 'https://api.exemplo.com.br');
  assert.equal(derivePublicBaseUrl('api.exemplo.com.br', 'http'), undefined);
  assert.equal(derivePublicBaseUrl('localhost:3000', 'http'), 'http://localhost:3000');
  assert.equal(derivePublicBaseUrl('host-invalido/x', 'https'), undefined);
});

const REC_ID = '22222222-2222-4222-8222-222222222222';
function rechargeRow(over = {}) {
  return {
    id: REC_ID, merchant_id: 'm1', owner_id: 'm1', status: 'pending',
    provider: 'infinitepay', expected_cents: 10000, total_cents: 10000,
    credits_cents: 9000, fee_cents: 1000, fee_bps: 1000, package_name: null,
    coupon_code: null, metadata: {}, gateway_fee_cents: 0,
    provider_transaction_nsu: null, ...over,
  };
}
function rechargeConfirmDb(row) {
  return mockDb([
    ['provider_transaction_nsu = $1', []],
    ["set status = 'confirmed'", (text, params) => {
      row.status = 'confirmed';
      row.provider_transaction_nsu = params[7];
      return [];
    }],
    ['from public.merchant_recharges where id', [row]],
    ['from public.subscription_payments where id', []],
    ['from public.merchant_credit_wallets', [{ balance_cents: 500 }]],
  ]);
}
const creditInserts = (db) => db.calls
  .filter((c) => c.text.includes('insert into public.merchant_credit_transactions')).length;

test('payment_check paid=false não credita', async () => {
  const row = rechargeRow();
  const db = rechargeConfirmDb(row);
  const calls = mockFetch(() => ({
    data: { success: true, paid: false, amount: 10000, paid_amount: 0, capture_method: 'pix' },
  }));
  const out = await confirmInfinitePayPayment(
    { order_nsu: REC_ID, transaction_nsu: 'txn-1', slug: 'slug-1', source: 'webhook' },
    { runTx: runTxFor(db) });
  assert.equal(out.status, 'pending');
  assert.equal(out.kind, 'recharge');
  assert.equal(row.status, 'pending');
  assert.equal(creditInserts(db), 0);
  assert.equal(auditsOf(db)[0].action, 'infinitepay.not_confirmed');
  // payment_check com handle + ids, chave só no header.
  assert.equal(calls[0].url, 'https://api.checkout.infinitepay.io/payment_check');
  assert.deepEqual(calls[0].body, {
    handle: 'estefane-silva-722', order_nsu: REC_ID, transaction_nsu: 'txn-1', slug: 'slug-1',
  });
  assert.equal(calls[0].init.headers['X-Api-Key'], process.env.INFINITEPAY_API_KEY);
});

test('paid=true credita uma vez; webhook repetido não credita de novo', async () => {
  const row = rechargeRow();
  const db = rechargeConfirmDb(row);
  const calls = mockFetch(() => ({
    data: {
      success: true, paid: true, amount: 10000, paid_amount: 11200,
      installments: 3, capture_method: 'credit_card',
    },
  }));
  const input = {
    order_nsu: REC_ID, transaction_nsu: 'txn-2', slug: 'slug-2',
    receipt_url: 'https://recibo.exemplo.com/2', source: 'webhook',
  };
  const first = await confirmInfinitePayPayment(input, { runTx: runTxFor(db) });
  assert.deepEqual(first, { status: 'confirmed', kind: 'recharge', duplicate: false });
  assert.equal(creditInserts(db), 1);
  const confirmCall = db.calls.find((c) => c.text.includes("set status = 'confirmed'"));
  assert.equal(confirmCall.params[5], 'credit_card'); // capture_method real
  assert.equal(confirmCall.params[6], 11200); // paid_amount maior, gravado
  assert.equal(confirmCall.params[9], 'credit_card'); // method atualizado

  const second = await confirmInfinitePayPayment(input, { runTx: runTxFor(db) });
  assert.deepEqual(second, { status: 'confirmed', kind: 'recharge', duplicate: true });
  assert.equal(creditInserts(db), 1);
  assert.equal(calls.length, 1); // repetido não chama payment_check de novo
  assert.deepEqual(auditsOf(db).map((a) => a.action),
    ['infinitepay.payment_confirmed', 'infinitepay.duplicate']);
});

test('amount divergente não credita', async () => {
  const row = rechargeRow();
  const db = rechargeConfirmDb(row);
  mockFetch(() => ({
    data: { success: true, paid: true, amount: 5000, paid_amount: 5000, capture_method: 'pix' },
  }));
  const out = await confirmInfinitePayPayment(
    { order_nsu: REC_ID, transaction_nsu: 'txn-3', slug: 'slug-3', source: 'webhook' },
    { runTx: runTxFor(db) });
  assert.equal(out.status, 'pending');
  assert.equal(out.reason, 'amount_mismatch');
  assert.equal(creditInserts(db), 0);
  assert.equal(auditsOf(db)[0].data.reason, 'amount_mismatch');
});

test('link expirado que pagou credita e registra em auditoria', async () => {
  const row = rechargeRow({ status: 'expired' });
  const db = rechargeConfirmDb(row);
  mockFetch(() => ({
    data: { success: true, paid: true, amount: 10000, paid_amount: 10000, capture_method: 'pix' },
  }));
  const out = await confirmInfinitePayPayment(
    { order_nsu: REC_ID, transaction_nsu: 'txn-4', slug: 'slug-4', source: 'webhook' },
    { runTx: runTxFor(db) });
  assert.equal(out.status, 'confirmed');
  assert.equal(creditInserts(db), 1);
  assert.equal(auditsOf(db)[0].data.paid_after_expiry, true);
  assert.equal(auditsOf(db)[0].data.previous_status, 'expired');
});

test('order_nsu desconhecido: registra, ignora, sem payment_check', async () => {
  const db = mockDb([]);
  const calls = mockFetch(() => ({ data: {} }));
  const out = await confirmInfinitePayPayment(
    { order_nsu: '33333333-3333-4333-8333-333333333333', transaction_nsu: 'txn-x', slug: 's', source: 'webhook' },
    { runTx: runTxFor(db) });
  assert.deepEqual(out, { status: 'unknown', kind: null, reason: 'unknown_order' });
  assert.equal(calls.length, 0);
  assert.equal(auditsOf(db)[0].action, 'infinitepay.unknown_order');
});

test('retorno de outro usuário não confirma (dono confere)', async () => {
  const row = rechargeRow();
  const db = rechargeConfirmDb(row);
  const calls = mockFetch(() => ({
    data: { success: true, paid: true, amount: 10000, paid_amount: 10000 },
  }));
  const out = await confirmInfinitePayPayment(
    { order_nsu: REC_ID, transaction_nsu: 'txn-5', slug: 'slug-5', source: 'return', ownerId: 'outro' },
    { runTx: runTxFor(db) });
  assert.equal(out.status, 'unknown');
  assert.equal(creditInserts(db), 0);
  assert.equal(calls.length, 0);
});

function prepareDb(cfg) {
  return mockDb([
    ['from public.merchants where id', [{ trade_name: 'Loja', cnpj: null, asaas_customer_id: null }]],
    ['from public.profiles where id', [{ full_name: 'Lojista', cpf: null, email: null, phone: null }]],
    ['merchant_recharges where idempotency_key', []],
    ['from public.monetization_config', [cfg]],
    ['merchant_fee_overrides', []],
    ['from public.recharge_tiers', [{ min_cents: 2000, max_cents: null, fee_bps: 1000 }]],
    ['insert into public.merchant_recharges', [{ id: REC_ID }]],
  ]);
}

test('toggle desligado bloqueia link novo, mas webhook de link antigo credita', async () => {
  const off = { ...CFG, infinitepay_recharges_enabled: false };
  assert.throws(() => assertCanCharge(off, 'recharge'), (e) => e.code === 'payments_disabled' && e.status === 409);
  assert.equal(assertCanCharge(off, 'subscription'), 'infinitepay');
  assert.throws(
    () => assertCanCharge({ ...CFG, infinitepay_enabled: false }, 'subscription'),
    (e) => e.code === 'payments_disabled');

  const db = prepareDb(off);
  await assert.rejects(
    prepareRecharge(db, 'm1', 'pix', { amount_cents: 10000 }),
    (e) => e.code === 'payments_disabled');
  assert.equal(db.calls.some((c) => c.text.includes('insert into public.merchant_recharges')), false);

  // Link gerado antes de desligar: pagamento confirmado credita normal.
  const row = rechargeRow();
  const confirmDb = rechargeConfirmDb(row);
  mockFetch(() => ({
    data: { success: true, paid: true, amount: 10000, paid_amount: 10000, capture_method: 'pix' },
  }));
  const out = await confirmInfinitePayPayment(
    { order_nsu: REC_ID, transaction_nsu: 'txn-6', slug: 'slug-6', source: 'webhook' },
    { runTx: runTxFor(confirmDb) });
  assert.equal(out.status, 'confirmed');
  assert.equal(creditInserts(confirmDb), 1);
});

test('prepareRecharge ligado: provider infinitepay em produção', async () => {
  const db = prepareDb(CFG);
  const prepared = await prepareRecharge(db, 'm1', 'pix', { amount_cents: 10000 });
  assert.equal(prepared.provider, 'infinitepay');
  const insert = db.calls.find((c) => c.text.includes('insert into public.merchant_recharges'));
  assert.equal(insert.params[10], 'infinitepay');
  assert.equal(insert.params[11], 'production');
});

const PAY_ID = '44444444-4444-4444-8444-444444444444';
test('assinatura: paid=true ativa o período uma vez', async () => {
  const pay = {
    id: PAY_ID, courier_id: 'c1', owner_id: 'c1', status: 'pending',
    provider: 'infinitepay', expected_cents: 9990, amount_cents: 9990,
    method: 'pix', auto_renew: false, gateway_fee_cents: 0,
    provider_transaction_nsu: null,
  };
  const db = mockDb([
    ['provider_transaction_nsu = $1', []],
    ["set status = 'confirmed'", () => { pay.status = 'confirmed'; return []; }],
    ['from public.merchant_recharges where id', []],
    ['from public.subscription_payments where id', [pay]],
    ['from public.monetization_config', [CFG]],
    ['from public.courier_subscriptions', [{
      courier_id: 'c1', trial_ends_at: null, paid_until: null,
      exempt_until: null, trial_used: true, price_cents: 9990,
    }]],
  ]);
  mockFetch(() => ({
    data: { success: true, paid: true, amount: 9990, paid_amount: 9990, capture_method: 'pix' },
  }));
  const out = await confirmInfinitePayPayment(
    { order_nsu: PAY_ID, transaction_nsu: 'txn-7', slug: 'slug-7', source: 'webhook' },
    { runTx: runTxFor(db) });
  assert.deepEqual(out, { status: 'confirmed', kind: 'subscription', duplicate: false });
  assert.equal(pay.status, 'confirmed');
  assert.ok(db.calls.some((c) => c.text.includes('insert into public.courier_subscriptions')));
  assert.equal(auditsOf(db)[0].action, 'infinitepay.payment_confirmed');
});

test('preço da assinatura vem da config vigente, não da linha antiga', () => {
  const sub = {
    courier_id: 'c1', plan_name: 'GO Entregador', price_cents: 5000,
    status: 'expired', discount_bps: 0, trial_ends_at: null, paid_until: null,
    exempt_until: null, exempt_permanent: false, suspended_at: null,
    cancelled_at: null, trial_started_at: null, current_period_start: null,
    next_due_at: null,
  };
  const d = deriveSubscription(sub, CFG);
  assert.equal(d.price_cents, 9990);
  assert.equal(d.amount_due_cents, 9990);
  assert.equal(d.blocked, true); // vencida continua bloqueada até pagar
});

test('telefone do comprador normaliza para E.164 (+55)', () => {
  assert.equal(normalizePhoneE164('(66) 99999-0000'), '+5566999990000');
  assert.equal(normalizePhoneE164('66999990000'), '+5566999990000');
  assert.equal(normalizePhoneE164('+55 66 99999-0000'), '+5566999990000');
  assert.equal(normalizePhoneE164('5566999990000'), '+5566999990000');
  assert.equal(normalizePhoneE164('066999990000'), '+5566999990000');
  assert.equal(normalizePhoneE164('66 3333-0000'), '+556633330000');
  assert.equal(normalizePhoneE164('123'), undefined);
  assert.equal(normalizePhoneE164(''), undefined);
  assert.equal(normalizePhoneE164(null), undefined);
  assert.equal(normalizePhoneE164(undefined), undefined);
});

test('customer das duas cobranças é quem paga, nunca a titular/Admin', async () => {
  const recarga = rechargeCheckoutCustomer({
    merchant: { trade_name: 'Loja Teste', legal_name: 'Loja Teste LTDA', cnpj: '11222333000181', business_phone: '6633330000' },
    profile: { full_name: 'Responsável Teste', cpf: '52998224725', email: 'loja@exemplo.com', phone: '(66) 99999-0000' },
  });
  assert.deepEqual(recarga, {
    name: 'Loja Teste LTDA', email: 'loja@exemplo.com', phone: '(66) 99999-0000',
    tax_id: '11222333000181',
  });
  // Sem CNPJ, puxa o CPF cadastrado do responsável.
  assert.equal(rechargeCheckoutCustomer({
    merchant: { trade_name: 'Loja Teste', legal_name: null, cnpj: null, business_phone: null },
    profile: { full_name: 'Responsável Teste', cpf: '52998224725', email: null, phone: null },
  }).tax_id, '52998224725');
  // Sem telefone do responsável, cai para o telefone da loja.
  assert.equal(rechargeCheckoutCustomer({
    merchant: { trade_name: 'Loja Teste', business_phone: '6633330000' },
    profile: { full_name: 'Responsável Teste', email: null, phone: null },
  }).phone, '6633330000');

  const mensalidade = subscriptionCheckoutCustomer({
    courier: { full_name: 'Motoboy Teste', cpf: '52998224725', email: 'moto@exemplo.com', phone: '66988887777' },
  });
  assert.deepEqual(mensalidade, {
    name: 'Motoboy Teste', email: 'moto@exemplo.com', phone: '66988887777',
    tax_id: '52998224725',
  });

  // Payload final dos dois links leva o telefone E.164 do pagador.
  for (const [customer, description] of [
    [recarga, 'GO Delivery - créditos'], [mensalidade, 'GO Delivery - assinatura'],
  ]) {
    const calls = mockFetch(() => ({ data: { url: 'https://checkout.infinitepay.io/abc' } }));
    await createInfinitePayLink({
      orderNsu: 'x', amountCents: 10000, description,
      redirectUrl: 'https://app.exemplo.com.br', webhookUrl: infinitepayWebhookUrl(),
      customer,
    });
    assert.match(calls[0].body.customer.phone_number, /^\+55669\d{8}$/);
    assert.equal(calls[0].body.customer.email, customer.email);
    assert.equal(calls[0].body.customer.tax_id, customer.tax_id);
  }
});

test('telefone inválido/ausente não quebra a cobrança', async () => {
  for (const customer of [
    { name: 'Sem Fone', email: 'a@exemplo.com', phone: null },
    { name: 'Fone Ruim', email: 'b@exemplo.com', phone: '123' },
    { name: null, email: null, phone: undefined },
    undefined,
  ]) {
    const calls = mockFetch(() => ({ data: { url: 'https://checkout.infinitepay.io/abc' } }));
    const link = await createInfinitePayLink({
      orderNsu: 'x', amountCents: 10000, description: 'GO Delivery - créditos',
      redirectUrl: 'https://app.exemplo.com.br', webhookUrl: infinitepayWebhookUrl(),
      customer,
    });
    assert.equal(link.checkout_url, 'https://checkout.infinitepay.io/abc');
    assert.equal(calls[0].body.customer?.phone_number, undefined);
  }
});

test('tax_id: CPF/CNPJ cadastrado só dígitos; ausente/inválido não inventa', async () => {
  assert.equal(normalizeTaxId('529.982.247-25'), '52998224725');
  assert.equal(normalizeTaxId('11.222.333/0001-81'), '11222333000181');
  assert.equal(normalizeTaxId('11111111111'), undefined);
  assert.equal(normalizeTaxId('123'), undefined);
  assert.equal(normalizeTaxId(null), undefined);
  // Sem documento cadastrado, customer vai sem tax_id.
  const calls = mockFetch(() => ({ data: { url: 'https://checkout.infinitepay.io/abc' } }));
  await createInfinitePayLink({
    orderNsu: 'x', amountCents: 10000, description: 'd',
    redirectUrl: 'https://a.exemplo.com', webhookUrl: infinitepayWebhookUrl(),
    customer: { name: 'Sem Doc', email: 'a@exemplo.com', phone: '66999990000', tax_id: null },
  });
  assert.equal(calls[0].body.customer.tax_id, undefined);
});

test('provedor recusa tax_id: tenta de novo sem documento, cobrança não quebra', async () => {
  let n = 0;
  const calls = mockFetch(() => (++n === 1
    ? { status: 400, data: { message: 'campo desconhecido' } }
    : { data: { url: 'https://checkout.infinitepay.io/sem-doc' } }));
  const link = await createInfinitePayLink({
    orderNsu: 'x', amountCents: 10000, description: 'd',
    redirectUrl: 'https://a.exemplo.com', webhookUrl: infinitepayWebhookUrl(),
    customer: { name: 'Com Doc', email: 'a@exemplo.com', phone: '66999990000', tax_id: '52998224725' },
  });
  assert.equal(link.checkout_url, 'https://checkout.infinitepay.io/sem-doc');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.customer.tax_id, '52998224725');
  assert.equal(calls[1].body.customer.tax_id, undefined);
  assert.equal(calls[1].body.customer.phone_number, '+5566999990000');
});

/* --------------------------------------- cancelar cobrança aguardando */

function cancelRechargeDb(row) {
  return mockDb([
    ["set status = 'cancelled'", () => { row.status = 'cancelled'; return []; }],
    ['from public.merchant_recharges',
      (text, params) => (params[1] === row.merchant_id ? [row] : [])],
  ]);
}

test('cancelar recarga pendente: cancela, audita e repetir é idempotente', async () => {
  const row = rechargeRow();
  const db = cancelRechargeDb(row);
  const out = await cancelRecharge(db, REC_ID, 'm1');
  assert.deepEqual(out, { status: 'cancelled', already_cancelled: false });
  assert.equal(row.status, 'cancelled');
  assert.equal(auditsOf(db)[0].action, 'recharge.cancelled');
  assert.equal(auditsOf(db)[0].data.previous_status, 'pending');

  const again = await cancelRecharge(db, REC_ID, 'm1');
  assert.deepEqual(again, { status: 'cancelled', already_cancelled: true });
  assert.equal(auditsOf(db).length, 1); // não audita de novo
});

test('cancelar recarga de outro lojista: não encontrada, nada muda', async () => {
  const row = rechargeRow();
  const db = cancelRechargeDb(row);
  await assert.rejects(cancelRecharge(db, REC_ID, 'outro-lojista'),
    (e) => e.status === 404 && e.code === 'not_found');
  assert.equal(row.status, 'pending');
  assert.equal(auditsOf(db).length, 0);
});

test('cancelar recarga já paga: recusado, estorno é pelo app InfinitePay', async () => {
  const row = rechargeRow({ status: 'confirmed' });
  const db = cancelRechargeDb(row);
  await assert.rejects(cancelRecharge(db, REC_ID, 'm1'),
    (e) => e.status === 409 && e.code === 'already_paid' && /InfinitePay/.test(e.message));
  assert.equal(row.status, 'confirmed');
});

test('webhook após cancelamento credita uma vez e registra paid_after_cancel', async () => {
  const row = rechargeRow();
  const db = mockDb([
    ['provider_transaction_nsu = $1', []],
    ["set status = 'cancelled'", () => { row.status = 'cancelled'; return []; }],
    ["set status = 'confirmed'", (text, params) => {
      row.status = 'confirmed';
      row.provider_transaction_nsu = params[7];
      return [];
    }],
    ['from public.merchant_recharges',
      (text, params) => (params[1] === undefined || params[1] === row.merchant_id ? [row] : [])],
    ['from public.subscription_payments where id', []],
    ['from public.merchant_credit_wallets', [{ balance_cents: 500 }]],
  ]);
  await cancelRecharge(db, REC_ID, 'm1');
  assert.equal(row.status, 'cancelled');

  // Pagou pelo link mesmo depois de cancelar: dinheiro entrou, credita.
  mockFetch(() => ({
    data: { success: true, paid: true, amount: 10000, paid_amount: 10000, capture_method: 'pix' },
  }));
  const input = {
    order_nsu: REC_ID, transaction_nsu: 'txn-cancel', slug: 'slug-cancel', source: 'webhook',
  };
  const out = await confirmInfinitePayPayment(input, { runTx: runTxFor(db) });
  assert.deepEqual(out, { status: 'confirmed', kind: 'recharge', duplicate: false });
  assert.equal(creditInserts(db), 1);
  const confirmed = auditsOf(db).find((a) => a.action === 'infinitepay.payment_confirmed');
  assert.equal(confirmed.data.previous_status, 'cancelled');
  assert.equal(confirmed.data.paid_after_cancel, true);

  const again = await confirmInfinitePayPayment(input, { runTx: runTxFor(db) });
  assert.equal(again.duplicate, true);
  assert.equal(creditInserts(db), 1);
});

test('cancelar mensalidade pendente ok; já paga recusada; outro motoboy 404', async () => {
  const pay = {
    id: PAY_ID, courier_id: 'c1', status: 'pending', provider: 'infinitepay',
    amount_cents: 9990,
  };
  const db = mockDb([
    ["set status = 'cancelled'", () => { pay.status = 'cancelled'; return []; }],
    ['from public.subscription_payments',
      (text, params) => (params[1] === pay.courier_id ? [pay] : [])],
  ]);
  await assert.rejects(cancelSubscriptionPayment(db, PAY_ID, 'outro-motoboy'),
    (e) => e.status === 404);
  assert.equal(pay.status, 'pending');

  const out = await cancelSubscriptionPayment(db, PAY_ID, 'c1');
  assert.deepEqual(out, { status: 'cancelled', already_cancelled: false });
  assert.equal(auditsOf(db)[0].action, 'subscription_payment.cancelled');

  pay.status = 'confirmed';
  await assert.rejects(cancelSubscriptionPayment(db, PAY_ID, 'c1'),
    (e) => e.status === 409 && e.code === 'already_paid' && /InfinitePay/.test(e.message));
  assert.equal(pay.status, 'confirmed');
});
