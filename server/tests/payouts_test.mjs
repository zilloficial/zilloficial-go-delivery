// Repasse semanal manual (etapa B): fronteiras do ciclo, fechamento que
// congela o devido sem zerar a carteira, confirmação idempotente e
// janelas do histórico. Db mockado — sem rede, sem Postgres.
// Rode: npm run test:unit (dentro de server/).
import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.DATABASE_URL = 'postgres://teste:teste@localhost:5432/teste';
process.env.JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres';

const {
  cycleBoundaries, historyRange, signedLedgerCents,
  closeDueCycles, confirmManualPayout,
} = await import('../dist/payouts.js');

const CFG_ROW = {
  model: 4, plan_name: 'GO Entregador', subscriptions_enabled: true,
  commission_enabled: false, recharge_fee_enabled: true, trial_enabled: true,
  trial_days: 30, coupons_enabled: true, bonuses_enabled: true,
  auto_renew_enabled: true, delinquency_block_enabled: true,
  subscription_price_cents: 9990, grace_days: 0, commission_bps: 0,
  custom_min_cents: 2000, custom_max_cents: null, version: 5,
  infinitepay_enabled: true, infinitepay_recharges_enabled: true,
  infinitepay_subscription_enabled: true, payout_close_weekday: 1,
};

// 15/12/2026 é terça-feira; fechamento padrão segunda 00:00 Cuiabá.
const NOW = new Date('2026-12-15T15:00:00Z'); // 11:00 em Cuiabá

test('ciclo: fecha segunda 00:00 Cuiabá, próximo na segunda seguinte', () => {
  const b = cycleBoundaries(1, NOW);
  assert.equal(b.lastClose.toISOString(), '2026-12-14T04:00:00.000Z');
  assert.equal(b.cycleStart.toISOString(), '2026-12-14T04:00:00.000Z');
  assert.equal(b.nextClose.toISOString(), '2026-12-21T04:00:00.000Z');
  // Dia configurável: fechamento sexta (5) -> última sexta 11/12.
  assert.equal(cycleBoundaries(5, NOW).lastClose.toISOString(), '2026-12-11T04:00:00.000Z');
  // No próprio dia do fechamento, o ciclo já virou à meia-noite.
  const mondayMorning = new Date('2026-12-14T05:00:00Z'); // seg 01:00 Cuiabá
  assert.equal(cycleBoundaries(1, mondayMorning).lastClose.toISOString(), '2026-12-14T04:00:00.000Z');
});

test('histórico: semana/mês/trimestre/ano em Cuiabá, offset volta períodos', () => {
  const week = historyRange('week', 0, NOW);
  assert.equal(week.start.toISOString(), '2026-12-14T04:00:00.000Z'); // segunda
  assert.equal(week.end.toISOString(), '2026-12-21T04:00:00.000Z');
  const month = historyRange('month', 0, NOW);
  assert.equal(month.start.toISOString(), '2026-12-01T04:00:00.000Z');
  assert.equal(month.end.toISOString(), '2027-01-01T04:00:00.000Z');
  const prevMonth = historyRange('month', -1, NOW);
  assert.equal(prevMonth.start.toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(prevMonth.end.toISOString(), '2026-12-01T04:00:00.000Z');
  const quarter = historyRange('quarter', 0, NOW);
  assert.equal(quarter.start.toISOString(), '2026-10-01T04:00:00.000Z');
  assert.equal(quarter.end.toISOString(), '2027-01-01T04:00:00.000Z');
  const year = historyRange('year', -1, NOW);
  assert.equal(year.start.toISOString(), '2025-01-01T04:00:00.000Z');
  assert.equal(year.end.toISOString(), '2026-01-01T04:00:00.000Z');
  // Offset positivo (futuro) é travado no período atual.
  assert.equal(historyRange('month', 3, NOW).start.toISOString(), month.start.toISOString());
});

test('ledger: sinais de ganho, repasse e mensalidade', () => {
  assert.equal(signedLedgerCents('courier_earning', 800), 800);
  assert.equal(signedLedgerCents('challenge_bonus', 500), 500);
  assert.equal(signedLedgerCents('payout', 500000), -500000);
  assert.equal(signedLedgerCents('payout_reversal', 500000), 500000);
  assert.equal(signedLedgerCents('subscription_charge', 9990), 0); // Pix: só registro
  assert.equal(signedLedgerCents('subscription_charge', -9990), -9990); // do saldo
});

/** Estado mínimo: João com R$ 5.000 da semana fechada + R$ 70 da atual. */
function mockDb(state) {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      const s = sql.replace(/\s+/g, ' ');
      if (s.includes('from public.monetization_config')) return { rows: [CFG_ROW] };
      if (s.includes('union')) return { rows: [{ courier_id: 'joao' }] };
      if (s.includes('from public.wallets') && s.includes('for update')) {
        return { rows: [{ available_cents: state.wallet }] };
      }
      if (s.includes('as unpaid_cents')) {
        return { rows: [{
          unpaid_cents: state.unpaidBeforeClose,
          frozen_cents: state.frozen,
          last_cycle_end: state.lastCycleEnd,
        }] };
      }
      if (s.includes("kind = 'courier_earning'") && s.includes('count(*)')) {
        return { rows: [{ n: 50 }] };
      }
      if (s.includes('select pix_key, pix_key_type from public.couriers')) {
        return { rows: [{ pix_key: '12345678901', pix_key_type: 'cpf' }] };
      }
      if (s.includes('insert into public.payouts')) {
        state.frozen += params[3];
        state.payout = {
          id: 'payout-1', courier_id: 'joao', amount_cents: params[3],
          status: 'scheduled', method: 'manual_pix',
          provider_transfer_id: null, pix_key_snapshot: params[7],
        };
        return { rows: [{ id: 'payout-1' }] };
      }
      if (s.includes('from public.payouts where id = $1 for update')) {
        return { rows: state.payout ? [state.payout] : [] };
      }
      if (s.includes('update public.wallets set available_cents = available_cents -')) {
        state.wallet -= params[1];
        return { rows: [] };
      }
      if (s.includes("update public.payouts set status = 'done'")) {
        state.payout.status = 'done';
        state.frozen -= state.payout.amount_cents;
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
}

test('fechamento congela R$ 5.000 e não zera os R$ 70 do ciclo novo', async () => {
  const state = { wallet: 507000, unpaidBeforeClose: 500000, frozen: 0, lastCycleEnd: null, payout: null };
  const db = mockDb(state);
  const created = await closeDueCycles(db, NOW);
  assert.equal(created.length, 1);
  assert.equal(created[0].amount_cents, 500000);
  assert.equal(created[0].deliveries_count, 50);
  assert.equal(state.wallet, 507000); // carteira intacta: total visível R$ 5.070
  // Rodar de novo no mesmo ciclo não congela outra vez.
  const again = await closeDueCycles(db, NOW);
  assert.equal(again.length, 0);
});

test('confirmar o Pix zera só o ciclo fechado; repetir não debita de novo', async () => {
  const state = { wallet: 507000, unpaidBeforeClose: 500000, frozen: 0, lastCycleEnd: null, payout: null };
  const db = mockDb(state);
  await closeDueCycles(db, NOW);
  const first = await confirmManualPayout(db, 'payout-1', 'admin-1', 'Pix feito');
  assert.equal(first.already_confirmed, false);
  assert.equal(first.wallet_cents, 7000); // sobram os R$ 70 da semana atual
  const second = await confirmManualPayout(db, 'payout-1', 'admin-1');
  assert.equal(second.already_confirmed, true);
  assert.equal(second.wallet_cents, 7000);
  assert.equal(state.wallet, 7000);
});

test('sem chave Pix não confirma; saldo menor que o devido também não', async () => {
  const noPix = {
    wallet: 500000, unpaidBeforeClose: 500000, frozen: 500000, lastCycleEnd: null,
    payout: {
      id: 'payout-1', courier_id: 'joao', amount_cents: 500000, status: 'scheduled',
      method: 'manual_pix', provider_transfer_id: null, pix_key_snapshot: null,
    },
  };
  const dbNoPix = mockDb(noPix);
  // Mock devolve chave no cadastro; força ausência trocando a resposta.
  const orig = dbNoPix.query.bind(dbNoPix);
  dbNoPix.query = async (sql, params) => (sql.includes('select pix_key, pix_key_type')
    ? { rows: [{ pix_key: null, pix_key_type: null }] } : orig(sql, params));
  await assert.rejects(confirmManualPayout(dbNoPix, 'payout-1', 'admin-1'),
    (e) => e.code === 'missing_pix');

  const short = {
    wallet: 1000, unpaidBeforeClose: 500000, frozen: 500000, lastCycleEnd: null,
    payout: {
      id: 'payout-1', courier_id: 'joao', amount_cents: 500000, status: 'scheduled',
      method: 'manual_pix', provider_transfer_id: null, pix_key_snapshot: 'cpf:12345678901',
    },
  };
  await assert.rejects(confirmManualPayout(mockDb(short), 'payout-1', 'admin-1'),
    (e) => e.code === 'insufficient_wallet');
});
