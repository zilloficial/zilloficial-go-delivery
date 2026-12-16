// Aba Pendentes + oferta rápida (rode: npm run test:unit, em server/).
// Sem Postgres no ambiente: valida o contrato da migration 0029 e os
// intervalos do worker/rotas — o SQL segue o padrão das funções existentes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const sql = readFileSync(new URL('../migrations/0029_pendentes.sql', import.meta.url), 'utf8');
const workers = readFileSync(new URL('../src/workers.ts', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/courier.ts', import.meta.url), 'utf8');

test('raio de despacho abre rápido: 3 km na hora, 6 km aos 5 s, 10 km aos 10 s', () => {
  assert.match(sql, /p_elapsed_s < 5 then 3000/);
  assert.match(sql, /p_elapsed_s < 10 then 6000/);
  assert.doesNotMatch(sql, /p_elapsed_s < 15 then 2000/);
});

test('dispatch_tick roda a cada 2 s (antes 5 s)', () => {
  assert.match(workers, /job\('dispatch_tick', 2_000,/);
});

test('pendentes lista searching aceitável, sem depender de oferta vigente', () => {
  assert.match(sql, /create or replace function public\.my_pending_deliveries\(\)/);
  assert.match(sql, /d\.status = 'searching' and d\.courier_id is null/);
  assert.match(sql, /courier_subscription_eligible\(c\.id\)/);
  // Timer vencido não tira da aba: nada de expires_at > now() na listagem.
  const listing = sql.split('function public.my_pending_deliveries')[1].split('function public.accept_pending_delivery')[0];
  assert.doesNotMatch(listing, /expires_at > now\(\)/);
  // Recusou nesta rodada não volta para a aba dele.
  assert.match(listing, /o\.status = 'rejected'/);
});

test('aceite pela aba é atômico e quem perde recebe already_taken', () => {
  assert.match(sql, /create or replace function public\.accept_pending_delivery/);
  assert.match(sql, /for update/);
  assert.match(sql, /d\.courier_id is not null and d\.courier_id <> v_uid[\s\S]*?'already_taken'/);
  assert.match(sql, /d\.status = 'cancelled'[\s\S]*?'delivery_cancelled'/);
  // Aceitou: ofertas dos outros somem (superseded).
  assert.match(sql, /set status = 'superseded'[\s\S]*?where delivery_id = d\.id and status = 'pending'/);
});

test('clique no fim do timer não se perde: oferta expirada com busca aberta aceita', () => {
  assert.match(sql, /o\.status not in \('pending', 'expired'\)/);
});

test('rotas da aba Pendentes existem e exigem elegibilidade', () => {
  assert.match(routes, /app\.get\('\/courier\/pending-deliveries'/);
  assert.match(routes, /app\.post\('\/courier\/pending-deliveries\/:id\/accept'/);
  assert.match(routes, /accept_pending_delivery\(\$1\)/);
});
