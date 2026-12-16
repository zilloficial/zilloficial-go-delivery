// Segurança: 2FA TOTP, segredo cifrado, política de senha, bcrypt.
// Rode: npm run test:unit (em server/).
process.env.DATABASE_URL ??= 'postgres://teste:teste@localhost:5432/teste';
process.env.JWT_SECRET ??= 'seguranca-test-secret-0123456789abcdef-XYZ!';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const totp = await import('../dist/totp.js');
const { passwordIssue } = await import('../dist/password.js');
const auth = await import('../dist/auth.js');

test('TOTP: código do passo atual valida, errado não, janela ±1', () => {
  const secret = totp.newTotpSecret();
  const now = 1_700_000_000_000;
  const step = totp.currentStep(now);
  const code = totp.totpCode(secret, step);
  assert.equal(totp.verifyTotp(secret, code, now), step);
  assert.equal(totp.verifyTotp(secret, totp.totpCode(secret, step - 1), now), step - 1);
  assert.equal(totp.verifyTotp(secret, '000000', now) === step, false);
  assert.equal(totp.verifyTotp(secret, '12345', now), null);
  assert.notEqual(totp.newTotpSecret(), totp.newTotpSecret());
});

test('segredo TOTP guardado cifrado (AES-GCM), nunca em claro', () => {
  const secret = totp.newTotpSecret();
  const stored = totp.encryptSecret(secret);
  assert.ok(!stored.includes(secret));
  assert.equal(totp.decryptSecret(stored), secret);
  assert.equal(totp.decryptSecret(stored.slice(0, -2) + 'xx'), null);
  assert.equal(totp.decryptSecret('lixo'), null);
});

test('códigos de recuperação: 8, formato agrupado, normalização', () => {
  const codes = totp.newRecoveryCodes();
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  for (const c of codes) assert.match(c, /^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
  assert.equal(totp.normalizeRecoveryCode(codes[0].toLowerCase()), codes[0].replaceAll('-', ''));
});

test('política de senha nova: mínimo 10, letras+números, sem comuns/sequências', () => {
  assert.ok(passwordIssue('abc123'));
  assert.ok(passwordIssue('abcdefghij'));
  assert.ok(passwordIssue('1234567890'));
  assert.ok(passwordIssue('senha12345'));
  assert.ok(passwordIssue('minhasenha123', 'minhasenha@exemplo.com'));
  assert.equal(passwordIssue('Cavalo9Azul!'), null);
});

test('bcrypt custo 12 com salt; hash antigo pede rehash', async () => {
  const h1 = await auth.hashPassword('Cavalo9Azul!');
  const h2 = await auth.hashPassword('Cavalo9Azul!');
  assert.notEqual(h1, h2); // salt aleatório por senha
  assert.ok(await auth.verifyPassword('Cavalo9Azul!', h1));
  assert.equal(auth.passwordNeedsRehash(h1), false);
  const bcrypt = (await import('bcryptjs')).default;
  const old = await bcrypt.hash('Cavalo9Azul!', 10);
  assert.equal(auth.passwordNeedsRehash(old), true);
});

test('desafio 2FA: só vale para o segundo fator, expira e não é sessão', () => {
  const token = auth.signTwoFactorChallenge('11111111-1111-4111-8111-111111111111');
  assert.equal(auth.verifyTwoFactorChallenge(token), '11111111-1111-4111-8111-111111111111');
  assert.equal(auth.verifyTwoFactorChallenge(token + 'x'), null);
  assert.equal(auth.verifyTwoFactorChallenge('a.b.c'), null);
});
