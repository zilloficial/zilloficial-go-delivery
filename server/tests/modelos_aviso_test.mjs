// Biblioteca de modelos de aviso: público travado por modelo.
// Pix/repasse é só motoboy, nunca lojista; só o geral vai para todos.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DATABASE_URL ??= 'postgres://x:x@localhost:5432/x';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret';

const { BROADCAST_TEMPLATES, broadcastTemplate, templateAudienceError } = await import('../dist/broadcast.js');
const migration = readFileSync(new URL('../migrations/0031_modelos_aviso.sql', import.meta.url), 'utf8');
const adminRoutes = readFileSync(new URL('../src/routes/admin.ts', import.meta.url), 'utf8');

test('biblioteca tem modelos de motoboy, lojista e um geral', () => {
  const by = (a) => BROADCAST_TEMPLATES.filter((t) => t.audience === a);
  assert.ok(by('couriers').length >= 7);
  assert.ok(by('merchants').length >= 4);
  assert.equal(by('all').length, 1);
  for (const t of BROADCAST_TEMPLATES) {
    assert.ok(t.title.length >= 3 && t.title.length <= 80, t.id);
    assert.ok(t.body.length >= 3 && t.body.length <= 500, t.id);
    if (t.audience === 'couriers') assert.match(t.link ?? '', /^\/entregador/, t.id);
    if (t.audience === 'merchants') assert.match(t.link ?? '', /^\/lojista/, t.id);
  }
});

test('trava: modelo Pix/repasse não vai para lojista nem para todos', () => {
  const pix = broadcastTemplate('motoboy-pix-repasse');
  assert.equal(templateAudienceError(pix.id, 'couriers', pix.link), null);
  assert.match(templateAudienceError(pix.id, 'merchants', pix.link), /só para motoboy/);
  assert.match(templateAudienceError(pix.id, 'all', pix.link), /só para motoboy/);
});

test('trava: modelo de lojista não vai para motoboy; geral só para todos', () => {
  const saldo = broadcastTemplate('lojista-saldo');
  assert.equal(templateAudienceError(saldo.id, 'merchants', saldo.link), null);
  assert.match(templateAudienceError(saldo.id, 'couriers', saldo.link), /só para lojista/);
  const geral = broadcastTemplate('geral-manutencao');
  assert.equal(templateAudienceError(geral.id, 'all', null), null);
  assert.ok(templateAudienceError(geral.id, 'couriers', null));
});

test('trava: destino do modelo não troca; sem modelo, escrita livre', () => {
  const pix = broadcastTemplate('motoboy-pix-repasse');
  assert.ok(templateAudienceError(pix.id, 'couriers', '/lojista/financeiro'));
  assert.ok(templateAudienceError('modelo-inventado', 'couriers', null));
  assert.equal(templateAudienceError(null, 'merchants', '/lojista'), null);
});

test('rota valida a trava e auditoria registra o modelo', () => {
  assert.match(adminRoutes, /templateAudienceError\(b\.template_id, b\.audience/);
  assert.match(adminRoutes, /\/admin\/broadcast\/templates/);
  assert.match(migration, /'template', p_template/);
  assert.match(migration, /c\.approval_status = 'approved'/);
});
