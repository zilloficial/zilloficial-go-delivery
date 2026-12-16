// Controles de gasto com IA (documento do dono, 2026-12-16).
// Provedor simulado, sem chave real, sem cobrança. Aceite: saldo R$ 1,00,
// duas solicitações simultâneas de R$ 0,70 → só uma chega ao provedor;
// IA pausada → nenhuma.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

process.env.DATABASE_URL ??= 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET ??= 'test-secret-test-secret-test-secret';

const { AI_DEFAULT_CONTROLS, AiError, SimulatedAiProvider, alertThresholds, parseAiControls, runAi } =
  await import('../dist/ai.js');
const migration = readFileSync(new URL('../migrations/0037_ia_custos.sql', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../src/routes/ai.ts', import.meta.url), 'utf8');

/** Loja em memória com a mesma semântica atômica da função SQL ai_reserve. */
class MemoryStore {
  constructor(controls) {
    this.controls = controls;
    this.usage = []; this.cache = new Map(); this.alerts = new Map();
    this.rate = new Map(); this.chain = Promise.resolve();
  }
  async getControls() { return this.controls; }
  reserve(r) {
    // Mutex: reservas simultâneas serializam, como o advisory lock do SQL.
    const run = async () => {
      const c = r.controls;
      if (r.reservedCents <= 0 || c.dailyBudgetCents <= 0 || c.monthlyBudgetCents <= 0) return 'no_budget';
      const spent = this.usage.reduce((s, u) => s + (u.actual ?? u.reserved), 0);
      if (spent + r.reservedCents > c.dailyBudgetCents || spent + r.reservedCents > c.monthlyBudgetCents) {
        return 'budget_exceeded';
      }
      const mine = this.usage.filter((u) => u.userId === r.identity.userId);
      if (c.userDailyCalls > 0 && mine.length + 1 > c.userDailyCalls) return 'quota_exceeded';
      const company = this.usage.filter((u) => u.companyId === r.identity.companyId)
        .reduce((s, u) => s + (u.actual ?? u.reserved), 0);
      if (c.companyDailyCents > 0 && company + r.reservedCents > c.companyDailyCents) return 'quota_exceeded';
      this.usage.push({ id: r.operationId, userId: r.identity.userId, companyId: r.identity.companyId, reserved: r.reservedCents, actual: null });
      return 'ok';
    };
    const out = this.chain.then(run, run);
    this.chain = out.catch(() => undefined);
    return out;
  }
  async settle(id, actual, _i, _o, uncertain) {
    const u = this.usage.find((x) => x.id === id);
    if (u && !uncertain) u.actual = actual;
  }
  async spentTodayCents() { return this.usage.reduce((s, u) => s + (u.actual ?? u.reserved), 0); }
  async cacheGet(k) { return this.cache.get(k) ?? null; }
  async cacheSet(k, _id, _m, _v, response) { this.cache.set(k, response); }
  async rateHit(key, max) {
    const n = (this.rate.get(key) ?? 0) + 1;
    this.rate.set(key, n);
    return n <= max;
  }
  async claimAlert(period, threshold) {
    const k = `${period}:${threshold}`;
    if (this.alerts.has(k)) return false;
    this.alerts.set(k, 'pending');
    return true;
  }
  async alertResult(period, threshold, sent) { this.alerts.set(`${period}:${threshold}`, sent ? 'sent' : 'failed'); }
}

const identity = (id = 'u1') => ({
  userId: id, companyId: 'empresa1', permission: 'merchant', emailConfirmed: true, ip: '10.0.0.1',
});
const on = (extra = {}) => ({
  ...AI_DEFAULT_CONTROLS, enabled: true, paused: false,
  dailyBudgetCents: 100, monthlyBudgetCents: 100, ...extra,
});

test('ACEITE: saldo R$ 1,00, duas simultâneas de R$ 0,70 → só uma chega ao provedor', async () => {
  const store = new MemoryStore(on());
  const provider = new SimulatedAiProvider();
  const results = await Promise.allSettled([
    runAi({ store, provider }, identity('u1'), { task: 'simulado', prompt: 'primeira' }),
    runAi({ store, provider }, identity('u2'), { task: 'simulado', prompt: 'segunda' }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(provider.calls, 1);
  const rejected = results.find((r) => r.status === 'rejected');
  assert.equal(rejected.reason.code, 'ai_budget_exceeded');
});

test('ACEITE: IA pausada ou desligada → nenhuma chega ao provedor', async () => {
  for (const controls of [on({ paused: true }), on({ enabled: false }), AI_DEFAULT_CONTROLS]) {
    const provider = new SimulatedAiProvider();
    await assert.rejects(
      runAi({ store: new MemoryStore(controls), provider }, identity(), { task: 'simulado', prompt: 'oi' }),
      (e) => e instanceof AiError && e.code === 'ai_disabled');
    assert.equal(provider.calls, 0);
  }
  // Sem provedor configurado também não chama (produção hoje).
  await assert.rejects(
    runAi({ store: new MemoryStore(on()), provider: null }, identity(), { task: 'simulado', prompt: 'oi' }),
    (e) => e.code === 'ai_disabled');
});

test('sem orçamento/preço bloqueia; cota esgotada informa renovação', async () => {
  const provider = new SimulatedAiProvider();
  await assert.rejects(
    runAi({ store: new MemoryStore(on({ dailyBudgetCents: 0 })), provider }, identity(), { task: 'simulado', prompt: 'oi' }),
    (e) => e.code === 'ai_no_budget');
  const store = new MemoryStore(on({ dailyBudgetCents: 100000, monthlyBudgetCents: 100000, userDailyCalls: 1 }));
  await runAi({ store, provider }, identity(), { task: 'simulado', prompt: 'uma' });
  await assert.rejects(
    runAi({ store, provider }, identity(), { task: 'simulado', prompt: 'outra' }),
    (e) => e.code === 'ai_quota_exceeded' && /Renova em/.test(e.message));
});

test('entrada longa, e-mail não confirmado e limite por minuto (429)', async () => {
  const provider = new SimulatedAiProvider();
  const big = on({ dailyBudgetCents: 100000, monthlyBudgetCents: 100000, maxInputChars: 10 });
  await assert.rejects(
    runAi({ store: new MemoryStore(big), provider }, identity(), { task: 'simulado', prompt: 'x'.repeat(50) }),
    (e) => e.code === 'ai_input_too_large' && /Reduza/.test(e.message));
  await assert.rejects(
    runAi({ store: new MemoryStore(on()), provider },
      { ...identity(), emailConfirmed: false }, { task: 'simulado', prompt: 'oi' }),
    (e) => e.code === 'email_unconfirmed');
  const store = new MemoryStore(on({ dailyBudgetCents: 100000, monthlyBudgetCents: 100000, perMinute: 1, userDailyCalls: 99 }));
  await runAi({ store, provider }, identity(), { task: 'simulado', prompt: 'a' });
  await assert.rejects(
    runAi({ store, provider }, identity(), { task: 'simulado', prompt: 'b' }),
    (e) => e.status === 429 && e.retryAfterS === 60);
});

test('cache isolado: usuário jamais recebe resposta privada de outro', async () => {
  const store = new MemoryStore(on({ dailyBudgetCents: 100000, monthlyBudgetCents: 100000 }));
  const provider = new SimulatedAiProvider();
  const a = await runAi({ store, provider }, identity('u1'), { task: 'simulado', prompt: 'mesma pergunta' });
  const b = await runAi({ store, provider }, identity('u2'), { task: 'simulado', prompt: 'mesma pergunta' });
  assert.equal(a.cached, false);
  assert.equal(b.cached, false); // não reaproveitou a do outro usuário
  assert.equal(provider.calls, 2);
  const again = await runAi({ store, provider }, identity('u1'), { task: 'simulado', prompt: 'mesma pergunta' });
  assert.equal(again.cached, true);
  assert.equal(provider.calls, 2);
});

test('falha do provedor mantém a reserva (cobrança incerta)', async () => {
  const store = new MemoryStore(on());
  const provider = new SimulatedAiProvider();
  provider.failNext = true;
  await assert.rejects(
    runAi({ store, provider }, identity(), { task: 'simulado', prompt: 'oi' }),
    (e) => e.code === 'ai_provider_failed');
  assert.equal(await store.spentTodayCents(), 70); // reserva mantida
});

test('alertas 50/80/100 uma vez por faixa; padrão desligado e sem orçamento', async () => {
  assert.deepEqual(alertThresholds(49, 100), []);
  assert.deepEqual(alertThresholds(85, 100), [50, 80]);
  assert.deepEqual(parseAiControls(null), AI_DEFAULT_CONTROLS);
  assert.equal(AI_DEFAULT_CONTROLS.enabled, false);
  assert.equal(AI_DEFAULT_CONTROLS.paused, true);
  const store = new MemoryStore(on());
  store.usage.push({ id: 'antes', userId: 'u9', companyId: 'empresa1', reserved: 55, actual: 55 });
  const sent = [];
  const tasks = { barata: { model: 'economico', maxCostCents: 10, maxOutputTokens: 800, maxRetries: 0, maxToolCalls: 0, timeoutMs: 1000, cacheable: false, freeCredit: false, contentVersion: 'v1' } };
  await runAi({ store, provider: new SimulatedAiProvider(), notifyAdmin: async (t) => sent.push(t), tasks },
    identity(), { task: 'barata', prompt: 'oi' });
  assert.deepEqual(sent, [50]);
});

test('contrato SQL/rotas: reserva atômica, gasto sem mensagens, só superadmin pausa', () => {
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /America\/Cuiaba/);
  assert.match(migration, /"enabled":false,"paused":true,"daily_budget_cents":0/);
  assert.doesNotMatch(migration, /prompt|message_text/);
  assert.match(routes, /requireAuth\(\)/);
  assert.match(routes, /x-go-service-token/);
  assert.match(routes, /is_superadmin/);
  assert.match(routes, /ai\.pause/);
  assert.match(routes, /Retry-After/);
});
