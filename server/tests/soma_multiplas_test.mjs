// Soma e débito único das entregas múltiplas (exemplos do Zill):
// 8 + 12 + 15, 3 × 8 = 24, débito só na última, cancelamento reduz o
// total, tudo cancelado não debita, acerto idempotente (contrato SQL).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { batchTotals, shouldSettleBatch, batchSummaryText } from '../dist/deliveryBatch.js';

const sql = readFileSync(new URL('../migrations/20261229_soma_multiplas.sql', import.meta.url), 'utf8');
const woovi = readFileSync(new URL('../src/woovi.ts', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/deliveries.ts', import.meta.url), 'utf8');
const batchCard = readFileSync(new URL('../../src/components/BatchSummary.tsx', import.meta.url), 'utf8');
const sheet = readFileSync(new URL('../../src/pages/merchant/AddToRouteSheet.tsx', import.meta.url), 'utf8');
const request = readFileSync(new URL('../../src/pages/merchant/RequestDeliverySheet.tsx', import.meta.url), 'utf8');

const item = (code, cents, status = 'delivered') => ({
  code, status, price_total_cents: cents, courier_payout_cents: cents,
});

test('exemplo do Zill: 8 + 12 + 15 soma o total do lote', () => {
  const items = [item('GO1', 800), item('GO2', 1200), item('GO3', 1500)];
  assert.equal(batchTotals(items).totalCents, 3500);
  assert.equal(batchTotals(items).payoutTotalCents, 3500);
  assert.equal(batchSummaryText(items), '8,00 + 12,00 + 15,00');
});

test('exemplo do Zill: três corridas de R$ 8 = R$ 24 total', () => {
  assert.equal(batchTotals([item('A', 800), item('B', 800), item('C', 800)]).totalCents, 2400);
});

test('débito só na última: concluir 1ª e 2ª não acerta o lote', () => {
  assert.equal(shouldSettleBatch([item('A', 800), item('B', 1200, 'picked_up'), item('C', 1500, 'courier_assigned')]), false);
  assert.equal(shouldSettleBatch([item('A', 800), item('B', 1200), item('C', 1500, 'arrived_dropoff')]), false);
  assert.equal(shouldSettleBatch([item('A', 800), item('B', 1200), item('C', 1500)]), true);
  // Entrega única continua igual: concluiu, acerta.
  assert.equal(shouldSettleBatch([item('A', 800)]), true);
});

test('cancelamento no meio reduz o total; devolvida entra no acerto', () => {
  const items = [item('A', 800), item('B', 1200, 'cancelled'), item('C', 1500, 'returned')];
  assert.equal(batchTotals(items).totalCents, 2300);
  assert.equal(shouldSettleBatch(items), true);
});

test('tudo cancelado: total zero, nada debita', () => {
  const items = [item('A', 800, 'cancelled'), item('B', 1200, 'cancelled')];
  assert.equal(batchTotals(items).totalCents, 0);
  assert.equal(batchTotals(items).payableCount, 0);
});

test('contrato SQL: reserva pelo total, débito único e idempotência por lote', () => {
  assert.match(sql, /batch_id uuid/);
  assert.match(sql, /assign_delivery_batch/);
  assert.match(sql, /batch_deferred_at = coalesce\(batch_deferred_at, now\(\)\)/);
  assert.match(sql, /ainda tem entrega ativa: acerto espera a última/);
  assert.match(sql, /'credit-debit:batch:' \|\| p_batch/);
  assert.match(sql, /débito único dos créditos na última entrega/);
  assert.match(sql, /'earning:' \|\| d\.id/);
  assert.match(sql, /settle_batch_after_exit/);
  // Justificativa aprovada recoloca no lote sem debitar na hora.
  assert.match(sql, /deferred_to_batch/);
  assert.match(sql, /status = 'reserved', released_at = null/);
});

test('contrato: Woovi só credita no acerto do lote, todas de uma vez', () => {
  assert.match(woovi, /delivery\.batch_id && !delivery\.batch_settled_at/);
  assert.match(routes, /o\.batch_id = d\.batch_id/);
  assert.match(routes, /payout_total_cents/);
});

test('contrato: total visível para lojista e motoboy, reserva explicada', () => {
  assert.match(batchCard, /total reservado dos seus créditos/);
  assert.match(batchCard, /total que você recebe no fim/);
  assert.match(batchCard, /débito acontece uma única vez, ao confirmar a última entrega/);
  assert.match(sheet, /Novo total do lote/);
  assert.match(request, /fica <b>reservado<\/b> dos seus créditos/);
});
