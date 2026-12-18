// Teto de saldo negativo do lojista (regra final do Zill, 2026-12-17):
// negativo máximo de R$ 8,00. Se o débito passaria disso, NÃO permite
// negativar — aprovação pendente, sem débito parcial e sem absorção.
// Recarga desconta o negativo automaticamente (-8 + 45 = 37).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  evaluateMerchantDebit, rechargeOffset, MERCHANT_NEGATIVE_FLOOR_CENTS,
} from '../dist/negativeCap.js';

const sql = readFileSync(new URL('../migrations/20261230_teto_negativo.sql', import.meta.url), 'utf8');
const rechargeTs = readFileSync(new URL('../src/recharge.ts', import.meta.url), 'utf8');
const adminTs = readFileSync(new URL('../src/routes/admin.ts', import.meta.url), 'utf8');
const adminSupport = readFileSync(new URL('../../src/pages/admin/AdminSupport.tsx', import.meta.url), 'utf8');
const financePage = readFileSync(new URL('../../src/pages/merchant/MerchantFinance.tsx', import.meta.url), 'utf8');
const rechargeSection = readFileSync(new URL('../../src/pages/merchant/RechargeSection.tsx', import.meta.url), 'utf8');
const monetizationLib = readFileSync(new URL('../../src/lib/monetization.ts', import.meta.url), 'utf8');

test('piso é -R$ 8,00', () => {
  assert.equal(MERCHANT_NEGATIVE_FLOOR_CENTS, -800);
});

test('débito que resultaria em -R$ 15 é recusado: nada debita, falta recarregar R$ 7', () => {
  const r = evaluateMerchantDebit({ balanceCents: 0, reservedCents: 0, amountCents: 1500 });
  assert.equal(r.allowed, false);
  assert.equal(r.availableAfterCents, -1500);
  assert.equal(r.missingCents, 700);
});

test('débito que resulta em -R$ 8 exato entra', () => {
  const r = evaluateMerchantDebit({ balanceCents: 700, reservedCents: 0, amountCents: 1500 });
  assert.equal(r.allowed, true);
  assert.equal(r.balanceAfterCents, -800);
  assert.equal(r.availableAfterCents, -800);
  assert.equal(r.missingCents, 0);
});

test('dentro do teto debita e fica negativo', () => {
  const r = evaluateMerchantDebit({ balanceCents: 1000, reservedCents: 0, amountCents: 1500 });
  assert.equal(r.allowed, true);
  assert.equal(r.balanceAfterCents, -500);
});

test('segunda negativação enquanto negativo não passa do teto', () => {
  // Já em -R$ 5, outro débito de R$ 9 levaria a -R$ 14: recusado.
  const blocked = evaluateMerchantDebit({ balanceCents: -500, reservedCents: 0, amountCents: 900 });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.missingCents, 600);
  // Já no piso: qualquer débito novo é recusado até recarregar.
  const atFloor = evaluateMerchantDebit({ balanceCents: -800, reservedCents: 0, amountCents: 800 });
  assert.equal(atFloor.allowed, false);
  assert.equal(atFloor.missingCents, 800);
  // Pequeno, ainda dentro do teto: entra e para no piso.
  const fits = evaluateMerchantDebit({ balanceCents: -500, reservedCents: 0, amountCents: 300 });
  assert.equal(fits.allowed, true);
  assert.equal(fits.availableAfterCents, -800);
});

test('reservado de outras entregas conta no teto (disponível)', () => {
  // Saldo R$ 10, reservado R$ 9: disponível R$ 1. Débito de R$ 15
  // levaria o disponível a -R$ 14: recusado, faltam R$ 6 de recarga.
  const r = evaluateMerchantDebit({ balanceCents: 1000, reservedCents: 900, amountCents: 1500 });
  assert.equal(r.allowed, false);
  assert.equal(r.availableAfterCents, -1400);
  assert.equal(r.missingCents, 600);
});

test('exemplo do Zill: saldo -8, recarga de R$ 50 (+45 créditos) → saldo R$ 37', () => {
  const r = rechargeOffset({ balanceCents: -800, reservedCents: 0, creditsCents: 4500 });
  assert.equal(r.offsetCents, 800);
  assert.equal(r.balanceAfterCents, 3700);
  assert.equal(r.availableAfterCents, 3700);
  // Depois da recarga, o débito que estava bloqueado cabe.
  const debit = evaluateMerchantDebit({
    balanceCents: r.balanceAfterCents, reservedCents: 0, amountCents: 1500,
  });
  assert.equal(debit.allowed, true);
});

test('recarga menor que o negativo abate parcial e segue negativa', () => {
  const r = rechargeOffset({ balanceCents: -800, reservedCents: 0, creditsCents: 500 });
  assert.equal(r.offsetCents, 500);
  assert.equal(r.balanceAfterCents, -300);
});

test('migration: bloqueia sem debitar nem pagar, justificativa pendente', () => {
  assert.match(sql, /merchant_negative_floor_cents\(\)[\s\S]*?-800/);
  assert.match(sql, /v_missing := greatest\(0,/);
  assert.match(sql, /if v_missing > 0 then/);
  assert.match(sql, /'status', 'pending_negative_cap', 'paid', false/);
  assert.match(sql, /support\.route_justification_blocked_negative_cap/);
  assert.match(sql, /route_justification_negative_cap/);
  // Sem débito parcial nem absorção pela GO.
  assert.doesNotMatch(sql, /negative_cap_writeoff/);
  assert.doesNotMatch(sql, /v_writeoff/);
  assert.doesNotMatch(sql, /cap_merchant_negative/);
  // O retorno bloqueado vem antes de qualquer débito/pagamento.
  assert.ok(sql.indexOf('pending_negative_cap') < sql.indexOf("'credit-justification:'"));
  assert.ok(sql.indexOf('pending_negative_cap') < sql.indexOf("'earning:'"));
  // Dentro do teto: débito integral e pagamento uma única vez.
  assert.match(sql, /v_balance := v_balance - d\.price_total_cents;/);
  assert.match(sql, /'courier_earning', d\.courier_payout_cents/);
  assert.match(sql, /'earning:' \|\| d\.id/);
});

test('recarga: abatimento explícito no extrato e na notificação', () => {
  assert.match(rechargeTs, /rechargeOffset\(\{/);
  assert.match(rechargeTs, /abateu \$\{formatBRL\(offset\.offsetCents\)\} do saldo negativo; saldo final/);
  assert.match(rechargeTs, /abateram \$\{formatBRL\(offset\.offsetCents\)\} do seu saldo negativo e seu saldo final é/);
});

test('outros caminhos: admin nunca negativa; chargeback fora do teto de propósito', () => {
  assert.match(adminTs, /after < Math\.max\(reserved, MERCHANT_NEGATIVE_FLOOR_CENTS\)/);
  assert.match(sql, /estorno\/chargeback de recarga \(refundRecharge, TS\): fora do teto/);
});

test('telas: limite explicado, abatimento no resumo e suporte vê o bloqueio', () => {
  assert.match(monetizationLib, /MERCHANT_NEGATIVE_FLOOR_CENTS = -800/);
  assert.match(monetizationLib, /Saldo negativo no limite de -R\$ 8,00/);
  assert.match(monetizationLib, /desconta o negativo automaticamente/);
  assert.match(financePage, /negativeBalanceMessage\(balance\)/);
  assert.match(rechargeSection, /negativeBalanceMessage\(availableCents\)/);
  assert.match(rechargeSection, /Abatimento automático do negativo/);
  assert.match(rechargeSection, /Saldo final após a recarga/);
  assert.match(adminSupport, /pending_negative_cap/);
  assert.match(adminSupport, /Aprovação bloqueada pelo teto de saldo negativo \(-R\$ 8,00\)/);
});
