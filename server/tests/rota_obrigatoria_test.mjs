// Rota obrigatória após a coleta: desvio avisa, persistindo cancela com
// estorno e R$ 0; GPS ruim isolado nunca cancela; carregando uma entrega
// não coleta outra. Avaliação pura (dist) + contrato da migration/telas.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DEVIATION_DEFAULTS, emptyDeviationState, evaluateDeviation,
} from '../dist/routeDeviation.js';

const sql = readFileSync(new URL('../migrations/20261227_rota_obrigatoria.sql', import.meta.url), 'utf8');
const courierPage = readFileSync(new URL('../../src/pages/courier/CourierDelivery.tsx', import.meta.url), 'utf8');
const merchantPage = readFileSync(new URL('../../src/pages/merchant/DeliveryTracking.tsx', import.meta.url), 'utf8');
const adminSupport = readFileSync(new URL('../../src/pages/admin/AdminSupport.tsx', import.meta.url), 'utf8');
const courierRoutes = readFileSync(new URL('../src/routes/courier.ts', import.meta.url), 'utf8');
const rechargeTs = readFileSync(new URL('../src/recharge.ts', import.meta.url), 'utf8');
const deliveriesTs = readFileSync(new URL('../src/routes/deliveries.ts', import.meta.url), 'utf8');
const rechargeSection = readFileSync(new URL('../../src/pages/merchant/RechargeSection.tsx', import.meta.url), 'utf8');

// Rota reta de ~3 km para o leste em Sorriso/MT.
const route = [{ lat: -12.5425, lng: -55.7211 }, { lat: -12.5425, lng: -55.6935 }];
const onRoute = (lng) => ({ lat: -12.5425, lng, accuracyM: 10 });
const offRoute = (lng) => ({ lat: -12.5425 + 0.009, lng, accuracyM: 10 }); // ~1 km ao norte
const cfg = DEVIATION_DEFAULTS;
const T0 = 1_700_000_000_000;

function feed(points) {
  let state = emptyDeviationState();
  const actions = [];
  for (const [dtS, p] of points) {
    const r = evaluateDeviation(state, p, route, 3000, cfg, T0 + dtS * 1000);
    state = r.state;
    actions.push(r.action);
  }
  return { state, actions };
}

test('na rota ou dentro da tolerância: nunca avisa nem cancela', () => {
  const { actions } = feed([[0, onRoute(-55.72)], [60, onRoute(-55.71)], [300, onRoute(-55.70)]]);
  assert.deepEqual(actions, ['none', 'none', 'none']);
  // ~200 m fora (dentro dos 300 m): tolerado mesmo por muito tempo.
  const near = { lat: -12.5425 + 0.0018, lng: -55.71, accuracyM: 10 };
  assert.deepEqual(feed([[0, near], [600, near]]).actions, ['none', 'none']);
});

test('desvio persistente: avisa aos 2 min e cancela 3 min após o aviso', () => {
  const { actions, state } = feed([
    [0, offRoute(-55.72)], [60, offRoute(-55.715)], [130, offRoute(-55.71)],
    [200, offRoute(-55.705)], [320, offRoute(-55.70)],
  ]);
  assert.deepEqual(actions, ['none', 'none', 'warn', 'none', 'cancel']);
  assert.ok(state.maxOffRouteM > 900);
});

test('voltou para a rota depois do aviso: episódio zera, sem cancelamento', () => {
  const { actions, state } = feed([
    [0, offRoute(-55.72)], [60, offRoute(-55.715)], [130, offRoute(-55.71)],
    [200, onRoute(-55.705)], [600, onRoute(-55.70)],
  ]);
  assert.deepEqual(actions, ['none', 'none', 'warn', 'none', 'none']);
  assert.equal(state.warnedAtMs, null);
  assert.equal(state.points, 0);
});

test('GPS ruim isolado não conta nem reseta; silêncio não cancela', () => {
  const bad = { lat: -12.50, lng: -55.60, accuracyM: 200 };
  const noAcc = { lat: -12.50, lng: -55.60, accuracyM: null };
  const { actions, state } = feed([[0, bad], [600, noAcc], [1200, bad]]);
  assert.deepEqual(actions, ['none', 'none', 'none']);
  assert.equal(state.points, 0);
  // Um único ponto bom fora da rota, mesmo após muito tempo: sem aviso.
  assert.deepEqual(feed([[0, offRoute(-55.72)], [3600, offRoute(-55.71)]]).actions, ['none', 'none']);
});

test('sem polyline planejada não monitora', () => {
  const r = evaluateDeviation(emptyDeviationState(), offRoute(-55.72), [], 3000, cfg, T0);
  assert.equal(r.action, 'none');
  assert.equal(r.offRouteM, null);
});

test('migration: tolerâncias, fila ordenada e ciência registrada', () => {
  assert.match(sql, /'route_deviation_tolerance_m', '300'::jsonb/);
  assert.match(sql, /'route_deviation_warn_after_s', '120'::jsonb/);
  assert.match(sql, /'route_deviation_cancel_after_s', '180'::jsonb/);
  assert.match(sql, /'delivery_deadline_minutes', '30'::jsonb/);
  // Coletar a fila é o fluxo normal: posição na ordem da coleta, sem bloqueio.
  assert.doesNotMatch(sql, /carrying_another_delivery/);
  assert.match(sql, /coalesce\(max\(o\.queue_position\), 0\) \+ 1/);
  assert.match(sql, /route_ack_at = case when p_to = 'picked_up'/);
  // Relógio só da entrega da vez: leg_started_at nasce na 1ª e na promoção.
  assert.match(sql, /leg_started_at = case when p_to = 'picked_up' and not exists/);
  assert.match(sql, /promote_next_queue_leg/);
  assert.match(sql, /order by o\.queue_position asc nulls last/);
});

test('cancelamento por desvio: estorno integral, R$ 0 e auditoria com trilha', () => {
  const cancel = sql.split('function public.cancel_delivery_route_deviation')[1];
  assert.match(cancel, /status = 'picked_up'/); // só carregando; devolução/ocorrência fora
  assert.match(cancel, /refund_app_credits\(p_delivery\)/);
  assert.match(cancel, /'courier_payout_cents', 0/);
  assert.match(cancel, /system\.cancel_route_deviation/);
  assert.doesNotMatch(cancel, /settle_delivery/);
  const warn = sql.split('function public.route_deviation_warn')[1].split('function public.cancel')[0];
  assert.match(warn, /Você saiu da rota da entrega/);
  assert.match(warn, /notify_user\(d\.courier_id/);
});

test('servidor monitora a cada GPS e telas avisam entregador e lojista', () => {
  assert.match(courierRoutes, /watchCourierRoute\(db, req\.user!\.id/);
  assert.match(courierPage, /Rota obrigatória e prazo de 30 minutos:/);
  assert.match(courierPage, /Desviar do caminho ou passar do prazo cancela esta corrida, estorna o lojista e você não recebe nada por ela/);
  assert.match(courierPage, /Você saiu da rota da entrega/);
  assert.match(merchantPage, /Cancelada por desvio de rota/);
  assert.match(merchantPage, /valor foi estornado para os seus créditos/);
});

test('prazo de 30 min por perna: lembretes, estouro, estorno e R$ 0', () => {
  const tick = sql.split('function public.delivery_deadline_tick')[1].split('function public.courier_confirm_physical')[0];
  assert.match(tick, /setting_int\('delivery_deadline_minutes', 30\)/);
  assert.match(tick, /leg_started_at is not null/); // só a da vez tem relógio
  assert.match(tick, /Faltam 10 minutos/);
  assert.match(tick, /Faltam 5 minutos/);
  assert.match(tick, /cancel_kind = 'deadline'/);
  assert.match(tick, /refund_app_credits\(d\.id\)/);
  assert.match(tick, /você não recebe por esta entrega, mesmo concluindo/);
  assert.doesNotMatch(tick, /settle_delivery/);
});

test('concluir depois do estouro registra o físico sem pagar nem desfazer estorno', () => {
  const phys = sql.split('function public.courier_confirm_physical_delivery')[1];
  assert.match(phys, /cancel_kind not in \('deadline', 'route_deviation'\)/);
  assert.match(phys, /physically_delivered_at = now\(\)/);
  assert.doesNotMatch(phys, /settle_delivery|refund_app_credits/);
  assert.match(courierPage, /Entreguei fisicamente \(sem pagamento\)/);
  assert.match(courierPage, /Passou de 30 minutos/);
});

test('três entregas: relógios sequenciais, estouro da 2ª não derruba a 3ª', () => {
  // A promoção zera o relógio da próxima ao concluir/cancelar a da vez;
  // o tick só enxerga quem tem leg_started_at (a cabeça da fila).
  const promote = sql.split('function public.promote_next_queue_leg')[1];
  assert.match(promote, /new\.status in \('delivered', 'cancelled', 'returned'\)/);
  assert.match(promote, /leg_started_at = now\(\)/);
  assert.match(promote, /o\.leg_started_at is null/);
  assert.match(promote, /limit 1/);
  // Ordem exibida ao entregador (1ª, 2ª, 3ª) e prazo da atual.
  assert.match(courierPage, /queue_position \?\? i \+ 1/);
  assert.match(courierPage, /Prazo desta entrega: até/);
  assert.match(courierPage, /cada uma tem seus 30 minutos, na ordem/);
  assert.match(merchantPage, /Cancelada por prazo/);
});

test('justificativa com foto cria chamado; sem foto não envia', () => {
  const open = sql.split('function public.courier_open_route_justification')[1].split('function public.decide_route_justification')[0];
  assert.match(open, /photo_required/);
  assert.match(sql, /photo_path text not null/);
  assert.match(sql, /reason in \('blitz', 'acidente', 'rua_fechada', 'outro'\)/);
  assert.match(open, /interval '24 hours'/);
  assert.match(courierPage, /Precisou desviar da rota/);
  assert.match(courierPage, /Tire uma foto de onde você está e justifique para o suporte liberar o valor/);
  assert.match(courierPage, /A foto do local é obrigatória/);
});

test('aprovar debita lojista e paga motoboy uma única vez; negar mantém estorno', () => {
  const decide = sql.split('function public.decide_route_justification')[1];
  assert.match(decide, /require_admin\('support'\)/);
  assert.doesNotMatch(decide, /merchant_insufficient_credits/);
  // Teto do negativo: -R$ 8,00, não mais que isso.
  assert.match(decide, /v_balance - d\.price_total_cents < -800/);
  assert.match(decide, /merchant_negative_limit/);
  assert.match(decide, /'credit-justification:' \|\| d\.id/);
  assert.match(decide, /'earning:' \|\| d\.id/);
  assert.match(decide, /on conflict \(idempotency_key\) do nothing/);
  assert.match(decide, /justification_already_decided/);
  assert.match(decide, /support\.approve_route_justification/);
  assert.match(decide, /support\.deny_route_justification/);
  // Durante o aviso, aprovar libera sem cancelar e reinicia o relógio.
  assert.match(decide, /route_deviation_warned_at = null/);
  assert.match(decide, /leg_started_at = now\(\)/);
  assert.match(adminSupport, /Desvios justificados/);
  assert.match(adminSupport, /Aprovar e liberar valor/);
});

test('saldo insuficiente dentro do teto: fica negativo, recarga desconta, chamada barrada', () => {
  const decide = sql.split('function public.decide_route_justification')[1];
  // Sem bloqueio por saldo: debita mesmo assim (carteira pode ficar
  // negativa — constraint de saldo >= 0 já caiu na 0021) e paga o
  // motoboy uma única vez pelas chaves idempotentes.
  assert.doesNotMatch(decide, /merchant_insufficient_credits/);
  // Teto do negativo: -R$ 8,00, não mais que isso.
  assert.match(decide, /v_balance - d\.price_total_cents < -800/);
  assert.match(decide, /merchant_negative_limit/);
  assert.match(decide, /balance_cents = balance_cents - d\.price_total_cents/);
  assert.match(decide, /Seu saldo ficou negativo/);
  assert.match(decide, /merchant_balance_cents/);
  // Recarga desconta o negativo automaticamente, com abatimento
  // explícito (teto de -R$ 8,00 na 20261228; exemplo -8 + 45 = 37).
  assert.match(rechargeTs, /rechargeOffset\(\{/);
  assert.match(rechargeTs, /abateu \$\{formatBRL\(offset\.offsetCents\)\} do saldo negativo/);
  // Chamada continua barrada com saldo negativo/zerado, mostrando quanto falta.
  assert.match(deliveriesTs, /if \(available < totalCents\)/);
  assert.match(deliveriesTs, /Faltam \$\{fmt\(totalCents - available\)\}/);
  // Carteira do lojista mostra o negativo sem esconder.
  assert.match(rechargeSection, /negativeBalanceMessage\(availableCents\)/); // teto de -R$ 8,00 (20261228)
  assert.match(rechargeSection, /availableCents < 0/);
});
