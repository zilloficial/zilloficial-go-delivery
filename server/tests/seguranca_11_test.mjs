import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const migration = read('server/migrations/0041_seguranca_11.sql');
const subscription = read('server/src/subscription.ts');
const recharge = read('server/src/recharge.ts');
const files = read('server/src/routes/files.ts');
const integration = read('server/src/routes/integration.ts');
const auth = read('server/src/routes/auth.ts');
const ai = read('server/src/routes/ai.ts');
const index = read('server/src/index.ts');
const admin = read('server/src/routes/admin.ts');
const monetization = read('server/src/routes/monetization.ts');

test('1 premium: aceite trava motoboy antes de elegibilidade e cancelado bloqueia no SQL', () => {
  assert.match(migration, /cancelled_at is not null/);
  const lock = migration.indexOf('perform 1 from public.couriers where id = v_uid for update');
  const eligible = migration.indexOf('courier_subscription_eligible(v_uid)', lock);
  assert.ok(lock >= 0 && eligible > lock);
  assert.match(subscription, /subscription_payment\.blocked_cancelled/);
});

test('2 sacar: repasse congelado sai do saldo gastável e crédito manual é idempotente', () => {
  assert.match(subscription, /scheduled.*processing|processing.*scheduled/s);
  assert.match(admin, /Idempotency-Key|idempotency-key/);
  assert.match(migration, /drop function if exists public\.reserve_payout/);
  assert.match(migration, /provider_transfer_id is null/);
});

test('3 reembolso: estorno InfinitePay manual, recomputo e reserva liquidada não credita', () => {
  assert.match(monetization, /infinitepay\/refund/);
  assert.match(monetization, /refundRecharge/);
  assert.match(monetization, /refundSubscriptionPayment/);
  assert.match(migration, /r\.status <> 'reserved'/);
  assert.match(recharge, /coupon_not_honored/);
});

test('4 planilha/arquivos: export admin, upload com quota e call-sounds fechado', () => {
  assert.match(monetization, /export\.csv/);
  assert.match(files, /upload_quota/);
  assert.match(files, /bucket === 'call-sounds'/);
  assert.match(migration, /'call-sounds'/);
});

test('5 simultânea: advisory lock InfinitePay, inserts idempotentes e pedido descartado não chama', () => {
  assert.match(read('server/src/infinitepay-payments.ts'), /pg_advisory_xact_lock/);
  assert.match(recharge, /on conflict \(idempotency_key\) do nothing/);
  assert.match(subscription, /on conflict \(idempotency_key\) do nothing/);
  assert.match(integration, /fresh\.status !== 'waiting'/);
});

test('6 banido: chave de integração confere status da conta', () => {
  assert.match(integration, /account_ok/);
  assert.match(integration, /p\.banned_at is null/);
  assert.match(integration, /document_status in \('legacy','approved'\)/);
});

test('7 IA/contas falsas: fail-closed sem confirmação real, cotas obrigatórias, CPF/CNPJ válidos', () => {
  assert.match(ai, /config\.requireEmailConfirmation && !!row\?\.email_confirmed_at/);
  assert.match(ai, /ai_caps_required/);
  assert.match(ai, /companyId: user\.id/);
  assert.match(auth, /refine\(isValidCpf\)/);
  assert.match(auth, /refine\(isValidCNPJ\)/);
  assert.match(recharge, /Cupom inválido ou já utilizado/);
});

test('8 e-mail repetido: signup sem oráculo de existência', () => {
  assert.match(auth, /signup_unavailable/);
  assert.doesNotMatch(read('src/lib/errors.ts'), /já possui cadastro|já tem uma conta/);
});

test('9 inspecionar: identidade aprovada travada e nenhum segredo óbvio no front', () => {
  assert.match(read('server/src/routes/account.ts'), /identity_locked/);
  assert.match(read('server/src/routes/merchant.ts'), /identity_locked/);
  const front = read('src/lib/api.ts');
  assert.doesNotMatch(front, /INFINITEPAY_API_KEY|JWT_SECRET|ASAAS.*KEY/);
});

test('10 logs: URL sem query/token, headers redigidos e erro 500 sanitizado', () => {
  assert.match(index, /by-token\/\[redacted\]/);
  assert.match(index, /split\('\?'\)\[0\]/);
  assert.match(index, /req\.headers\.authorization/);
  assert.match(index, /err_code/);
  assert.doesNotMatch(index, /req\.log\.error\(err\)/);
});

test('11 massa: teto global, Retry-After e limites nas rotas antes abertas', () => {
  assert.match(index, /hits > 1200/);
  assert.match(index, /Retry-After/);
  for (const key of ['upload:', 'file-token:', 'integration-ip:', 'refresh:ip:', 'community-post:', 'occurrence-create:', 'courier-location:', 'webhook-asaas:']) {
    const all = [files, integration, auth, read('server/src/routes/community.ts'),
      read('server/src/routes/occurrences.ts'), read('server/src/routes/courier.ts'),
      read('server/src/routes/webhooks.ts')].join('\n');
    assert.ok(all.includes(key), key);
  }
});
