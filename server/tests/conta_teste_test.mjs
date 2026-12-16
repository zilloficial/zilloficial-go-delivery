import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const migration = read('server/migrations/0043_conta_teste.sql');
const admin = read('server/src/routes/admin.ts');
const deliveries = read('server/src/routes/deliveries.ts');
const integration = read('server/src/routes/integration.ts');
const courier = read('server/src/routes/courier.ts');
const account = read('server/src/routes/account.ts');

test('marcação existe, padrão desligada e só dispensa dentro dela', () => {
  assert.match(migration, /is_test_account boolean not null default false/);
  assert.match(migration, /function public\.is_test_account/);
  assert.match(migration, /function public\.courier_approved_or_test/);
  assert.match(migration, /function public\.merchant_approved_or_test/);
  // nunca pelo nome: marcação inicial só pelos e-mails de teste do dono
  assert.match(migration, /lojista\.teste@teste\.godelivery\.app/);
  assert.match(migration, /motoboy\.teste@teste\.godelivery\.app/);
  assert.doesNotMatch(migration, /full_name\s*(=|ilike)/i);
});

test('motoboy de teste fica online, recebe e aceita sem aprovação/CNH', () => {
  assert.match(migration, /approval_status <> 'approved' and not public\.is_test_account\(v_uid\)/);
  assert.match(migration, /not public\.is_test_account\(v_uid\) and not public\.courier_has_valid_cnh/);
  assert.equal((migration.match(/or public\.is_test_account\(c\.id\)/g) ?? []).length, 3); // dispatch, pendentes, disponíveis
  assert.equal((migration.match(/or public\.is_test_account\(v_uid\)\) and is_online/g) ?? []).length, 2); // aceites
  assert.equal((courier.match(/is_test_account\(\$1\) or public\.courier_has_valid_cnh/g) ?? []).length, 2);
});

test('lojista de teste chama e usa integração sem documento aprovado', () => {
  assert.equal((deliveries.match(/merchant_approved_or_test\(id\)/g) ?? []).length, 2);
  assert.match(integration, /merchant_approved_or_test\(id\)/);
  assert.match(integration, /merchant_approved_or_test\(m\.id\)/);
});

test('comum sem aprovação continua barrado: gates seguem exigindo aprovado ou teste', () => {
  // nenhuma trava foi removida: todo gate virou aprovado-ou-teste
  assert.doesNotMatch(deliveries, /document_status in \('legacy','approved'\)/);
  assert.match(migration, /approval_status = 'approved'\s*\n?\s*from public\.couriers/);
  assert.match(migration, /document_status in \('approved', 'legacy'\)/);
});

test('usuário não se marca: só superadmin, com auditoria', () => {
  const route = admin.slice(admin.indexOf("/admin/people/:id/test-account"));
  assert.match(route.slice(0, 400), /requireSuperadmin\(req\)/);
  assert.match(route.slice(0, 1600), /admin\.test_account/);
  assert.match(route.slice(0, 1600), /role in \('merchant', 'courier'\)/);
  // nenhuma rota do próprio usuário mexe na marcação
  assert.doesNotMatch(courier + account, /set is_test_account|is_test_account\s*=/);
});
