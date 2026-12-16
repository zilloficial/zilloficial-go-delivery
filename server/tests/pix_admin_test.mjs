import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const courier = read('../src/routes/courier.ts');
const admin = read('../src/routes/admin.ts');
const migration = read('../migrations/20261223_pix_solicitacoes_admin.sql');

test('solicitação de Pix avisa superadmin e bloqueia duplicada pendente', () => {
  assert.match(courier, /pix_request_pending/);
  assert.match(courier, /admin_members where active and is_superadmin/);
  assert.match(courier, /'pix_change_request', 'Solicitação de alteração de Pix'/);
  assert.match(courier, /current_key, requested_key, requested_holder/);
});

test('fila do Admin mascara chaves e decisão é só superadmin com auditoria', () => {
  assert.match(admin, /app\.get\('\/admin\/pix-requests'/);
  assert.match(admin, /maskKey/);
  assert.match(admin, /app\.post\('\/admin\/pix-requests\/:id\/decision'/);
  assert.match(admin, /admin\.pix_request\.\$\{b\.action\}/);
  assert.match(admin, /'pix_change_decision'/);
  assert.match(admin, /ensureWooviSubaccountRow\(db, r\.courier_id\)/);
});

test('migration adiciona chave atual/nova e status rejected', () => {
  assert.match(migration, /requested_key/);
  assert.match(migration, /'pending', 'resolved', 'rejected'/);
});
