// Comunidade exclusiva por papel + avaliações (pedido do dono 2026-12-16).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DATABASE_URL ??= 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret';

const { audienceError, audienceForRole, averageStars, deliveryRatingTarget, validStars } =
  await import('../dist/community.js');
const migration = readFileSync(new URL('../migrations/0036_comunidade_avaliacoes.sql', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/community.ts', import.meta.url), 'utf8');

test('comunidade isolada por papel: lojista não entra na dos motoboys e vice-versa', () => {
  assert.equal(audienceForRole('merchant'), 'merchant');
  assert.equal(audienceForRole('courier'), 'courier');
  assert.equal(audienceForRole('admin'), null);
  assert.equal(audienceError('merchant', null), null);
  assert.equal(audienceError('merchant', 'merchant'), null);
  assert.match(audienceError('merchant', 'courier'), /exclusiva/);
  assert.match(audienceError('courier', 'merchant'), /exclusiva/);
  assert.ok(audienceError('admin', 'courier'));
});

test('servidor deriva o público do papel e post de outro público é invisível', () => {
  // audience vem do token (ownAudience), nunca do corpo da requisição.
  assert.match(routes, /audienceError\(req\.user!\.role/);
  assert.match(routes, /where cp\.audience = \$2 and cp\.hidden_at is null/);
  assert.match(routes, /where id = \$1 and audience = \$2 and hidden_at is null/);
  // Nome público sem dado pessoal: loja ou nome, nada de e-mail/telefone/CPF.
  assert.doesNotMatch(routes, /p\.email|p\.phone|p\.cpf/);
});

test('avaliação do app: uma por usuário editável, chega ao Admin com média e filtro', () => {
  assert.match(migration, /create table if not exists public\.app_ratings/);
  assert.match(migration, /user_id uuid primary key/);
  assert.match(routes, /on conflict \(user_id\) do update/);
  assert.match(routes, /app\.get\('\/admin\/app-ratings'/);
  assert.match(routes, /group by role/);
  assert.equal(averageStars(9, 2), 4.5);
  assert.equal(averageStars(0, 0), null);
  assert.ok(validStars(5) && !validStars(0) && !validStars(6) && !validStars(2.5));
});

test('avaliação mútua só entre as partes da entrega concluída/devolvida', () => {
  const d = { merchant_id: 'loja', courier_id: 'moto', status: 'delivered' };
  assert.deepEqual(deliveryRatingTarget(d, 'loja'), { rateeId: 'moto', raterRole: 'merchant' });
  assert.deepEqual(deliveryRatingTarget(d, 'moto'), { rateeId: 'loja', raterRole: 'courier' });
  assert.ok('error' in deliveryRatingTarget(d, 'terceiro'));
  assert.ok('error' in deliveryRatingTarget({ ...d, status: 'picked_up' }, 'loja'));
  assert.ok('error' in deliveryRatingTarget({ ...d, courier_id: null }, 'loja'));
  assert.equal(deliveryRatingTarget({ ...d, status: 'returned' }, 'loja').rateeId, 'moto');
  assert.match(migration, /unique \(delivery_id, rater_id\)/);
});

test('avaliação da entrega é definitiva: não sobrescreve, não apaga, não volta', () => {
  // Primeiro envio vale; conflito não atualiza (sem upsert na entrega).
  assert.match(routes, /on conflict \(delivery_id, rater_id\) do nothing/);
  assert.doesNotMatch(routes, /on conflict \(delivery_id, rater_id\) do update/);
  // Reenvio diferente recusado; igual é idempotente.
  assert.match(routes, /409, 'rating_already_sent'/);
  assert.match(routes, /existing\.stars === b\.stars/);
  // Apagar recusado até para o autor.
  assert.match(routes, /app\.delete\('\/deliveries\/:id\/rating'/);
  assert.match(routes, /403, 'rating_definitive'/);
  // Já avaliou: servidor não devolve a nota e o formulário não reaparece.
  assert.match(routes, /already_rated: true, rating: null/);
  // Admin continua vendo as avaliações como antes.
  assert.match(routes, /app\.get\('\/admin\/delivery-ratings'/);
});

test('avaliado só vê a própria média; Admin modera e responde como GO', () => {
  assert.match(routes, /app\.get\('\/me\/rating-summary'/);
  assert.match(routes, /app\.get\('\/admin\/community\/posts'/);
  assert.match(routes, /require_admin\('broadcast'\)/);
  assert.match(routes, /community\.hide/);
  assert.match(routes, /is_go\)\s*\n?\s*values \(\$1, \$2, \$3, true\)/);
  assert.match(routes, /app\.get\('\/admin\/delivery-ratings'/);
});

test('super admin acessa as duas comunidades; separação é só lojista × motoboy', () => {
  // Admin lista qualquer público (filtro opcional), modera e responde como GO.
  assert.match(routes, /q\.audience === 'merchant' \|\| q\.audience === 'courier'/);
  assert.match(routes, /app\.post\('\/admin\/community\/posts\/:id\/reply'/);
  const adminPage = readFileSync(new URL('../../src/pages/admin/AdminCommunity.tsx', import.meta.url), 'utf8');
  assert.match(adminPage, /Comunidade motoboys/);
  assert.match(adminPage, /Comunidade lojistas/);
  // E continua: lojista não vê motoboy, motoboy não vê lojista.
  assert.ok(audienceError('merchant', 'courier'));
  assert.ok(audienceError('courier', 'merchant'));
});
