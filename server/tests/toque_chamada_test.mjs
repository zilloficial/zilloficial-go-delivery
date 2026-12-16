// Toque exclusivo de chamada (rode: npm run test:unit, em server/).
// Sem Postgres no ambiente: valida o contrato das rotas/bucket por leitura
// do código, como nas etapas anteriores.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const routes = readFileSync(new URL('../src/routes/callSound.ts', import.meta.url), 'utf8');
const uploads = readFileSync(new URL('../src/uploads.ts', import.meta.url), 'utf8');
const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');

test('só Admin troca o som (permissão settings) e fica na auditoria', () => {
  assert.match(routes, /app\.post\('\/admin\/call-sound', \{ preHandler: requireAuth\('admin'\) \}/);
  assert.match(routes, /app\.delete\('\/admin\/call-sound', \{ preHandler: requireAuth\('admin'\) \}/);
  assert.match(routes, /require_admin\(\$1\)', \['settings'\]/);
  assert.match(routes, /admin\.update_call_sound/);
  assert.match(routes, /admin\.reset_call_sound/);
});

test('motoboy lê o som atual, mas não troca; lojista nem lê', () => {
  assert.match(routes, /app\.get\('\/call-sound'/);
  assert.match(routes, /role !== 'courier' && req\.user!\.role !== 'admin'/);
  assert.doesNotMatch(routes, /app\.(post|delete)\('\/call-sound'/);
});

test('upload limitado a mp3/ogg/wav até 3 MB, conferido pelos magic bytes', () => {
  assert.match(uploads, /'call-sounds': \{ maxBytes: 3 \* 1024 \* 1024, mimeTypes: \['audio\/mpeg', 'audio\/ogg', 'audio\/wav'\]/);
  assert.match(uploads, /'ID3'\) return 'audio\/mpeg'/);
  assert.match(uploads, /'OggS'\) return 'audio\/ogg'/);
  assert.match(uploads, /'WAVE'\) return 'audio\/wav'/);
  assert.match(routes, /sniffMime\(buf\)/);
});

test('troca vale sem deploy: escolha em app_settings, padrão embutido', () => {
  assert.match(routes, /insert into public\.app_settings\(key, value\)/);
  assert.match(routes, /on conflict \(key\) do update/);
  assert.match(routes, /url: ''/); // padrão embutido no front (base64), servidor só guarda o trocado
  assert.match(index, /callSoundRoutes\(app\)/);
});
