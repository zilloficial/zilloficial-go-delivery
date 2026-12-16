import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.DATABASE_URL ??= 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret';

const routes = readFileSync(new URL('../src/routes/occurrences.ts', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/0034_ocorrencias.sql', import.meta.url), 'utf8');
const { canSeeOccurrence, canEscalateOccurrence, canResolveOccurrence, RETURN_REASONS } =
  await import('../dist/occurrences.js');
const { pushUrl } = await import('../dist/push.js');

const occ = {
  id: 'o1', delivery_id: 'd1', opened_by: 'motoboy1', opened_by_role: 'courier',
  merchant_id: 'lojista1', courier_id: 'motoboy1', target: 'merchant', status: 'open',
};

test('ocorrência só para o lojista certo: participantes veem, estranho não', () => {
  assert.equal(canSeeOccurrence(occ, 'motoboy1', 'courier'), true);
  assert.equal(canSeeOccurrence(occ, 'lojista1', 'merchant'), true);
  assert.equal(canSeeOccurrence(occ, 'outro-lojista', 'merchant'), false);
  assert.equal(canSeeOccurrence(occ, 'outro-motoboy', 'courier'), false);
  assert.equal(canSeeOccurrence(occ, 'admin1', 'admin'), true);
  // Abertura confere a corrida do próprio motoboy/lojista no servidor.
  assert.match(routes, /delivery\.courier_id === uid/);
  assert.match(routes, /delivery\.merchant_id === uid/);
  assert.match(routes, /target = role === 'courier' \? 'merchant' : 'support'/);
});

test('escalação: só o lojista da ocorrência, e vai ao suporte com histórico', () => {
  assert.equal(canEscalateOccurrence(occ, 'lojista1', 'merchant'), true);
  assert.equal(canEscalateOccurrence(occ, 'outro', 'merchant'), false);
  assert.equal(canEscalateOccurrence(occ, 'motoboy1', 'courier'), false);
  assert.equal(canEscalateOccurrence({ ...occ, status: 'escalated' }, 'lojista1', 'merchant'), false);
  assert.match(routes, /status = 'escalated'/);
  assert.match(routes, /notifySupport\(db, 'Ocorrência escalada pelo lojista'/);
  // Resolver: lojista enquanto está com ele; Admin só no suporte.
  assert.equal(canResolveOccurrence(occ, 'lojista1', 'merchant'), true);
  assert.equal(canResolveOccurrence(occ, 'admin1', 'admin'), false);
  assert.equal(canResolveOccurrence({ ...occ, target: 'support', status: 'escalated' }, 'admin1', 'admin'), true);
});

test('devolvida debita o lojista e paga o motoboy, sem estorno automático', () => {
  for (const r of ['recipient_absent', 'wrong_address', 'recipient_refused', 'product_problem']) {
    assert.ok(RETURN_REASONS.includes(r), r);
  }
  // Motoboy confirma a devolução na loja; liquidação igual à entrega.
  assert.match(migration, /function public\.courier_confirm_return/);
  assert.match(migration, /status = 'returned'[\s\S]*perform public\.settle_delivery/);
  // Débito definitivo da reserva também na devolvida, descrito como devolvida.
  assert.match(migration, /'delivery_debit', -r\.amount_cents/);
  assert.match(migration, /devolvida à loja — débito dos créditos/);
  assert.match(migration, /\(devolvida à loja\)/);
  assert.match(migration, /'courier_earning', d\.courier_payout_cents/);
  // Nada de estorno/liberação de reserva no caminho da devolução.
  assert.doesNotMatch(migration, /refund_app_credits|delivery_release|delivery_refund/);
  assert.match(routes, /confirm-return-courier/);
});

test('notificação de ocorrência abre a tela certa por papel', () => {
  assert.equal(pushUrl('occurrence', 'merchant', { occurrence_id: 'x' }), '/lojista/ocorrencias?ocorrencia=x');
  assert.equal(pushUrl('occurrence', 'courier', { occurrence_id: 'x' }), '/entregador/ocorrencias?ocorrencia=x');
  assert.equal(pushUrl('occurrence', 'admin', { occurrence_id: 'x' }), '/admin/ocorrencias?ocorrencia=x');
});
