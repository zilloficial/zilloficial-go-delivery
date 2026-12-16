// Receita GO da home do Admin: mensalidades + taxas de recarga.
// Antes era só platform_commissions (comissão antiga por corrida);
// mensalidade e taxa de recarga nem entravam. Sem Postgres no
// ambiente: valida o contrato da migration 0033.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const sql = readFileSync(new URL('../migrations/0033_receita_go_home.sql', import.meta.url), 'utf8');
const dash = readFileSync(new URL('../../src/pages/admin/AdminDashboard.tsx', import.meta.url), 'utf8');

test('receita = mensalidades pagas + taxas retidas das recargas, sem comissão legada', () => {
  assert.match(sql, /from public\.subscription_payments/);
  assert.match(sql, /sum\(fee_cents\) from public\.merchant_recharges/);
  assert.doesNotMatch(sql, /from public\.platform_commissions/);
  // Total é a soma das duas fontes, hoje e no mês (sem dupla contagem).
  assert.match(sql, /'revenue_today', \(v_rev_day->>'subscriptions'\)::bigint \+ \(v_rev_day->>'recharge_fees'\)::bigint/);
  assert.match(sql, /'revenue_month', \(v_rev_month->>'subscriptions'\)::bigint \+ \(v_rev_month->>'recharge_fees'\)::bigint/);
  assert.match(sql, /'revenue_today_subscriptions'/);
  assert.match(sql, /'revenue_today_recharge_fees'/);
});

test('estorno/chargeback sai da receita no dia em que acontece', () => {
  assert.match(sql, /status in \('refunded', 'chargeback'\)\s+and refunded_at >= p_from/);
  assert.match(sql, /status in \('confirmed', 'refunded', 'chargeback'\)\s+and paid_at >= p_from/);
  assert.match(sql, /status in \('confirmed', 'refunded', 'chargeback'\)\s+and credited_at >= p_from/);
});

test('corridas hoje é o pago aos motoboys, não receita da GO', () => {
  assert.match(sql, /'gmv_today', coalesce\(\(select sum\(courier_payout_cents\) from deliveries/);
  assert.match(dash, /Corridas hoje — motoboys/);
  assert.match(dash, /100% do frete, vai para os motoboys/);
  assert.doesNotMatch(dash, /Faturado hoje/);
});

test('home limpa: composição visível e pendência só quando existe', () => {
  assert.match(dash, /Mensalidades dos motoboys:/);
  assert.match(dash, /Taxas das recargas dos lojistas:/);
  assert.match(dash, /attention === 0/);
  assert.match(dash, /Tudo em dia, nada pendente/);
  assert.doesNotMatch(dash, /Aguardando aprovação/);
  assert.doesNotMatch(dash, /Estornos pendentes" value/);
});
