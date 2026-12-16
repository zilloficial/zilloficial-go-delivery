// CNAE de entregador não cadastra loja (2026-12-16).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkCnpjCnae, evaluateCnae, COURIER_CNAES, CNAE_BLOCK_MESSAGE } from '../dist/cnae.js';

const fakeFetch = (data) => async () => ({ ok: true, json: async () => data });

test('CNAE principal de entregador bloqueia (5320-2/02 e correlatos)', async () => {
  for (const code of ['5320202', '5320201', '4930201', '4930202', '5229099'])
    assert.equal(evaluateCnae({ code, description: '' }, []).blocked, true, code);
  const check = await checkCnpjCnae('11222333000181', fakeFetch({
    cnae_fiscal: 5320202, cnae_fiscal_descricao: 'Serviços de entrega rápida', cnaes_secundarios: [],
  }));
  assert.equal(check.blocked, true);
  assert.match(CNAE_BLOCK_MESSAGE, /cadastre-se como entregador/);
});

test('comércio comum passa; secundário de entregador também bloqueia', async () => {
  const ok = await checkCnpjCnae('11222333000182', fakeFetch({
    cnae_fiscal: 5611201, cnae_fiscal_descricao: 'Restaurantes', cnaes_secundarios: [],
  }));
  assert.equal(ok.status, 'ok'); assert.equal(ok.blocked, false);
  const secondary = evaluateCnae({ code: '5611201', description: 'Restaurantes' },
    [{ code: '5320202', description: 'Serviços de entrega rápida' }]);
  assert.equal(secondary.blocked, true);
  const viaApi = await checkCnpjCnae('11222333000186', fakeFetch({
    cnae_fiscal: 5611201, cnae_fiscal_descricao: 'Restaurantes',
    cnaes_secundarios: [{ codigo: 4930201, descricao: 'Transporte rodoviário de carga municipal' }],
  }));
  assert.equal(viaApi.blocked, true);
});

test('consulta falhando não trava cadastro: unknown, sem bloqueio', async () => {
  const down = async () => { throw new Error('fora do ar'); };
  const check = await checkCnpjCnae('11222333000183', down);
  assert.equal(check.status, 'unknown'); assert.equal(check.blocked, false);
  const notFound = await checkCnpjCnae('11222333000184',
    async () => ({ ok: false, json: async () => ({}) }));
  assert.equal(notFound.status, 'unknown');
});

test('cache: segunda consulta do mesmo CNPJ não chama a BrasilAPI de novo', async () => {
  let calls = 0;
  const counting = async () => { calls++; return { ok: true, json: async () => ({
    cnae_fiscal: 4711302, cnae_fiscal_descricao: 'Comércio varejista', cnaes_secundarios: [] }) }; };
  await checkCnpjCnae('11222333000185', counting);
  await checkCnpjCnae('11222333000185', counting);
  assert.equal(calls, 1);
});

test('lista de CNAEs bloqueados documentada e completa', () => {
  assert.deepEqual([...COURIER_CNAES].sort(),
    ['4930201', '4930202', '4930203', '4930204', '5229099', '5320201', '5320202']);
});

test('bloqueio ligado no cadastro, nos documentos e na troca de CNPJ', () => {
  const auth = readFileSync(new URL('../src/routes/auth.ts', import.meta.url), 'utf8');
  const merchant = readFileSync(new URL('../src/routes/merchant.ts', import.meta.url), 'utf8');
  const admin = readFileSync(new URL('../src/routes/admin.ts', import.meta.url), 'utf8');
  const migration = readFileSync(new URL('../migrations/20261219_cnae_loja.sql', import.meta.url), 'utf8');
  assert.match(auth, /role === 'merchant' && b\.metadata\.cnpj[\s\S]{0,80}assertStoreCnae/);
  assert.match(merchant, /'cnae_entregador'/);
  assert.equal((merchant.match(/assertStoreCnae\(/g) ?? []).length, 3); // def + documentos + PATCH
  assert.match(admin, /m\.cnae_primary, m\.cnae_primary_desc, m\.cnae_secondary, m\.cnae_status/);
  assert.match(migration, /add column cnae_status text/);
  assert.doesNotMatch(migration, /update public\.merchants/);
});
