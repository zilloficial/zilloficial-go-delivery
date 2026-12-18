// Mais de uma entrega ativa por motoboy, cobrada e paga por entrega.
// Sem Postgres no ambiente: valida o contrato da migration 0032 e que
// cobrança/ganho continuam por corrida (0021 reserva/débito, 0010 ganho).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const sql = readFileSync(new URL('../migrations/0032_multi_entrega.sql', import.meta.url), 'utf8');
const reserve = readFileSync(new URL('../migrations/0021_recharge_reserve.sql', import.meta.url), 'utf8');
const earning = readFileSync(new URL('../migrations/0010_immediate_earnings_no_code.sql', import.meta.url), 'utf8');
const courierRoutes = readFileSync(new URL('../src/routes/courier.ts', import.meta.url), 'utf8');
const adminRoutes = readFileSync(new URL('../src/routes/admin.ts', import.meta.url), 'utf8');

test('limite padrão 3, configurável, sem índice de uma ativa só', () => {
  assert.match(sql, /'max_active_deliveries', '3'::jsonb/);
  assert.match(sql, /least\(greatest\(public\.setting_int\('max_active_deliveries', 3\), 1\), 10\)/);
  assert.match(sql, /drop index if exists public\.deliveries_one_active_per_courier/);
  assert.match(adminRoutes, /max_active_deliveries: \{ min: 1, max: 10, def: 3 \}/);
});

test('despacho e pendentes aceitam quem está abaixo do limite', () => {
  const dispatch = sql.split('function public.dispatch_delivery')[1].split('function public.my_pending_deliveries')[0];
  const pending = sql.split('function public.my_pending_deliveries')[1].split('function public.accept_pending_delivery')[0];
  assert.match(dispatch, /public\.courier_can_take_more\(c\.id\)/);
  assert.match(pending, /public\.courier_can_take_more\(c\.id\)/);
  assert.doesNotMatch(dispatch + pending, /not exists \(select 1 from public\.deliveries x/);
  // Elegibilidade continua: online, assinatura/nível, CNH, GPS recente.
  assert.match(dispatch, /courier_subscription_eligible\(c\.id\)/);
  assert.match(pending, /courier_has_valid_cnh\(c\.id\)/);
});

test('aceitar a segunda com uma ativa: limite travado nos dois aceites', () => {
  for (const fn of ['accept_pending_delivery', 'accept_delivery_offer']) {
    const body = sql.split(`function public.${fn}`)[1].split('create or replace function')[0];
    assert.match(body, /from public\.couriers where id = v_uid for update/);
    assert.match(body, /if not public\.courier_can_take_more\(v_uid\) then\s+raise exception 'courier_busy'/);
    // Aceite exclusivo por corrida continua.
    assert.match(body, /status = 'searching' and courier_id is null/);
  }
});

test('cobrança separada por lojista/corrida e ganho soma cada entrega', () => {
  // Reserva e débito são por delivery_id, no valor daquela corrida.
  assert.match(reserve, /where delivery_id = p_delivery and status = 'reserved'/);
  assert.match(reserve, /'credit-debit:' \|\| p_delivery/);
  // Ganho creditado por entrega concluída, 100% do frete dela.
  assert.match(earning, /'courier_earning', d\.courier_payout_cents/);
  assert.match(earning, /available_cents = available_cents \+ d\.courier_payout_cents/);
});

test('/courier/me devolve todas as ativas e o limite', () => {
  assert.match(courierRoutes, /active_deliveries: activeDeliveries/);
  assert.match(courierRoutes, /max_active_deliveries: maxRow\?\.max \?\? 3/);
  assert.match(courierRoutes, /is_active_status\(status\)\s+order by queue_position asc nulls last, created_at asc/);
});
