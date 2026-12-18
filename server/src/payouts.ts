import { one, query, type Db } from './db';
import { ApiError } from './errors';
import { getMonetizationConfig } from './monetization';

/**
 * Repasse semanal manual do motoboy (etapa B).
 *
 * Regra do dono: o ciclo semanal fecha no dia configurável pelo Admin
 * (00:00 America/Cuiaba) e CONGELA o valor devido da semana. Entregas
 * depois do fechamento acumulam no ciclo novo — o total continua visível
 * separado (ex.: R$ 5.000 do ciclo fechado + R$ 70 do atual = R$ 5.070).
 * O Admin paga o Pix manualmente no app InfinitePay e confirma no
 * painel: só então a carteira debita, e só o valor do ciclo fechado —
 * nunca os ganhos posteriores. Confirmar duas vezes não debita duas
 * vezes (transição de status com trava de linha). Com a Woovi ativa, a
 * parte do ciclo já creditada na subconta do motoboy sai por saque
 * automático (woovi_amount_cents); o restante (bônus, entregas de
 * antes da ativação) continua na fila manual. Um valor, um caminho.
 *
 * Fonte dos valores: ledger financial_transactions + wallets (existentes).
 * "Devido até o fechamento" = créditos de ganho/bônus até o instante do
 * fechamento, menos repasses já lançados e mensalidade debitada do saldo,
 * menos o que já está congelado em ciclos anteriores ainda não pagos.
 */

const CUIABA_OFFSET_MS = 4 * 3600_000; // UTC-4, sem horário de verão
const DAY_MS = 86400_000;

export const WEEKDAY_LABELS = [
  'domingo', 'segunda-feira', 'terça-feira', 'quarta-feira',
  'quinta-feira', 'sexta-feira', 'sábado',
];

/** Início do dia (00:00 Cuiabá) como instante UTC. */
export function cuiabaDayStart(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m - 1, d) + CUIABA_OFFSET_MS);
}

/** Data civil em Cuiabá para um instante. */
export function cuiabaParts(now: Date): { y: number; m: number; d: number; weekday: number } {
  const local = new Date(now.getTime() - CUIABA_OFFSET_MS);
  return {
    y: local.getUTCFullYear(), m: local.getUTCMonth() + 1,
    d: local.getUTCDate(), weekday: local.getUTCDay(),
  };
}

export interface CycleBoundaries {
  /** Último fechamento (<= agora): fim do ciclo congelado. */
  lastClose: Date;
  /** Início do ciclo atual (= último fechamento). */
  cycleStart: Date;
  /** Próximo fechamento. */
  nextClose: Date;
}

/** Fronteiras do ciclo semanal para o dia de fechamento configurado. */
export function cycleBoundaries(closeWeekday: number, now: Date = new Date()): CycleBoundaries {
  const wd = ((closeWeekday % 7) + 7) % 7;
  const { y, m, d, weekday } = cuiabaParts(now);
  const todayStart = cuiabaDayStart(y, m, d);
  const daysSinceClose = (weekday - wd + 7) % 7;
  const lastClose = new Date(todayStart.getTime() - daysSinceClose * DAY_MS);
  return {
    lastClose,
    cycleStart: lastClose,
    nextClose: new Date(lastClose.getTime() + 7 * DAY_MS),
  };
}

export type HistoryPeriod = 'week' | 'month' | 'quarter' | 'year';

/**
 * Janela do histórico financeiro (semanal/mensal/trimestral/anual) em
 * Cuiabá. offset 0 = período atual, -1 = anterior, etc. (nunca futuro).
 * Semana do histórico: segunda a domingo.
 */
export function historyRange(
  period: HistoryPeriod, offset: number, now: Date = new Date(),
): { start: Date; end: Date } {
  const off = Math.max(-240, Math.min(0, Math.trunc(offset) || 0));
  const { y, m, d, weekday } = cuiabaParts(now);
  switch (period) {
    case 'week': {
      const monday = new Date(cuiabaDayStart(y, m, d).getTime()
        - ((weekday + 6) % 7) * DAY_MS + off * 7 * DAY_MS);
      return { start: monday, end: new Date(monday.getTime() + 7 * DAY_MS) };
    }
    case 'month': {
      const start = cuiabaDayStart(y, m + off, 1);
      return { start, end: cuiabaDayStart(y, m + off + 1, 1) };
    }
    case 'quarter': {
      const qStartMonth = Math.floor((m - 1) / 3) * 3 + 1 + off * 3;
      return { start: cuiabaDayStart(y, qStartMonth, 1), end: cuiabaDayStart(y, qStartMonth + 3, 1) };
    }
    case 'year': {
      return { start: cuiabaDayStart(y + off, 1, 1), end: cuiabaDayStart(y + off + 1, 1, 1) };
    }
  }
}

/** Sinal de cada lançamento na carteira do motoboy (centavos). */
export function signedLedgerCents(kind: string, amountCents: number): number {
  switch (kind) {
    case 'courier_earning':
    case 'challenge_bonus':
    case 'payout_reversal':
      return Math.abs(amountCents);
    case 'payout':
      return -Math.abs(amountCents);
    case 'subscription_charge':
      // Mensalidade paga por Pix/cartão entra positiva (só registro, não
      // mexe na carteira); debitada do saldo entra negativa.
      return amountCents < 0 ? amountCents : 0;
    default:
      return 0;
  }
}

const LEDGER_SUM_SQL = `coalesce(sum(case
    when kind in ('courier_earning', 'challenge_bonus', 'payout_reversal') then abs(amount_cents)
    when kind = 'payout' then -abs(amount_cents)
    when kind = 'subscription_charge' and amount_cents < 0 then amount_cents
    else 0 end), 0)::bigint`;

const num = (v: unknown): number => Number(v ?? 0);
const iso = (v: unknown): string | null =>
  (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);
const dayStr = (d: Date): string =>
  new Date(d.getTime() - CUIABA_OFFSET_MS).toISOString().slice(0, 10);

/**
 * Coluna `date` do Postgres chega como Date (meia-noite local do
 * servidor) ou string ISO. String(Date).slice(0,10) virava
 * "Wed Dec 09" e a tela mostrava "undefined/undefined" — aqui sai
 * sempre YYYY-MM-DD civil, sem deslocar fuso.
 */
export function payoutPeriodDay(v: unknown): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const mm = String(v.getMonth() + 1).padStart(2, '0');
    const dd = String(v.getDate()).padStart(2, '0');
    return `${v.getFullYear()}-${mm}-${dd}`;
  }
  const text = String(v ?? '');
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? '' : payoutPeriodDay(parsed);
}

export interface ClosedCycle {
  payout_id: string; courier_id: string; amount_cents: number; deliveries_count: number;
}

/**
 * Fecha o ciclo vencido de todos os motoboys com valor devido.
 * Idempotente: rodar de novo no mesmo ciclo não cria outro repasse
 * (unique courier+period_start e a conta do já congelado). Pressupõe
 * transação; cada carteira é travada antes de calcular.
 */
export async function closeDueCycles(db: Db, now: Date = new Date()): Promise<ClosedCycle[]> {
  const cfg = await getMonetizationConfig(db);
  const { lastClose } = cycleBoundaries(cfg.payout_close_weekday, now);
  const candidates = await query<{ courier_id: string }>(db,
    `select courier_id from public.wallets where available_cents > 0
     union
     select courier_id from public.financial_transactions
      where courier_id is not null and kind in ('courier_earning', 'challenge_bonus')
        and created_at < $1
      group by courier_id`, [lastClose.toISOString()]);

  const created: ClosedCycle[] = [];
  for (const { courier_id } of candidates) {
    const wallet = await one<{ available_cents: number }>(db,
      'select available_cents from public.wallets where courier_id = $1 for update', [courier_id]);
    const walletCents = num(wallet?.available_cents);

    const agg = await one<{
      unpaid_cents: number; frozen_cents: number; held_cents: number;
      last_cycle_end: string | null;
    }>(db, `
      select
        (select ${LEDGER_SUM_SQL} from public.financial_transactions
          where courier_id = $1 and created_at < $2) as unpaid_cents,
        -- Congelado ainda dentro da carteira: ciclo agendado e saque
        -- manual antigo aguardando (sem débito na solicitação).
        ((select coalesce(sum(amount_cents), 0)::bigint from public.payouts
          where courier_id = $1 and status in ('scheduled', 'processing'))
         + (select coalesce(sum(amount_cents), 0)::bigint
              from public.manual_withdraw_requests
             where courier_id = $1 and status = 'aguardando'
               and wallet_debited_at is null)) as frozen_cents,
        -- Saque solicitado já debitado da carteira (2026-12-18): sai
        -- do devido do ciclo, mas não desconta da carteira de novo.
        (select coalesce(sum(amount_cents), 0)::bigint
           from public.manual_withdraw_requests
          where courier_id = $1 and status = 'aguardando'
            and wallet_debited_at is not null) as held_cents,
        (select max(cycle_end_at) from public.payouts
          where courier_id = $1 and status <> 'failed') as last_cycle_end`,
      [courier_id, lastClose.toISOString()]);

    const frozen = num(agg?.frozen_cents);
    const held = num(agg?.held_cents);
    // Devido do ciclo = não pago até o fechamento, menos o já congelado
    // e o saque aguardando, sem passar do saldo real da carteira (ex.:
    // mensalidade debitada do saldo depois do fechamento reduz o que
    // ainda dá pra repassar).
    const due = Math.min(num(agg?.unpaid_cents) - frozen - held, walletCents - frozen);
    if (due <= 0) continue;

    const lastEnd = agg?.last_cycle_end ? new Date(agg.last_cycle_end) : null;
    const cycleStart = lastEnd && lastEnd < lastClose
      ? lastEnd : new Date(lastClose.getTime() - 7 * DAY_MS);
    if (cycleStart >= lastClose) continue;

    await query(db, "select pg_advisory_xact_lock(hashtext('go-courier-money:' || $1))", [courier_id]);
    const deliveries = await one<{ n: number }>(db,
      `select count(*)::int as n from public.financial_transactions
        where courier_id = $1 and kind = 'courier_earning'
          and created_at >= $2 and created_at < $3`,
      [courier_id, cycleStart.toISOString(), lastClose.toISOString()]);
    const courier = await one<{ pix_key: string | null; pix_key_type: string | null }>(db,
      'select pix_key, pix_key_type from public.couriers where id = $1', [courier_id]);

    // Parte Woovi do ciclo: créditos de entrega ainda não vinculados
    // (pendente/creditado) até o fechamento, sem passar do devido.
    // Crédito pendente segura o saque, mas já reserva o valor fora da
    // fila manual — nunca os dois. Saque a qualquer hora já pago não
    // entra (status 'pago' e carteira já debitada).
    const wooviCredits = await query<{ delivery_id: string; amount_cents: number }>(db,
      `select delivery_id, amount_cents from public.woovi_delivery_credits
        where courier_id = $1 and status in ('pendente', 'processando', 'creditado', 'erro')
          and payout_id is null and withdrawal_id is null and created_at < $2
        order by created_at`,
      [courier_id, lastClose.toISOString()]).catch(() => []);
    // Mínimo de saque (padrão R$ 150 do dono) também no fechamento:
    // parte Woovi abaixo do mínimo não saca nem cai no manual —
    // acumula na subconta para a semana seguinte.
    const wooviAvailable = wooviCredits.reduce((sum, c) => sum + num(c.amount_cents), 0);
    let wooviAmount = Math.min(wooviAvailable, due);
    if (wooviAmount < cfg.woovi_withdraw_min_cents) wooviAmount = 0;
    const manualDue = due - Math.min(wooviAvailable, due);
    if (wooviAmount === 0 && manualDue <= 0) continue;
    const payoutAmount = wooviAmount + manualDue;
    const method = wooviAmount <= 0 ? 'manual_pix'
      : manualDue <= 0 ? 'woovi_subaccount' : 'misto';
    const row = await one<{ id: string }>(db, `
      insert into public.payouts(
        courier_id, period_start, period_end, amount_cents, status, method,
        deliveries_count, cycle_start_at, cycle_end_at, closed_at,
        pix_key_snapshot, idempotency_key, woovi_amount_cents)
      values ($1, $2, $3, $4, 'scheduled', $10, $5, $6, $7, now(), $8, $9, $11)
      on conflict (courier_id, period_start) do nothing
      returning id`,
      [courier_id, dayStr(cycleStart), dayStr(new Date(lastClose.getTime() - DAY_MS)),
       payoutAmount, num(deliveries?.n), cycleStart.toISOString(), lastClose.toISOString(),
       courier?.pix_key ? `${courier.pix_key_type ?? 'cpf'}:${courier.pix_key}` : null,
       `payout-manual:${courier_id}:${lastClose.toISOString()}`, method, wooviAmount]);
    if (!row) continue;
    if (wooviAmount > 0) {
      // Aloca os créditos (FIFO, parcial no último) para este ciclo;
      // crédito ainda pendente só vincula quando estiver creditado —
      // aqui entram os já creditados e os pendentes reservam pelo
      // payout_id para não caírem no manual.
      let remaining = wooviAmount;
      for (const credit of wooviCredits) {
        if (remaining <= 0) break;
        const take = Math.min(num(credit.amount_cents), remaining);
        if (take <= 0) continue;
        remaining -= take;
        await query(db,
          `insert into public.woovi_withdrawal_allocations
             (payout_id, delivery_id, amount_cents) values ($1, $2, $3)`,
          [row.id, credit.delivery_id, take]).catch(() => undefined);
        await query(db,
          `update public.woovi_delivery_credits
              set amount_cents = amount_cents - $2,
                  payout_id = case when amount_cents - $2 = 0 then $3 else payout_id end,
                  updated_at = now()
            where delivery_id = $1 and amount_cents >= $2`,
          [credit.delivery_id, take, row.id]);
      }
    }

    await query(db,
      `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
       values (null, 'payout.cycle_closed', 'payouts', $1, $2::jsonb)`,
      [row.id, JSON.stringify({
        courier_id, amount_cents: payoutAmount, woovi_amount_cents: wooviAmount, deliveries_count: num(deliveries?.n),
        cycle_start_at: cycleStart.toISOString(), cycle_end_at: lastClose.toISOString(),
      })]);
    await query(db,
      'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
      [courier_id, 'payout_closed', 'Repasse da semana fechado',
       `Seu ciclo fechou com R$ ${(payoutAmount / 100).toFixed(2).replace('.', ',')} a receber via Pix. `
       + 'As entregas de agora em diante contam para a próxima semana.',
       JSON.stringify({ payout_id: row.id, amount_cents: payoutAmount }),
       `payout-closed:${row.id}`]);
    created.push({
      payout_id: row.id, courier_id, amount_cents: payoutAmount,
      deliveries_count: num(deliveries?.n),
    });
  }
  return created;
}

export interface ConfirmPayoutResult {
  payout_id: string; courier_id: string; amount_cents: number;
  /** Parte baixada nesta confirmação manual (total menos parte Woovi). */
  manual_amount_cents: number;
  woovi_amount_cents: number;
  already_confirmed: boolean; wallet_cents: number;
}

/**
 * Confirma o Pix manual: debita SÓ a parte manual do ciclo fechado.
 * Ciclo misto continua 'scheduled' aguardando o saque Woovi; sem
 * parte Woovi, marca o repasse como feito. Auditoria e aviso sempre. Repetir a
 * confirmação devolve already_confirmed sem debitar de novo. Ganhos do
 * ciclo atual ficam intactos na carteira.
 */
export async function confirmManualPayout(
  db: Db, payoutId: string, actorId: string, note?: string | null,
): Promise<ConfirmPayoutResult> {
  const payout = await one<{
    id: string; courier_id: string; amount_cents: number; status: string;
    method: string; provider_transfer_id: string | null; pix_key_snapshot: string | null;
    woovi_amount_cents?: number | null; manual_confirmed_at?: string | null;
  }>(db, 'select * from public.payouts where id = $1 for update', [payoutId]);
  if (!payout) throw new ApiError(404, 'not_found', 'Repasse não encontrado.');

  const walletRow = await one<{ available_cents: number }>(db,
    'select available_cents from public.wallets where courier_id = $1 for update',
    [payout.courier_id]);
  const walletCents = num(walletRow?.available_cents);

  const totalAmount = num(payout.amount_cents);
  const wooviAmount = Math.min(num(payout.woovi_amount_cents), totalAmount);
  const manualAmount = totalAmount - wooviAmount;
  if (payout.status === 'done' || payout.manual_confirmed_at) {
    return {
      payout_id: payout.id, courier_id: payout.courier_id,
      amount_cents: totalAmount, manual_amount_cents: manualAmount,
      woovi_amount_cents: wooviAmount, already_confirmed: true,
      wallet_cents: walletCents,
    };
  }
  if (manualAmount <= 0) {
    throw new ApiError(409, 'woovi_payout',
      'Este ciclo sai pelo saque automático da subconta Woovi. '
      + 'Se ele falhar, use o fallback manual no card Woovi.');
  }
  if (payout.status === 'failed') {
    throw new ApiError(409, 'payout_failed', 'Este repasse falhou e o saldo já foi devolvido.');
  }
  if (!['manual_pix', 'misto'].includes(payout.method) || payout.provider_transfer_id) {
    throw new ApiError(409, 'payout_legacy',
      'Repasse automático antigo (Asaas): ele se conclui pelo retorno do provedor, não por aqui.');
  }

  let snapshot = payout.pix_key_snapshot;
  if (!snapshot) {
    const courier = await one<{ pix_key: string | null; pix_key_type: string | null }>(db,
      'select pix_key, pix_key_type from public.couriers where id = $1', [payout.courier_id]);
    if (!courier?.pix_key) {
      throw new ApiError(422, 'missing_pix',
        'O motoboy ainda não cadastrou a chave Pix. Sem chave não dá para confirmar o repasse.');
    }
    snapshot = `${courier.pix_key_type ?? 'cpf'}:${courier.pix_key}`;
  }
  const amount = manualAmount;
  if (walletCents < amount) {
    throw new ApiError(422, 'insufficient_wallet',
      'O saldo atual do motoboy é menor que o valor do ciclo fechado '
      + '(parte pode ter sido usada na mensalidade). Confira antes de pagar.');
  }

  await query(db,
    'update public.wallets set available_cents = available_cents - $2, updated_at = now() where courier_id = $1',
    [payout.courier_id, amount]);
  await query(db, `
    insert into public.financial_transactions(
      courier_id, payout_id, kind, amount_cents, bucket, available_at, released_at,
      idempotency_key, description)
    values ($1, $2, 'payout', $3, 'available', now(), now(), $4, 'Repasse semanal via Pix (manual)')
    on conflict (idempotency_key) do nothing`,
    [payout.courier_id, payout.id, amount, `payout_tx:${payout.id}`]);
  // Ciclo misto: confirmar a parte manual NÃO fecha o ciclo. Grava
  // manual_confirmed_at e mantém 'scheduled' para a parte Woovi sacar
  // no fechamento (ensureWeeklyWithdrawals); só vira 'done' quando o
  // saque Woovi pagar (finalizeWithdrawalPaid). Sem parte Woovi,
  // comportamento de sempre: fecha como 'done'.
  if (wooviAmount > 0) {
    await query(db, `
      update public.payouts
         set manual_confirmed_at = now(), confirmed_by = $2,
             confirm_note = $3, pix_key_snapshot = $4, updated_at = now()
       where id = $1 and status = 'scheduled' and manual_confirmed_at is null`,
      [payout.id, actorId, note?.trim() ? note.trim().slice(0, 300) : null, snapshot]);
  } else {
    await query(db, `
      update public.payouts
         set status = 'done', confirmed_at = now(), confirmed_by = $2,
             confirm_note = $3, pix_key_snapshot = $4, updated_at = now()
       where id = $1`,
      [payout.id, actorId, note?.trim() ? note.trim().slice(0, 300) : null, snapshot]);
  }
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, 'payout.confirmed', 'payouts', $2, $3::jsonb)`,
    [actorId, payout.id, JSON.stringify({
      courier_id: payout.courier_id, amount_cents: amount,
      woovi_amount_cents: wooviAmount, manual_confirmed: wooviAmount > 0,
      wallet_after_cents: walletCents - amount, note: note ?? null,
    })]);
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [payout.courier_id, 'payout_done', 'Repasse realizado',
     wooviAmount > 0
       ? `Parte manual do seu repasse (R$ ${(amount / 100).toFixed(2).replace('.', ',')}) `
         + 'foi enviada via Pix. O restante sai automático da sua subconta Woovi.'
       : `Seu repasse de R$ ${(amount / 100).toFixed(2).replace('.', ',')} foi enviado via Pix.`,
     JSON.stringify({ payout_id: payout.id }),
     wooviAmount > 0 ? `payout-manual:${payout.id}` : `payout-done:${payout.id}`]);

  return {
    payout_id: payout.id, courier_id: payout.courier_id, amount_cents: totalAmount,
    manual_amount_cents: amount, woovi_amount_cents: wooviAmount,
    already_confirmed: false, wallet_cents: walletCents - amount,
  };
}

export interface DuePayout {
  id: string; amount_cents: number; woovi_amount_cents: number;
  manual_amount_cents: number; manual_confirmed_at: string | null;
  deliveries_count: number; status: string;
  method: string; period_start: string; period_end: string;
  cycle_start_at: string | null; cycle_end_at: string | null;
  closed_at: string | null; confirmed_at: string | null; created_at: string;
}

const payoutView = (r: Record<string, unknown>): DuePayout => ({
  id: String(r.id), amount_cents: num(r.amount_cents),
  woovi_amount_cents: num(r.woovi_amount_cents),
  manual_amount_cents: Math.max(0, num(r.amount_cents) - num(r.woovi_amount_cents)),
  manual_confirmed_at: iso(r.manual_confirmed_at),
  deliveries_count: num(r.deliveries_count), status: String(r.status),
  method: String(r.method ?? 'asaas'),
  period_start: payoutPeriodDay(r.period_start),
  period_end: payoutPeriodDay(r.period_end),
  cycle_start_at: iso(r.cycle_start_at), cycle_end_at: iso(r.cycle_end_at),
  closed_at: iso(r.closed_at), confirmed_at: iso(r.confirmed_at),
  created_at: iso(r.created_at) ?? '',
});

/**
 * Resumo do repasse de um motoboy: devido (ciclos fechados), acumulando
 * no ciclo atual e total — sempre separados, como o dono pediu.
 */
export async function courierPayoutSummary(db: Db, courierId: string, now: Date = new Date()) {
  const cfg = await getMonetizationConfig(db);
  const bounds = cycleBoundaries(cfg.payout_close_weekday, now);
  const wallet = await one<{ available_cents: number; pending_cents: number }>(db,
    'select available_cents, pending_cents from public.wallets where courier_id = $1', [courierId]);
  const dues = (await query<Record<string, unknown>>(db,
    `select * from public.payouts
      where courier_id = $1 and status in ('scheduled', 'processing')
      order by cycle_end_at nulls first, created_at`, [courierId])).map(payoutView);
  const dueCents = dues.reduce((s, p) => s + p.amount_cents, 0);
  const walletCents = num(wallet?.available_cents);
  const accumulating = Math.max(0, walletCents - dueCents);
  const accDeliveries = await one<{ n: number; earned: number }>(db,
    `select count(*) filter (where kind = 'courier_earning')::int as n,
            coalesce(sum(amount_cents) filter (where kind in ('courier_earning', 'challenge_bonus')), 0)::bigint as earned
       from public.financial_transactions
      where courier_id = $1 and created_at >= $2`,
    [courierId, bounds.cycleStart.toISOString()]);
  return {
    close_weekday: cfg.payout_close_weekday,
    close_weekday_label: WEEKDAY_LABELS[cfg.payout_close_weekday],
    cycle_start_at: bounds.cycleStart.toISOString(),
    next_close_at: bounds.nextClose.toISOString(),
    wallet_cents: walletCents,
    pending_cents: num(wallet?.pending_cents),
    due_cents: dueCents,
    due_payouts: dues,
    accumulating_cents: accumulating,
    accumulating_deliveries: num(accDeliveries?.n),
    accumulating_earned_cents: num(accDeliveries?.earned),
    total_cents: walletCents,
  };
}

/** Tela de Repasses do Admin: total a repassar + linha por motoboy. */
export async function adminPayoutsView(db: Db, now: Date = new Date()) {
  await closeDueCycles(db, now);
  const cfg = await getMonetizationConfig(db);
  const bounds = cycleBoundaries(cfg.payout_close_weekday, now);
  const rows = await query<Record<string, unknown>>(db, `
    select c.id as courier_id, p.full_name as name, p.email,
           c.pix_key, c.pix_key_type, c.pix_holder_name, c.payout_terms_accepted_at,
           coalesce(w.available_cents, 0) as wallet_cents,
           coalesce((select sum(po.amount_cents) from public.payouts po
                      where po.courier_id = c.id and po.status in ('scheduled', 'processing')), 0)::bigint as due_cents,
           (select count(*)::int from public.financial_transactions t
             where t.courier_id = c.id and t.kind = 'courier_earning' and t.created_at >= $1)
             as accumulating_deliveries
      from public.couriers c
      join public.profiles p on p.id = c.id and p.deleted_at is null
      left join public.wallets w on w.courier_id = c.id
     where c.approval_status = 'approved'
       and (coalesce(w.available_cents, 0) > 0
            or exists (select 1 from public.payouts po
                        where po.courier_id = c.id and po.status in ('scheduled', 'processing')))
     order by due_cents desc, p.full_name`, [bounds.cycleStart.toISOString()]);

  const dueRows = await query<Record<string, unknown>>(db,
    `select * from public.payouts where status in ('scheduled', 'processing')
      order by cycle_end_at nulls first, created_at`);
  const duesByCourier = new Map<string, DuePayout[]>();
  for (const r of dueRows) {
    const list = duesByCourier.get(String(r.courier_id)) ?? [];
    list.push(payoutView(r));
    duesByCourier.set(String(r.courier_id), list);
  }

  const couriers = rows.map((r) => {
    const wallet = num(r.wallet_cents);
    const due = num(r.due_cents);
    return {
      courier_id: String(r.courier_id), name: String(r.name ?? ''),
      email: (r.email as string | null) ?? null,
      pix_key: (r.pix_key as string | null) ?? null,
      pix_key_type: (r.pix_key_type as string | null) ?? null,
      pix_holder_name: (r.pix_holder_name as string | null) ?? null,
      payout_terms_accepted_at: iso(r.payout_terms_accepted_at),
      wallet_cents: wallet,
      due_cents: due,
      due_payouts: duesByCourier.get(String(r.courier_id)) ?? [],
      accumulating_cents: Math.max(0, wallet - due),
      accumulating_deliveries: num(r.accumulating_deliveries),
      total_cents: wallet,
    };
  });

  const history = (await query<Record<string, unknown>>(db, `
    select po.*, p.full_name as courier_name
      from public.payouts po join public.profiles p on p.id = po.courier_id
     where po.status in ('done', 'failed')
     order by coalesce(po.confirmed_at, po.updated_at) desc limit 200`))
    .map((r) => ({ ...payoutView(r), courier_id: String(r.courier_id), courier_name: String(r.courier_name ?? '') }));

  return {
    close_weekday: cfg.payout_close_weekday,
    close_weekday_label: WEEKDAY_LABELS[cfg.payout_close_weekday],
    cycle_start_at: bounds.cycleStart.toISOString(),
    next_close_at: bounds.nextClose.toISOString(),
    totals: {
      due_cents: couriers.reduce((s, c) => s + c.due_cents, 0),
      due_couriers: couriers.filter((c) => c.due_cents > 0).length,
      accumulating_cents: couriers.reduce((s, c) => s + c.accumulating_cents, 0),
      wallet_cents: couriers.reduce((s, c) => s + c.wallet_cents, 0),
    },
    couriers,
    history,
  };
}

/**
 * Histórico financeiro do motoboy por período: total ganho, entregas,
 * repasses recebidos e extrato detalhado (entregas, bônus, repasses e
 * mensalidade debitada do saldo).
 */
export async function courierFinancialHistory(
  db: Db, courierId: string, period: HistoryPeriod, offset: number, now: Date = new Date(),
) {
  const { start, end } = historyRange(period, offset, now);
  const totals = await one<{
    earned_cents: number; deliveries: number; bonus_cents: number;
  }>(db, `
    select coalesce(sum(amount_cents) filter (where kind = 'courier_earning'), 0)::bigint as earned_cents,
           count(*) filter (where kind = 'courier_earning')::int as deliveries,
           coalesce(sum(amount_cents) filter (where kind = 'challenge_bonus'), 0)::bigint as bonus_cents
      from public.financial_transactions
     where courier_id = $1 and created_at >= $2 and created_at < $3`,
    [courierId, start.toISOString(), end.toISOString()]);
  const payoutsAgg = await one<{ received_cents: number; received_count: number }>(db, `
    select coalesce(sum(amount_cents), 0)::bigint as received_cents, count(*)::int as received_count
      from public.payouts
     where courier_id = $1 and status = 'done'
       and coalesce(confirmed_at, updated_at) >= $2
       and coalesce(confirmed_at, updated_at) < $3`,
    [courierId, start.toISOString(), end.toISOString()]);
  const items = await query<Record<string, unknown>>(db, `
    select t.id, t.kind, t.amount_cents, t.created_at, t.description,
           d.code as delivery_code, d.pickup_name as store_name,
           d.dropoff_district, d.dropoff_city
      from public.financial_transactions t
      left join public.deliveries d on d.id = t.delivery_id
     where t.courier_id = $1 and t.created_at >= $2 and t.created_at < $3
       and t.kind in ('courier_earning', 'challenge_bonus', 'payout',
                      'payout_reversal', 'subscription_charge')
       and (t.kind <> 'subscription_charge' or t.amount_cents < 0)
     order by t.created_at desc limit 300`,
    [courierId, start.toISOString(), end.toISOString()]);
  const earned = num(totals?.earned_cents);
  const bonus = num(totals?.bonus_cents);
  return {
    period,
    offset: Math.max(-240, Math.min(0, Math.trunc(offset) || 0)),
    range: {
      start_at: start.toISOString(), end_at: end.toISOString(),
      start_date: dayStr(start), end_date: dayStr(new Date(end.getTime() - DAY_MS)),
    },
    totals: {
      earned_cents: earned,
      bonus_cents: bonus,
      total_earned_cents: earned + bonus,
      deliveries: num(totals?.deliveries),
      payouts_received_cents: num(payoutsAgg?.received_cents),
      payouts_received_count: num(payoutsAgg?.received_count),
    },
    items: items.map((r) => ({
      id: String(r.id), kind: String(r.kind),
      amount_cents: signedLedgerCents(String(r.kind), num(r.amount_cents)),
      created_at: iso(r.created_at), description: (r.description as string | null) ?? null,
      delivery_code: (r.delivery_code as string | null) ?? null,
      store_name: (r.store_name as string | null) ?? null,
      dropoff_district: (r.dropoff_district as string | null) ?? null,
      dropoff_city: (r.dropoff_city as string | null) ?? null,
    })),
  };
}
