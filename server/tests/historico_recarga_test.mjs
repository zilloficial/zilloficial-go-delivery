// Histórico de recargas do lojista (rode: npm run test:unit, em server/).
// Relato do dono 2026-12-15: cancelada sumia e a aguardando confirmação
// "zerava". Contrato: histórico sem filtro de status, mais recente
// primeiro, pendente vencida vira 'expired' na leitura.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const routes = readFileSync(new URL('../src/routes/monetization.ts', import.meta.url), 'utf8');
const history = routes.split("app.get('/merchant/recharge/history'")[1].split('app.get')[0];

test('histórico lista todos os status (cancelada e pendente aparecem)', () => {
  assert.match(history, /from public\.merchant_recharges where merchant_id = \$1/);
  // Sem filtro de status no WHERE (o case de expiração é leitura, não filtro).
  assert.doesNotMatch(history, /where merchant_id = \$1\s+and/i);
  assert.match(history, /order by created_at desc, id desc limit \$2 offset \$3/);
  assert.match(history, /checkout_url, expires_at/);
});

test('pendente com link vencido vira expired na leitura, sem sumir', () => {
  assert.match(history, /case when status = 'pending' and expires_at is not null and expires_at <= now\(\)\s+then 'expired' else status end as status/);
});

test('última recarga também mostra status honesto (cancelada/expirada)', () => {
  const options = routes.split("app.get('/merchant/recharge/options'")[1].split('app.post')[0];
  assert.match(options, /then 'expired' else status end as status/);
  assert.match(options, /checkout_url, expires_at/);
});
