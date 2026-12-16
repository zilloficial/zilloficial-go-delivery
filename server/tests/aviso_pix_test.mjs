// Aviso do Admin + Pix de repasse: modelo/destino/status e contrato do SQL
// (só motoboy aprovado recebe, auditoria, chave não vaza para lojista).
// Sem Postgres: SQL validado por contrato, como nas etapas anteriores.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://u:p@localhost:5432/db';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';

const { PIX_ACTIVATION_TEMPLATE, isInternalAppLink, pixStatus } = await import('../dist/broadcast.js');
const { pushUrl } = await import('../dist/push.js');

const migration = readFileSync(new URL('../migrations/0030_aviso_pix.sql', import.meta.url), 'utf8');
const merchantRoutes = readFileSync(new URL('../src/routes/merchant.ts', import.meta.url), 'utf8');
const courierRoutes = readFileSync(new URL('../src/routes/courier.ts', import.meta.url), 'utf8');

test('modelo do Pix orienta Ganhos > Pix e abre essa tela', () => {
  assert.match(PIX_ACTIVATION_TEMPLATE.body, /Ganhos > Pix/);
  assert.equal(PIX_ACTIVATION_TEMPLATE.link, '/entregador/ganhos?pix=1');
});

test('destino do aviso: só interno do app', () => {
  assert.equal(isInternalAppLink('/entregador/ganhos?pix=1'), true);
  assert.equal(isInternalAppLink('/lojista/financeiro'), true);
  assert.equal(isInternalAppLink('https://exemplo.com'), false);
  assert.equal(isInternalAppLink('/admin/avisos'), false);
  assert.equal(isInternalAppLink('//exemplo.com'), false);
});

test('push do aviso abre Ganhos > Pix; sem destino, central', () => {
  assert.equal(pushUrl('broadcast', 'courier', { link: '/entregador/ganhos?pix=1' }), '/entregador/ganhos?pix=1');
  assert.equal(pushUrl('broadcast', 'courier', {}), '/entregador/notificacoes');
  assert.equal(pushUrl('broadcast', 'courier', { link: 'https://exemplo.com' }), '/entregador/notificacoes');
});

test('status do Pix: ativo com chave, pendente sem', () => {
  assert.equal(pixStatus('12345678909'), 'ativo');
  assert.equal(pixStatus(null), 'pendente');
  assert.equal(pixStatus('  '), 'pendente');
});

test('broadcast SQL: motoboy só aprovado, seleção e auditoria', () => {
  assert.match(migration, /c\.approval_status = 'approved'/);
  assert.match(migration, /p_courier_ids is null or p\.id = any\(p_courier_ids\)/);
  assert.match(migration, /public\.audit\('admin\.broadcast'/);
  assert.match(migration, /require_admin\('broadcast'\)/);
});

test('chave Pix não vaza para lojista; ativação é só do próprio motoboy', () => {
  assert.equal(merchantRoutes.includes('pix_key'), false);
  assert.match(courierRoutes, /\/courier\/me\/pix\/activate/);
  assert.match(courierRoutes, /pix_already_active/);
});
