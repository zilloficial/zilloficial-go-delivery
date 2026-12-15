// Config fail-closed (rode: npm run test:unit, dentro de server/): segredo
// placeholder/curto não sobe; CORS sem APP_ALLOWED_ORIGINS só aceita o app.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const STRONG = 'k7f2'.repeat(10); // 40 chars, sem marcador de placeholder
function loadConfig(extraEnv) {
  const env = { ...process.env, DATABASE_URL: 'postgres://u:p@localhost:5432/db', JWT_SECRET: STRONG };
  delete env.APP_ALLOWED_ORIGINS;
  delete env.SUPERADMIN_SETUP_CODE;
  Object.assign(env, extraEnv);
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return spawnSync(process.execPath,
    ['-e', "const {config}=require('./dist/config.js');process.stdout.write(JSON.stringify(config.allowedOrigins))"],
    { cwd: new URL('..', import.meta.url).pathname, env, encoding: 'utf8' });
}

test('JWT_SECRET placeholder ou curto é recusado (sem vazar o valor)', () => {
  for (const bad of ['troque-' + 'x'.repeat(40), 'curto-demais']) {
    const r = loadConfig({ JWT_SECRET: bad });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /JWT_SECRET recusado/);
    assert.ok(!r.stderr.includes(bad));
  }
});

test('SUPERADMIN_SETUP_CODE placeholder/curto é recusado; ausente desliga', () => {
  assert.notEqual(loadConfig({ SUPERADMIN_SETUP_CODE: 'troque-' + 'y'.repeat(40) }).status, 0);
  assert.notEqual(loadConfig({ SUPERADMIN_SETUP_CODE: 'abc123' }).status, 0);
  assert.equal(loadConfig({}).status, 0);
  assert.equal(loadConfig({ SUPERADMIN_SETUP_CODE: STRONG }).status, 0);
});

test('CORS fail-closed sem APP_ALLOWED_ORIGINS', () => {
  const r = loadConfig({});
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['https://godelivery.shardweb.app']);
  const custom = loadConfig({ APP_ALLOWED_ORIGINS: 'https://godelivery.shardweb.app/, http://localhost:5173' });
  assert.deepEqual(JSON.parse(custom.stdout), ['https://godelivery.shardweb.app', 'http://localhost:5173']);
});
