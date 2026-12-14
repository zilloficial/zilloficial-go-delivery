// Teste unitário da comparação de versão (rode: npm run test:unit, dentro de server/).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, isNewerVersion, isValidVersion, nextPatchVersion, parseVersion } from '../dist/version.js';

test('formato x.y.z', () => {
  assert.equal(isValidVersion('1.0.0'), true);
  assert.equal(isValidVersion('10.20.30'), true);
  assert.equal(isValidVersion('1.0'), false);
  assert.equal(isValidVersion('v1.0.0'), false);
  assert.equal(isValidVersion('1.0.0-beta'), false);
  assert.equal(isValidVersion(''), false);
  assert.equal(isValidVersion(null), false);
  assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3]);
  assert.equal(parseVersion('abc'), null);
});

test('comparação', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.1.0', '1.0.9'), 1);
  assert.equal(compareVersions('1.0.0', '2.0.0'), -1);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1); // numérico, não texto
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(isNewerVersion('1.1.0', '1.0.0'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);
  assert.equal(isNewerVersion('0.9.0', '1.0.0'), false);
});

test('próxima versão automática (botão Atualizar)', () => {
  assert.equal(nextPatchVersion('1.0.0', null, '1.1.0'), '1.1.1');
  assert.equal(nextPatchVersion('1.1.0', '1.2.0', '1.1.0'), '1.2.1');
  assert.equal(nextPatchVersion('1.1.9'), '1.1.10');
  assert.equal(nextPatchVersion(null, undefined, 'abc'), '1.0.1');
});
