// Saque manual zera a carteira na solicitação + prazo de 3 horas +
// fila visível no Admin (decisão/bug do dono, 2026-12-18).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.DATABASE_URL = 'postgres://teste:teste@localhost:5432/teste';
process.env.JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres-ok';
const { manualRequestableCents, manualWithdrawFeeCents } =
  await import('../dist/manual-withdraw.js');
const src = fs.readFileSync(new URL('../src/manual-withdraw.ts', import.meta.url), 'utf8');
const payouts = fs.readFileSync(new URL('../src/payouts.ts', import.meta.url), 'utf8');
const migration = fs.readFileSync(
  new URL('../migrations/20261231_saque_zerar_carteira.sql', import.meta.url), 'utf8');
const courier = fs.readFileSync(
  new URL('../../src/pages/courier/CourierEarnings.tsx', import.meta.url), 'utf8');
const adminPix = fs.readFileSync(
  new URL('../../src/pages/admin/AdminPixRequests.tsx', import.meta.url), 'utf8');
const monetization = fs.readFileSync(
  new URL('../src/routes/monetization.ts', import.meta.url), 'utf8');

test('solicitar tudo zera o solicitável; taxa de R$ 1 sempre desconta', () => {
  // Carteira R$ 200, solicitou R$ 200: carteira foi a zero no ato,
  // então o solicitável seguinte é zero (não solicita de novo).
  assert.equal(manualRequestableCents({
    walletCents: 0, frozenCycleCents: 0,
    pendingRequestsCents: 0, wooviFreeCents: 0,
  }), 0);
  assert.equal(manualWithdrawFeeCents(100), 100);
  assert.equal(20000 - manualWithdrawFeeCents(100), 19900);
});

test('débito na solicitação, devolução ao recusar/cancelar, aprovar sem re-debitar', () => {
  assert.match(migration, /wallet_debited_at/);
  // Insert já marca o débito e a carteira é debitada na solicitação.
  assert.match(src, /wallet_debited_at\)\s*\n?\s*values \(\$1, \$2, \$3, \$4, \$5, now\(\)\)/);
  assert.match(src, /Carteira zera na hora/);
  // Solicitável não desconta duas vezes o já debitado.
  assert.match(src, /status = 'aguardando'\s*\n\s*and wallet_debited_at is null/);
  // Aprovar só debita solicitação antiga sem débito.
  assert.match(src, /alreadyDebited = req\.wallet_debited_at != null/);
  assert.match(src, /if \(!alreadyDebited\) \{/);
  // Recusar e cancelar devolvem o valor à carteira.
  assert.equal((src.match(/available_cents = available_cents \+ \$2/g) ?? []).length, 2);
  // Fechamento semanal não desconta da carteira o já debitado.
  assert.match(payouts, /wallet_debited_at is not null\) as held_cents/);
  assert.match(payouts, /unpaid_cents\) - frozen - held, walletCents - frozen/);
});

test('texto de até 3 horas na tela do motoboy', () => {
  assert.match(courier, /a equipe GO Delivery faz a transferência em até 3 horas/);
  assert.match(courier, /Sua carteira zerou/);
});

test('fila aparece no Admin e dono é avisado na solicitação', () => {
  assert.match(src, /manual_withdraw_request', 'Saque solicitado'/);
  assert.match(src, /admin_members where active and is_superadmin/);
  assert.match(monetization, /\/admin\/manual-withdraw-requests/);
  assert.match(adminPix, /Saques solicitados/);
  assert.match(adminPix, /Aprovar — Pix já enviado/);
  assert.match(adminPix, /bruto − R\$ 1,00 da taxa do gateway/);
});
