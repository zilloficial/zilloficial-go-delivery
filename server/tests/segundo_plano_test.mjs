// Motoboy online em segundo plano (rode: npm run test:unit, em server/).
// Online = intenção persistida; painel/contagem/despacho usam a janela de
// presença (12 h padrão), não mais GPS de 120 s.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const sql = readFileSync(new URL('../migrations/20261226_motoboy_segundo_plano.sql', import.meta.url), 'utf8');
const merchant = readFileSync(new URL('../src/routes/merchant.ts', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../src/routes/admin.ts', import.meta.url), 'utf8');

test('janela de presença padrão 12 h, configurável', () => {
  assert.match(sql, /\('courier_online_max_age_s', '43200'::jsonb\)/);
  assert.match(sql, /function public\.courier_presence_window_s\(\)/);
  assert.match(admin, /courier_online_max_age_s: \{ min: 3600, max: 86400, def: 43200 \}/);
});

test('despacho e contagem usam presença, não GPS de 120 s', () => {
  const dispatch = sql.split('function public.dispatch_delivery')[1].split('function public.available_couriers_near')[0];
  assert.match(dispatch, /l\.recorded_at > now\(\) - make_interval\(secs => v_presence_age\)/);
  assert.doesNotMatch(dispatch, /make_interval\(secs => v_loc_age\)/);
  const near = sql.split('function public.available_couriers_near')[1].split('function public.my_pending_deliveries')[0];
  assert.match(near, /courier_presence_window_s\(\)/);
  const pending = sql.split('function public.my_pending_deliveries')[1];
  assert.match(pending, /courier_presence_window_s\(\)/);
  assert.doesNotMatch(pending, /courier_location_max_age_s/);
});

test('oferta em segundo plano tem prazo maior e push acorda', () => {
  assert.match(sql, /case when r\.gps_fresh then v_ttl else greatest\(v_ttl, 90\) end/);
  assert.match(sql, /notify_user\(r\.courier_id, 'new_offer'/);
});

test('expiração de segurança só após a janela, sem derrubar quem está em entrega', () => {
  const expire = sql.split('function public.expire_stale_courier_presence')[1].split('function public.dispatch_delivery')[0];
  assert.match(expire, /courier_presence_window_s\(\)/);
  assert.match(expire, /is_active_status\(d\.status\)/);
  assert.match(expire, /set is_online = false/);
});

test('painel do lojista lista online em segundo plano', () => {
  assert.match(merchant, /expire_stale_courier_presence\(\)/);
  assert.match(merchant, /l\.recorded_at > now\(\) - make_interval\(secs => public\.courier_presence_window_s\(\)\)/);
  assert.doesNotMatch(merchant, /courier_location_max_age_s/);
});
