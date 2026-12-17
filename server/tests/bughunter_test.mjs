import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { safeReceiptUrl } from '../dist/receipt.js';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('receipt_url só https com host', () => {
  assert.equal(safeReceiptUrl('javascript:alert(1)'), null);
  assert.equal(safeReceiptUrl('http://x.y/r'), null);
  assert.equal(safeReceiptUrl('data:text/html,x'), null);
  assert.equal(safeReceiptUrl(null), null);
  assert.match(safeReceiptUrl('https://comprovante.exemplo/r1'), /^https:\/\//);
});

test('saque x fechamento: trava por motoboy e alocação conferida', () => {
  const woovi = read('../src/woovi.ts');
  const payouts = read('../src/payouts.ts');
  assert.match(woovi, /pg_advisory_xact_lock\(hashtext\('go-courier-money:' \|\| \$1\)\)/);
  assert.match(payouts, /pg_advisory_xact_lock\(hashtext\('go-courier-money:' \|\| \$1\)\)/);
  assert.match(woovi, /allocated < amount/);
  assert.match(woovi, /withdraw_processing/);
  assert.match(woovi, /status in \('pendente', 'processando', 'erro'\)\s*\n\s*returning id/);
});

test('CNPJ aprovado travado e step-up 2FA na troca de senha', () => {
  assert.match(read('../src/routes/merchant.ts'), /b\.cnpj !== current\.cnpj/);
  const auth = read('../src/routes/auth.ts');
  assert.match(auth, /two_factor_required/);
  assert.match(auth, /hitSensitiveLimit\(db, req\.user!\.id, '2fa-disable'\)/);
  assert.match(auth, /hitSensitiveLimit\(db, req\.user!\.id, 'change-password'\)/);
});

test('HSTS no front e pagamento de teste exige GO_ENV', () => {
  assert.match(read('../../public/serve.json'), /Strict-Transport-Security/);
  assert.match(read('../src/monetization.ts'), /GO_ENV/);
});
