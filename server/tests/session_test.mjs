// Sessão persistente: só desloga quem toca em Sair (rode: npm run test:unit, em server/).
process.env.DATABASE_URL ??= 'postgres://teste:teste@127.0.0.1:5432/teste';
process.env.JWT_SECRET ??= 'session-test-secret-0123456789abcdef-XYZ!';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { issueTokens, REFRESH_TTL_DAYS } = await import('../dist/auth.js');

test('refresh token dura 365 dias (renovação deslizante a cada rotação)', async () => {
  assert.equal(REFRESH_TTL_DAYS, 365);
  const inserts = [];
  const db = {
    query: async (text, params) => {
      if (text.includes('session_version')) return { rows: [{ session_version: 0 }] };
      if (text.includes('insert into public.refresh_tokens')) inserts.push(params);
      return { rows: [] };
    },
  };
  const user = { id: '11111111-1111-4111-8111-111111111111', email: 'a@teste.dev', role: 'merchant' };
  const first = await issueTokens(db, user);
  assert.ok(first.access_token && first.refresh_token);
  // params do insert: [user_id, token_hash, dias]
  assert.equal(inserts.length, 1);
  assert.equal(inserts[0][2], 365);
  // Rotação emite outro par com o mesmo prazo cheio (deslizante):
  // quem abre o app renova por mais 365 dias, sem cair por inatividade.
  const second = await issueTokens(db, user);
  assert.notEqual(second.refresh_token, first.refresh_token);
  assert.equal(inserts[1][2], 365);
});
