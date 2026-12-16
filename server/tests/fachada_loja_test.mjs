// Fachada da loja + "o que a loja vende" (2026-12-16).
// Sem Postgres: contrato das rotas/migration, como nas etapas anteriores.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const merchant = readFileSync(new URL('../src/routes/merchant.ts', import.meta.url), 'utf8');
const admin = readFileSync(new URL('../src/routes/admin.ts', import.meta.url), 'utf8');
const auth = readFileSync(new URL('../src/routes/auth.ts', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../migrations/20261218_fachada_loja.sql', import.meta.url), 'utf8');

test('migration: what_sells + doc_type storefront, sem derrubar aprovadas', () => {
  assert.match(migration, /add column what_sells text/);
  assert.match(migration, /'registration','cnpj','address','identity','storefront'/);
  assert.doesNotMatch(migration, /update public\.merchants set document_status/);
  assert.match(migration, /what_sells\)\s*\n\s*values/);
});

test('envio de documentos exige fachada (5 arquivos) e o que vende', () => {
  assert.match(merchant, /storefront:z\.string\(\)/);
  assert.match(merchant, /owned\.length!==5/);
  assert.match(merchant, /'missing_what_sells'/);
  assert.match(merchant, /what_sells:z\.string\(\)\.trim\(\)\.min\(3\)\.max\(300\)\.optional\(\)/);
});

test('fachada precisa ser imagem (PDF recusado) no lojista e no Admin', () => {
  assert.match(merchant, /storefront\.mime\.startsWith\('image\/'\)/);
  assert.match(admin, /docType === 'storefront' && !mime\.startsWith\('image\/'\)/);
});

test('loja aprovada/legacy envia fachada sem voltar para análise', () => {
  assert.match(merchant, /\/merchant\/me\/storefront/);
  assert.match(merchant, /document_status in \('approved','legacy'\)/);
});

test('cadastro novo grava what_sells; perfil edita via PATCH whitelist', () => {
  assert.match(auth, /what_sells: z\.string\(\)\.trim\(\)\.min\(3\)\.max\(300\)\.optional\(\)/);
  assert.match(merchant, /what_sells = case when \$13::boolean/);
});

test('Admin vê what_sells e storefront_path; decisão aceita análise antiga com 4', () => {
  assert.match(admin, /m\.what_sells/);
  assert.match(admin, /doc_type = 'storefront'\) as storefront_path/);
  assert.match(admin, /merchant_documents where merchant_id=\$1\)>=4/);
});
