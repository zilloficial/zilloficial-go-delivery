// Formulários de cadastro 100% funcionais (2026-12-18).
// Regressão: o cadastro de lojista mandava '' nos campos opcionais
// (CNPJ/telefone comercial não preenchidos) e o servidor recusava o
// cadastro inteiro com "Dados inválidos: metadata.business_phone".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { optionalDigits, parseBody } from '../dist/routes/helpers.js';
import { isValidCpf } from '../dist/cpf.js';
import { isValidCNPJ } from '../dist/routes/merchant.js';

// Mesmo formato do SignupBody (auth.ts) nos campos opcionais numéricos.
const SignupMeta = z.object({
  cpf: optionalDigits(/^\d{11}$/, isValidCpf),
  phone: optionalDigits(/^\d{10,13}$/),
  cnpj: optionalDigits(/^\d{14}$/, isValidCNPJ),
  business_phone: optionalDigits(/^\d{10,13}$/),
});

test('opcional vazio ou só máscara = não informado, sem erro', () => {
  const r = SignupMeta.safeParse({ cpf: '529.982.247-25', phone: '66999998888', cnpj: '', business_phone: '' });
  assert.equal(r.success, true);
  assert.equal(r.data.cnpj, undefined);
  assert.equal(r.data.business_phone, undefined);
  assert.equal(SignupMeta.safeParse({ cnpj: '00.000.000/0000-00'.replace(/\d/g, '') }).success, true);
  assert.equal(SignupMeta.safeParse({ business_phone: null }).success, true);
  assert.equal(SignupMeta.safeParse({}).success, true);
});

test('opcional preenchido continua validado de verdade', () => {
  assert.equal(SignupMeta.safeParse({ cnpj: '11.222.333/0001-81' }).success, true);
  assert.equal(SignupMeta.safeParse({ cnpj: '11.222.333/0001-82' }).success, false);
  assert.equal(SignupMeta.safeParse({ business_phone: '123' }).success, false);
  assert.equal(SignupMeta.safeParse({ cpf: '111.111.111-11' }).success, false);
});

test('erro de validação diz o campo em português, sem caminho técnico', () => {
  const schema = z.object({ metadata: z.object({ business_phone: z.string().regex(/^\d{10,13}$/) }) });
  assert.throws(
    () => parseBody(schema, { body: { metadata: { business_phone: '123' } } }),
    (e) => /telefone comercial/.test(e.message) && !/metadata/.test(e.message),
  );
});
