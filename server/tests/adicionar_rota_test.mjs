// Adicionar entrega na mesma rota: mesma rota entra na fila na ordem,
// fora da rota recusa, preço pelo trecho adicional com mínimo da tabela,
// relógio da atual intacto e entregador notificado (contrato).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { evaluateSameRoute, insertIntoQueue } from '../dist/sameRoute.js';
import { calculatePrice } from '../dist/pricing.js';

const sql = readFileSync(new URL('../migrations/20261228_adicionar_mesma_rota.sql', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/deliveries.ts', import.meta.url), 'utf8');
const watch = readFileSync(new URL('../src/routeWatch.ts', import.meta.url), 'utf8');
const sheet = readFileSync(new URL('../../src/pages/merchant/AddToRouteSheet.tsx', import.meta.url), 'utf8');
const tracking = readFileSync(new URL('../../src/pages/merchant/DeliveryTracking.tsx', import.meta.url), 'utf8');
const courierPage = readFileSync(new URL('../../src/pages/courier/CourierDelivery.tsx', import.meta.url), 'utf8');

const tol = { maxExtraM: 1000, maxExtraPct: 20 };

test('destino no caminho: mesma rota, entra antes da atual', () => {
  // Rota cobrada 3 km; novo destino no meio: combinada 3,2 km (+200 m).
  const r = evaluateSameRoute({
    baseDistanceM: 3000, viaNewFirstM: 3200, viaAnchorFirstM: 4600, ...tol,
  });
  assert.equal(r.sameRoute, true);
  assert.equal(r.extraM, 200);
  assert.equal(r.insertion, 'before_anchor');
});

test('destino logo depois: mesma rota, entra depois da atual', () => {
  const r = evaluateSameRoute({
    baseDistanceM: 3000, viaNewFirstM: 5200, viaAnchorFirstM: 3600, ...tol,
  });
  assert.equal(r.sameRoute, true);
  assert.equal(r.extraM, 600);
  assert.equal(r.insertion, 'after_anchor');
});

test('fora da rota: recusa quando o trecho adicional passa da tolerância', () => {
  // +2,5 km numa rota de 3 km: tolerado é max(1 km, 20% = 600 m) = 1 km.
  const r = evaluateSameRoute({
    baseDistanceM: 3000, viaNewFirstM: 5500, viaAnchorFirstM: 5800, ...tol,
  });
  assert.equal(r.sameRoute, false);
  assert.equal(r.extraM, 2500);
  assert.equal(r.allowedExtraM, 1000);
});

test('rota longa: vale o percentual quando ele é maior que 1 km', () => {
  // Rota de 10 km: tolerado 2 km (20%); +1,8 km entra, +2,1 km não.
  assert.equal(evaluateSameRoute({
    baseDistanceM: 10000, viaNewFirstM: 11800, viaAnchorFirstM: 13000, ...tol,
  }).sameRoute, true);
  assert.equal(evaluateSameRoute({
    baseDistanceM: 10000, viaNewFirstM: 12100, viaAnchorFirstM: 13000, ...tol,
  }).sameRoute, false);
});

test('fila ordenada: adicionada entra na posição geográfica sem mover as outras', () => {
  assert.deepEqual(
    insertIntoQueue(['a', 'b', 'c'], 'b', 'nova', 'before_anchor'),
    ['a', 'nova', 'b', 'c']);
  assert.deepEqual(
    insertIntoQueue(['a', 'b', 'c'], 'b', 'nova', 'after_anchor'),
    ['a', 'b', 'nova', 'c']);
  assert.deepEqual(insertIntoQueue(['a'], 'sumiu', 'nova', 'after_anchor'), ['a', 'nova']);
});

test('preço pelo trecho adicional com o mínimo da tabela (R$ 8–15)', () => {
  const settings = {
    base_fare_cents: 800, included_distance_m: 2000, per_km_cents: 100,
    tier1_km: 14, tier1_per_km_cents: 100, tier2_per_km_cents: 150,
    max_fare_cents: 1500, platform_fee_bps: 0,
  };
  // Desvio de 200 m: mínimo de R$ 8,00, 100% do entregador.
  const small = calculatePrice(200, settings);
  assert.equal(small.total_cents, 800);
  assert.equal(small.courier_payout_cents, 800);
  // Trecho adicional maior continua dentro do teto por entrega.
  assert.ok(calculatePrice(9000, settings).total_cents <= 1500);
});

test('contrato: reserva, fila, notificação e relógio da atual intacto', () => {
  // Cotação e criação próprias, sem busca nova (entregador já aceitou).
  assert.match(routes, /add-to-route\/quote/);
  assert.match(routes, /'courier_assigned',now\(\),\$4/);
  assert.match(routes, /added_to_delivery_id/);
  assert.doesNotMatch(routes.split('add-to-route')[2] ?? '', /start_search/);
  // Reserva de créditos igual à chamada; saldo insuficiente bloqueia.
  assert.match(routes, /delivery_credit_reservations/);
  assert.match(routes, /insufficient_credits/);
  // Fila renumerada sem tocar leg_started_at de quem carrega.
  assert.match(routes, /insertIntoQueue/);
  assert.match(routes, /leg_started_at de quem/);
  // Entregador notificado na hora, com saída sem penalidade.
  assert.match(routes, /Nova entrega adicionada na sua rota/);
  assert.match(courierPage, /Recusar só esta entrega adicionada \(sem penalidade\)/);
  // Coleta preserva posição planejada; recusar limpa a fila do anterior.
  assert.match(sql, /coalesce\(queue_position/);
  assert.match(sql, /queue_position = null/);
  assert.match(sql, /same_route_max_extra_m/);
  // Ir buscar a coleta autorizada não conta como desvio da atual.
  assert.match(watch, /added_to_delivery_id = \$2/);
  assert.match(watch, /leg_started_at is null/);
});

test('contrato: lojista vê preço, recusa fora da rota e chamada normal', () => {
  assert.match(tracking, /Adicionar entrega nesta rota/);
  assert.match(sheet, /Verificar se é a mesma rota/);
  assert.match(sheet, /É a mesma rota!/);
  assert.match(sheet, /Fora da rota atual/);
  assert.match(sheet, /Chamar outro motoboy/);
  assert.match(sheet, /trecho adicional/);
});
