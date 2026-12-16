// Dois gateways: saque manual (InfinitePay) com taxa de R$ 1 do gateway.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.DATABASE_URL = 'postgres://teste:teste@localhost:5432/teste';
process.env.JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres-ok';
const { manualRequestableCents, manualWithdrawFeeCents } = await import('../dist/manual-withdraw.js');

test('solicitável manual desconta congelado, pendente e saldo Woovi livre', () => {
  assert.equal(manualRequestableCents({
    walletCents: 50000, frozenCycleCents: 20000,
    pendingRequestsCents: 15000, wooviFreeCents: 900,
  }), 14100);
  assert.equal(manualRequestableCents({
    walletCents: 10000, frozenCycleCents: 20000,
    pendingRequestsCents: 0, wooviFreeCents: 0,
  }), 0);
});

test('saque manual: taxa de R$ 1 do gateway como na Woovi', () => {
  assert.equal(manualWithdrawFeeCents(100), 100);
  assert.equal(manualWithdrawFeeCents(0), 0);
  const src = fs.readFileSync(new URL('../src/manual-withdraw.ts', import.meta.url), 'utf8');
  assert.match(src, /recharge_provider !== 'infinitepay'/);
  assert.match(src, /fee_cents/);
  assert.match(src, /net_cents/);
  assert.doesNotMatch(src, /Sem taxa/);
  // Aprovar debita integral e é idempotente.
  assert.match(src, /already_decided/);
  assert.match(src, /manual_withdraw_tx:/);
});

test('fechamento semanal reserva solicitação aguardando (não paga 2x)', () => {
  const src = fs.readFileSync(new URL('../src/payouts.ts', import.meta.url), 'utf8');
  assert.match(src, /manual_withdraw_requests[\s\S]*status = 'aguardando'/);
});

test('recarga: provedor manda no texto/checkout, sem mencionar o outro', () => {
  const recharge = fs.readFileSync(new URL('../src/recharge.ts', import.meta.url), 'utf8');
  assert.match(recharge, /provider: cfg\.recharge_provider/);
  assert.match(recharge, /recharge_provider === 'infinitepay' \? \{/);
  const front = fs.readFileSync(
    new URL('../../src/pages/merchant/RechargeSection.tsx', import.meta.url), 'utf8');
  assert.match(front, /provider === 'infinitepay'/);
});
