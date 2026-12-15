// Teste unitário da comparação de versão (rode: npm run test:unit, dentro de server/).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bumpPatch, compareVersions, hasUpdateAvailable, highestVersion, isNewerVersion, isValidVersion, nextPublishedVersion, parseVersion } from '../dist/version.js';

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

test('versão a publicar (botão Atualizar)', () => {
  // publica exatamente a versão implantada, sem inflar o número
  assert.equal(highestVersion(null, '1.1.0', '1.1.0'), '1.1.0');
  assert.equal(highestVersion('1.2.0', '1.1.0', '1.1.0'), '1.2.0');
  assert.equal(highestVersion(null, undefined, 'abc'), null);
});

test('detecção automática por build (sem mexer no número)', () => {
  const base = { publishedVersion: '1.1.1', publishedBuildId: 'build-a', candidateVersion: '1.1.0' };
  // mesmo build e versão não maior: sem atualização
  assert.equal(hasUpdateAvailable({ ...base, buildId: 'build-a' }), false);
  // deploy novo (build diferente), mesmo número no código: tem atualização
  assert.equal(hasUpdateAvailable({ ...base, buildId: 'build-b' }), true);
  // primeiro deploy com detecção: build publicado vazio, botão aparece
  assert.equal(hasUpdateAvailable({ ...base, publishedBuildId: null, buildId: 'build-a' }), true);
  // front antigo sem build: só a versão conta
  assert.equal(hasUpdateAvailable({ ...base, buildId: null }), false);
  assert.equal(hasUpdateAvailable({ ...base, candidateVersion: '1.2.0', buildId: null }), true);
  // número publicado sobe sozinho quando o código não subiu
  assert.equal(bumpPatch('1.1.1'), '1.1.2');
  assert.equal(nextPublishedVersion('1.1.1', '1.1.0'), '1.1.2');
  assert.equal(nextPublishedVersion('1.1.1', '1.2.0'), '1.2.0');
});
