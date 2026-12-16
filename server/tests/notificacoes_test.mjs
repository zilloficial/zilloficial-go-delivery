// Central de notificações: cursor da rolagem contínua e exclusão só da
// própria linha (broadcast apagado por um não some para outro).
// Sem Postgres: lógica pura + contrato do SQL, como nas etapas anteriores.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://u:p@localhost:5432/db';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret';

const { parseNotificationCursor, notificationPage } = await import('../dist/notifications.js');
const accountRoutes = readFileSync(new URL('../src/routes/account.ts', import.meta.url), 'utf8');

test('cursor: primeira leva sem cursor, próxima com data+id válidos', () => {
  assert.equal(parseNotificationCursor({}), null);
  assert.equal(parseNotificationCursor({ before_created_at: 'lixo', before_id: 'x' }), null);
  const cursor = parseNotificationCursor({
    before_created_at: '2026-12-15T23:00:00.000Z',
    before_id: '123e4567-e89b-12d3-a456-426614174000',
  });
  assert.deepEqual(cursor, {
    createdAt: '2026-12-15T23:00:00.000Z',
    id: '123e4567-e89b-12d3-a456-426614174000',
  });
});

test('leva limit+1: linha extra vira has_more e cursor, não vai para a tela', () => {
  const rows = [3, 2, 1].map((n) => ({
    id: `123e4567-e89b-12d3-a456-42661417400${n}`,
    created_at: `2026-12-15T23:0${n}:00.000Z`,
  }));
  const page = notificationPage(rows, 2);
  assert.equal(page.notifications.length, 2);
  assert.equal(page.has_more, true);
  assert.equal(page.next_cursor.id, rows[1].id);
  const last = notificationPage(rows.slice(0, 2), 2);
  assert.equal(last.has_more, false);
  assert.equal(last.next_cursor, null);
});

test('excluir e limpar só apagam linhas do próprio usuário', () => {
  assert.match(accountRoutes,
    /delete from public\.notifications where id = \$1 and user_id = \$2/);
  assert.match(accountRoutes,
    /delete from public\.notifications where user_id = \$1 returning id/);
  // Nenhum delete de notificações sem filtro de dono.
  const deletes = accountRoutes.match(/delete from public\.notifications[^']*/g) ?? [];
  assert.equal(deletes.length, 2);
  for (const sql of deletes) assert.match(sql, /user_id = \$/);
});

test('lista por cursor ordena data+id e devolve não lidas totais', () => {
  assert.match(accountRoutes, /\(created_at, id\) < \(\$2::timestamptz, \$3::uuid\)/);
  assert.match(accountRoutes, /order by created_at desc, id desc limit \$4/);
  assert.match(accountRoutes, /count\(\*\)::int as unread/);
});
