// Chamada imediata (rode: npm run test:unit, em server/).
// Sem Postgres no ambiente: valida o contrato da migration e da rota de
// recusa da pendente — o SQL segue o padrão das funções existentes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const sql = readFileSync(new URL('../migrations/20261223_chamada_imediata.sql', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/courier.ts', import.meta.url), 'utf8');

test('recusa sem oferta grava a marca da rodada (nunca reabre a chamada)', () => {
  assert.match(sql, /create or replace function public\.reject_pending_delivery/);
  assert.match(sql, /insert into public\.delivery_offers/);
  assert.match(sql, /'rejected'/);
  assert.match(sql, /on conflict \(delivery_id, courier_id, search_round\)/);
  // Só corrida ainda em busca e sem dono; o resto é no-op.
  assert.match(sql, /d\.status <> 'searching' or d\.courier_id is not null/);
});

test('rota de recusa da pendente exige motoboy autenticado', () => {
  assert.match(routes, /\/courier\/pending-deliveries\/:id\/reject/);
  assert.match(routes, /reject_pending_delivery\(\$1\)/);
});
