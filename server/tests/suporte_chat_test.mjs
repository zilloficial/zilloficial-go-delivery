// Canal de suporte com chat ao vivo: fila do plantão, privacidade e
// cadastro de plantonista só pelo super admin.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DATABASE_URL ??= 'postgres://u:p@localhost:5432/db';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret';

const { isWithinSupportHours, parseSupportHours, supportHoursLabel, supportWelcomeMessage } =
  await import('../dist/support.js');
const { pushUrl } = await import('../dist/push.js');
const migration = readFileSync(new URL('../migrations/0035_suporte_chat.sql', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/support.ts', import.meta.url), 'utf8');
const adminRoutes = readFileSync(new URL('../src/routes/admin.ts', import.meta.url), 'utf8');
const events = readFileSync(new URL('../src/events.ts', import.meta.url), 'utf8');

// America/Cuiaba = UTC-4: 2026-12-16 é quarta-feira.
const wed10am = new Date('2026-12-16T14:00:00Z'); // 10:00 em Cuiabá
const wed10pm = new Date('2026-12-17T02:00:00Z'); // 22:00 em Cuiabá
const sun10am = new Date('2026-12-20T14:00:00Z'); // domingo 10:00

test('horário de suporte: dentro, fora e domingo fora da escala', () => {
  const h = parseSupportHours({ enabled: true, days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '18:00' });
  assert.equal(isWithinSupportHours(h, wed10am), true);
  assert.equal(isWithinSupportHours(h, wed10pm), false);
  assert.equal(isWithinSupportHours(h, sun10am), false);
  assert.equal(supportHoursLabel(h), 'segunda a sábado, das 08:00 às 18:00');
  assert.match(supportWelcomeMessage(h, wed10pm), /fora do horário.*fila/);
  assert.match(supportWelcomeMessage(h, wed10am), /fila do suporte/);
});

test('horário inválido cai no padrão; desligado nunca promete plantão', () => {
  const h = parseSupportHours({ enabled: false, days: [99], start: '25:00', end: 'x' });
  assert.equal(h.start, '08:00');
  assert.equal(isWithinSupportHours(h, wed10am), false);
});

test('push de suporte abre o chat certo por papel', () => {
  assert.equal(pushUrl('support_message', 'courier', {}), '/entregador/suporte');
  assert.equal(pushUrl('support_message', 'merchant', {}), '/lojista/suporte');
  assert.equal(pushUrl('support_message', 'admin', {}), '/admin/suporte');
});

test('migration: permissão support, uma conversa aberta por usuário, fila indexada', () => {
  assert.match(migration, /'support'\]/);
  assert.match(migration, /support_conversations_one_open/);
  assert.match(migration, /where status <> 'closed'/);
  assert.match(migration, /check \(status in \('waiting', 'active', 'closed'\)\)/);
  assert.match(migration, /support_hours/);
});

test('privacidade: conversa do usuário é só dele; fila exige permissão support', () => {
  // Leitura/envio do usuário sempre filtram pelo próprio id.
  assert.match(routes, /where c\.user_id = \$1/);
  assert.match(routes, /where user_id = \$1 and status <> 'closed' for update/);
  // Fila/detalhe/resposta do plantão passam por require_admin('support').
  assert.match(routes, /require_admin\('support'\)/);
  assert.match(routes, /supportTx\(req/);
  // SSE: ping sem texto, só dono + plantão.
  assert.match(events, /support\.message/);
  assert.match(events, /sub\.isSupport/);
});

test('plantonista assume, responde (assume se na fila) e encerra com aviso', () => {
  assert.match(routes, /conversations\/:id\/assign/);
  assert.match(routes, /already_assigned/);
  assert.match(routes, /assigned_to = coalesce\(assigned_to, \$2\)/);
  assert.match(routes, /conversations\/:id\/close/);
  assert.match(routes, /'support_message'/);
});

test('cadastro de plantonista e horário: só super admin', () => {
  assert.match(adminRoutes, /b\.permissions\.includes\('support'\)/);
  assert.match(adminRoutes, /Somente o Super Admin cadastra o plantão de suporte/);
  assert.match(routes, /Somente o Super Admin configura o horário de suporte/);
});
