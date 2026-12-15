// Regressões de autorização/IDOR/arquivos (rode: npm run test:unit, em server/).
process.env.DATABASE_URL ??= 'postgres://postgres@localhost:5432/go_test';
process.env.JWT_SECRET ??= 'authz-test-secret-0123456789abcdef-XYZ!';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { diskPath, sanitizePath } = await import('../dist/uploads.js');
const { eventRecipients } = await import('../dist/events.js');

test('diskPath nunca atravessa para a pasta de outro usuário', () => {
  const own = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  assert.ok(diskPath('avatars', `${own}/foto.jpg`).endsWith(`${own}/foto.jpg`));
  // avatar_path/logo_path legados com '..' não podem apagar arquivo alheio
  assert.throws(() => diskPath('avatars', `${own}/../${other}/foto.jpg`));
  assert.throws(() => diskPath('avatars', '../merchant-documents/x.pdf'));
  assert.throws(() => diskPath('avatars', `${own}//foto.jpg`));
  assert.throws(() => diskPath('../etc', 'passwd'));
  assert.throws(() => sanitizePath(`${own}/../${other}/foto.jpg`));
});

test('SSE: oferta só do motoboy, pagamento só do lojista', () => {
  const base = {
    op: 'INSERT', id: 'row', user_id: 'user', merchant_id: 'merchant',
    courier_id: 'courier', delivery_id: 'delivery', status: 'pending', type: null,
  };
  assert.deepEqual([...eventRecipients({ ...base, table: 'delivery_offers' })], ['courier']);
  assert.deepEqual([...eventRecipients({ ...base, table: 'payments' })], ['merchant']);
  assert.deepEqual([...eventRecipients({ ...base, table: 'wallets' })], ['courier']);
  assert.deepEqual([...eventRecipients({ ...base, table: 'notifications' })], ['user']);
  assert.deepEqual(
    [...eventRecipients({ ...base, table: 'deliveries' })].sort(),
    ['courier', 'merchant'],
  );
  assert.deepEqual(
    [...eventRecipients({ ...base, table: 'delivery_locations' })].sort(),
    ['courier', 'merchant'],
  );
  assert.deepEqual([...eventRecipients({ ...base, table: 'profiles' })], []);
});
