import { config, infinitepayConfigured } from './config';
import { one, query, tx, type Db } from './db';
import { ApiError } from './errors';
import { safeReceiptUrl } from './receipt';
import {
  captureMethodToMethod, createInfinitePayLink, infinitepayWebhookUrl,
} from './infinitepay';
import {
  assertCanCharge, gatewayNotConfiguredError, getMonetizationConfig,
  infinitepayEnabledFor, modelName, type MonetizationConfig,
} from './monetization';

/**
 * Assinatura do entregador (mensalidade) — separada do cadastro.
 * Cadastro gratuito; para RECEBER CHAMADOS é preciso assinatura válida
 * (período gratuito, ativa ou isenta) quando o modelo/toggle está ativo.
 * Vencida: não fica online, não recebe/aceita chamados (backend), conclui
 * as entregas já iniciadas e mantém acesso a saldo/suporte/histórico.
 * Desbloqueio automático após a confirmação do pagamento.
 */

export const SUBSCRIPTION_BLOCK_MESSAGE =
  'Mensalidade vencida. Pague e volte a receber chamados.';
export const SUBSCRIPTION_AWAITING_MESSAGE = SUBSCRIPTION_BLOCK_MESSAGE;

/** Nível de acesso definido pelo admin: grátis recebe sempre; pro só com mensalidade em dia. */
export type AccessLevel = 'free' | 'pro';
export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = { free: 'Grátis', pro: 'Pro' };
export function normalizeAccessLevel(v: unknown): AccessLevel {
  return v === 'pro' ? 'pro' : 'free';
}

/**
 * Fim do dia do vencimento em America/Cuiaba (UTC-4, sem horário de verão):
 * vence dia 10 → recebe até 23:59 do dia 10; 00:00 do dia 11 bloqueia.
 * Retorna o instante do bloqueio (meia-noite do dia seguinte, Cuiaba).
 */
export function dueDayBlockAt(due: Date): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Cuiaba', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(due);
  const get = (t: string) => Number(parts.find((x) => x.type === t)?.value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day') + 1, 4, 0, 0));
}

export type SubscriptionStatus =
  | 'trial' | 'active' | 'awaiting_payment' | 'near_due'
  | 'expired' | 'cancelled' | 'exempt' | 'suspended' | 'free';

export const STATUS_LABELS: Record<SubscriptionStatus, string> = {
  trial: 'Período gratuito',
  active: 'Ativa',
  awaiting_payment: 'Aguardando pagamento',
  near_due: 'Próxima do vencimento',
  expired: 'Vencida',
  cancelled: 'Cancelada',
  exempt: 'Isenta',
  suspended: 'Suspensa',
  free: 'Grátis',
};

export interface SubscriptionRow {
  courier_id: string;
  plan_name: string;
  price_cents: number;
  status: string;
  started_at: Date | string | null;
  current_period_start: Date | string | null;
  current_period_end: Date | string | null;
  trial_started_at: Date | string | null;
  trial_ends_at: Date | string | null;
  paid_until: Date | string | null;
  next_due_at: Date | string | null;
  auto_renew: boolean;
  cancelled_at: Date | string | null;
  exempt_until: Date | string | null;
  exempt_permanent: boolean;
  suspended_at: Date | string | null;
  discount_bps: number;
  trial_used: boolean;
  last_payment_at: Date | string | null;
  provider_subscription_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  [k: string]: unknown;
}

export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/** Soma 1 mês mantendo o dia (31/jan → 28/fev, sem pular para março). */
export function addOneMonth(from: Date): Date {
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export function toDate(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}
const iso = (v: Date | string | null | undefined): string | null => toDate(v)?.toISOString() ?? null;

export interface DerivedSubscription {
  status: SubscriptionStatus;
  eligible: boolean;
  blocked: boolean;
  block_message: string | null;
  valid_until: Date | null;
  next_due_at: Date | null;
  days_remaining: number | null;
  progress_percent: number | null;
  trial: boolean;
  price_cents: number;
  amount_due_cents: number;
}

/** Derivação autoritativa do status a partir das datas + configuração. */
export function deriveSubscription(
  sub: SubscriptionRow | null, cfg: MonetizationConfig, now = new Date(),
  accessLevel: AccessLevel = 'pro',
): DerivedSubscription {
  const price = cfg.subscription_price_cents;
  const discountBps = sub ? Number(sub.discount_bps ?? 0) : 0;
  const amountDue = Math.round((price * (10000 - discountBps)) / 10000);
  const base: DerivedSubscription = {
    status: 'awaiting_payment', eligible: false, blocked: false, block_message: null,
    valid_until: null, next_due_at: null, days_remaining: null, progress_percent: null,
    trial: false, price_cents: price, amount_due_cents: amountDue,
  };
  // Suspensão/cancelamento do admin bloqueiam em qualquer nível.
  if (sub && (sub.status === 'suspended' || sub.suspended_at)) {
    return { ...base, status: 'suspended', blocked: true, block_message: 'Sua assinatura está suspensa. Fale com o suporte.' };
  }
  if (sub && (sub.status === 'cancelled' || sub.cancelled_at)) {
    return { ...base, status: 'cancelled', blocked: true, block_message: SUBSCRIPTION_BLOCK_MESSAGE };
  }
  // Nível Grátis: recebe chamados sempre, até o admin mudar para Pro.
  if (accessLevel === 'free') {
    return { ...base, status: 'free', eligible: true };
  }
  // Nível Pro: só dentro do prazo mensal pago (ou isenção do admin).
  // Mudou para Pro e não pagou = não recebe chamados.
  if (!sub) {
    return { ...base, blocked: true, block_message: SUBSCRIPTION_AWAITING_MESSAGE };
  }
  const trialEnds = toDate(sub.trial_ends_at);
  const paidUntil = toDate(sub.paid_until);
  const exemptUntil = toDate(sub.exempt_until);
  const graceMs = cfg.grace_days * 86400_000;

  if (sub.exempt_permanent || (exemptUntil && exemptUntil > now)) {
    const valid = sub.exempt_permanent ? null : exemptUntil;
    return {
      ...base, status: 'exempt', eligible: true, valid_until: valid,
      next_due_at: valid, days_remaining: valid ? daysBetween(now, valid) : null,
    };
  }
  const validUntil = paidUntil;
  const inTrial = false;
  void trialEnds;
  // Vence dia 10: recebe até 23:59 do dia 10 (Cuiaba); 00:00 do dia 11 bloqueia.
  const blockAt = validUntil ? new Date(dueDayBlockAt(validUntil).getTime() + graceMs) : null;

  if (validUntil && blockAt && blockAt > now) {
    const days = Math.max(0, Math.ceil((blockAt.getTime() - now.getTime()) / 86400_000) - 1);
    const status: SubscriptionStatus = days <= 7 ? 'near_due' : 'active';
    const periodStart = toDate(sub.current_period_start);
    return {
      ...base, status, eligible: true, valid_until: validUntil, next_due_at: validUntil,
      days_remaining: days, trial: inTrial,
      progress_percent: progress(periodStart, validUntil, now),
    };
  }
  const everHadPeriod = !!paidUntil || !!exemptUntil;
  const status: SubscriptionStatus = everHadPeriod ? 'expired' : 'awaiting_payment';
  return {
    ...base, status, eligible: false, blocked: true,
    block_message: status === 'expired' ? SUBSCRIPTION_BLOCK_MESSAGE : SUBSCRIPTION_AWAITING_MESSAGE,
    valid_until: validUntil, next_due_at: validUntil ?? toDate(sub.next_due_at),
    days_remaining: validUntil ? Math.max(0, daysBetween(now, validUntil)) : null,
  };
}

function daysBetween(from: Date, to: Date): number {
  return Math.ceil((to.getTime() - from.getTime()) / 86400_000);
}
function progress(start: Date | null, end: Date, now: Date): number | null {
  if (!start || end <= start) return null;
  const pct = ((now.getTime() - start.getTime()) / (end.getTime() - start.getTime())) * 100;
  return Math.min(100, Math.max(0, Math.round(pct)));
}

export async function loadSubscription(db: Db, courierId: string): Promise<SubscriptionRow | null> {
  return one<SubscriptionRow>(db,
    'select * from public.courier_subscriptions where courier_id = $1', [courierId]);
}

export async function ensureSubscriptionRow(db: Db, courierId: string): Promise<SubscriptionRow | null> {
  await query(db, 'select * from public.ensure_courier_subscription($1)', [courierId]);
  return loadSubscription(db, courierId);
}

export async function loadAccessLevel(db: Db, courierId: string): Promise<AccessLevel> {
  const c = await one<{ access_level: string | null }>(db,
    'select access_level from public.couriers where id = $1', [courierId]);
  return normalizeAccessLevel(c?.access_level);
}

async function balanceCents(db: Db, courierId: string): Promise<number> {
  const w = await one<{ available_cents: number }>(db,
    'select available_cents from public.wallets where courier_id = $1', [courierId]);
  return Number(w?.available_cents ?? 0);
}

/** Visão da assinatura no contrato da API (+ campos legados aditivos). */
export async function subscriptionView(db: Db, courierId: string) {
  const cfg = await getMonetizationConfig(db);
  const courier = await one<{ approval_status: string; access_level: string | null; is_test_account: boolean }>(db,
    'select approval_status, access_level, public.is_test_account(id) as is_test_account from public.couriers where id = $1', [courierId]);
  const approved = courier?.approval_status === 'approved' || courier?.is_test_account === true;
  const accessLevel = normalizeAccessLevel(courier?.access_level);
  const sub = approved ? await ensureSubscriptionRow(db, courierId) : await loadSubscription(db, courierId);
  if (approved) {
    await sweepSubscriptionNotifications(db, courierId).catch(() => undefined);
  }
  const fresh = sub ? await loadSubscription(db, courierId) : sub;
  const d = deriveSubscription(fresh, cfg, new Date(), accessLevel);
  const payments = await query(db,
    `select id, amount_cents, method, status, created_at, paid_at, receipt_url,
            discount_cents, gateway_fee_cents, net_cents, period_start, period_end,
            provider, checkout_url, expires_at, capture_method, paid_amount_cents
       from public.subscription_payments where courier_id = $1
      order by created_at desc limit 50`, [courierId]);
  const balance = await balanceCents(db, courierId);
  const status: SubscriptionStatus | 'pending_approval' = approved ? d.status : 'pending_approval';
  return {
    plan_name: fresh?.plan_name ?? cfg.plan_name,
    price_cents: d.price_cents,
    amount_due_cents: d.amount_due_cents,
    discount_bps: Number(fresh?.discount_bps ?? 0),
    status,
    status_label: approved ? STATUS_LABELS[d.status] : 'Cadastro em análise',
    access_level: accessLevel,
    access_level_label: ACCESS_LEVEL_LABELS[accessLevel],
    required: accessLevel === 'pro',
    payments_enabled: infinitepayConfigured() && infinitepayEnabledFor(cfg, 'subscription'),
    model: modelName(cfg.model),
    model_id: cfg.model,
    started_at: iso(fresh?.started_at),
    current_period_start: iso(fresh?.current_period_start),
    current_period_end: iso(fresh?.current_period_end),
    next_due_at: d.next_due_at?.toISOString() ?? null,
    days_remaining: d.days_remaining,
    progress_percent: d.progress_percent,
    trial: d.trial,
    trial_enabled: cfg.trial_enabled,
    trial_days: cfg.trial_days,
    trial_started_at: iso(fresh?.trial_started_at),
    trial_ends_at: iso(fresh?.trial_ends_at),
    auto_renew: fresh?.auto_renew === true,
    auto_renew_enabled: cfg.auto_renew_enabled,
    blocked: approved && d.blocked,
    block_message: approved && d.blocked ? d.block_message : null,
    payments: payments.map((p) => ({
      id: p.id, amount_cents: Number(p.amount_cents), method: p.method, status: p.status,
      created_at: iso(p.created_at as Date), paid_at: iso(p.paid_at as Date | null),
      receipt_url: p.receipt_url ?? null,
      discount_cents: Number(p.discount_cents ?? 0),
      gateway_fee_cents: Number(p.gateway_fee_cents ?? 0),
      net_cents: Number(p.net_cents ?? 0),
      period_start: iso(p.period_start as Date | null),
      period_end: iso(p.period_end as Date | null),
      provider: (p.provider as string | null) ?? null,
      checkout_url: (p.checkout_url as string | null) ?? null,
      expires_at: iso(p.expires_at as Date | null),
      capture_method: (p.capture_method as string | null) ?? null,
      paid_amount_cents: p.paid_amount_cents == null ? null : Number(p.paid_amount_cents),
    })),
    active: d.eligible,
    eligible: d.eligible,
    monthly_cents: d.price_cents,
    paid_until: iso(fresh?.paid_until),
    valid_until: d.valid_until?.toISOString() ?? null,
    balance_cents: balance,
    amount_needed_cents: d.eligible ? 0 : Math.max(0, d.amount_due_cents - balance),
    renewed: false,
  };
}

export type SubscriptionView = Awaited<ReturnType<typeof subscriptionView>>;

/**
 * Bloqueio de chamados/online: vencida não recebe nem aceita; força
 * offline e expira ofertas pendentes (entrega iniciada não é tocada).
 */
export async function assertCourierCanReceive(db: Db, courierId: string): Promise<void> {
  const cfg = await getMonetizationConfig(db);
  const accessLevel = await loadAccessLevel(db, courierId);
  const sub = await ensureSubscriptionRow(db, courierId);
  const d = deriveSubscription(sub, cfg, new Date(), accessLevel);
  if (d.eligible) return;
  await query(db, 'update public.couriers set is_online = false where id = $1', [courierId]);
  await query(db,
    'update public.courier_sessions set ended_at = now() where courier_id = $1 and ended_at is null',
    [courierId]);
  await query(db,
    `update public.delivery_offers set status = 'expired', responded_at = now()
      where courier_id = $1 and status = 'pending'`, [courierId]);
  throw new ApiError(402, 'subscription_expired', d.block_message ?? SUBSCRIPTION_BLOCK_MESSAGE);
}

// ---------------------------------------------------------------------
// Pagamento da mensalidade. Crédito do período só após confirmação.
// ---------------------------------------------------------------------

export interface PreparedSubscriptionPayment {
  payment_id: string;
  amount_cents: number;
  discount_cents: number;
  method: 'pix' | 'credit_card';
  /** Quem cobra: InfinitePay (produção), teste local ou interno (R$ 0). */
  provider: 'infinitepay' | 'test' | 'internal' | string;
  courier: { full_name: string; cpf: string | null; email: string | null; phone: string | null };
  asaas_customer_id: string | null;
  auto_renew: boolean;
  existing?: Record<string, unknown>;
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Mensalidade de R$ 0 (preço zerado ou desconto de 100%) confirma sem
 * gateway: sem trava, repetir a chamada empilharia meses grátis sem fim
 * (válidos mesmo depois de o preço/desconto voltar). Um período pago
 * vigente já basta; renova de novo só quando ele vencer.
 */
function assertZeroAmountNotStacking(amountCents: number, sub: SubscriptionRow | null): void {
  if (amountCents !== 0) return;
  const paidUntil = toDate(sub?.paid_until);
  if (paidUntil && paidUntil > new Date()) {
    throw new ApiError(409, 'subscription_already_active',
      'Sua assinatura já está ativa para o período vigente.');
  }
}

export async function prepareSubscriptionPayment(
  db: Db, courierId: string, method: 'pix' | 'credit_card',
  opts: { idempotencyKey?: string | null; autoRenew?: boolean },
): Promise<PreparedSubscriptionPayment> {
  const cfg = await getMonetizationConfig(db);
  const courier = await one<{ approval_status: string; asaas_customer_id: string | null; access_level: string | null }>(db,
    'select approval_status, asaas_customer_id, access_level from public.couriers where id = $1', [courierId]);
  if (normalizeAccessLevel(courier?.access_level) === 'free') {
    throw new ApiError(409, 'subscription_not_required',
      'Seu nível de acesso é Grátis; não há mensalidade a pagar.');
  }
  if (!courier || courier.approval_status !== 'approved') {
    throw new ApiError(403, 'forbidden_role', 'A mensalidade vale depois que seu cadastro for aprovado.');
  }
  await ensureSubscriptionRow(db, courierId);
  // Trava a linha da assinatura: prepara/renovações simultâneas (ex.: R$ 0)
  // serializam aqui e relêem o período vigente, sem empilhar meses.
  const sub = await one<SubscriptionRow>(db,
    'select * from public.courier_subscriptions where courier_id = $1 for update', [courierId]);
  const d = deriveSubscription(sub, cfg, new Date(), 'pro');
  if (d.status === 'exempt') {
    throw new ApiError(409, 'subscription_exempt', 'Sua assinatura está isenta; não há mensalidade a pagar.');
  }
  if (d.status === 'suspended') {
    throw new ApiError(403, 'subscription_suspended', 'Sua assinatura está suspensa. Fale com o suporte.');
  }
  if (d.status === 'cancelled') {
    // Cancelamento do admin não se desfaz pagando: só a reativação dele.
    throw new ApiError(403, 'subscription_cancelled', 'Sua assinatura foi cancelada. Fale com o suporte.');
  }
  const idem = opts.idempotencyKey
    ? `sub-pay:${courierId}:${opts.idempotencyKey}` : `sub-pay:${courierId}:${randomSuffix()}`;
  const existing = await one<Record<string, unknown>>(db,
    'select * from public.subscription_payments where idempotency_key = $1', [idem]);
  const profile = await one<{ full_name: string; cpf: string | null; email: string | null; phone: string | null }>(db,
    'select full_name, cpf, email, phone from public.profiles where id = $1', [courierId]);
  const autoRenew = cfg.auto_renew_enabled && (opts.autoRenew ?? sub?.auto_renew === true);
  if (existing) {
    return {
      payment_id: String(existing.id), amount_cents: Number(existing.amount_cents),
      discount_cents: Number(existing.discount_cents ?? 0), method,
      provider: String(existing.provider ?? 'asaas'),
      courier: profile!, asaas_customer_id: courier.asaas_customer_id,
      auto_renew: autoRenew, existing,
    };
  }
  assertZeroAmountNotStacking(d.amount_due_cents, sub);
  const discount = d.price_cents - d.amount_due_cents;
  // R$ 0 confirma sem gateway; acima disso, InfinitePay configurada+ligada
  // ou modo de teste local — senão 503/409 honesto, sem cair p/ outro gateway.
  const provider = d.amount_due_cents === 0 ? 'internal' : assertCanCharge(cfg, 'subscription');
  const row = await one<{ id: string }>(db,
    `insert into public.subscription_payments(
       courier_id, amount_cents, discount_cents, method, status, provider, environment,
       auto_renew, idempotency_key)
     values ($1, $2, $3, $4, 'pending', $5, $6, $7, $8)
     on conflict (idempotency_key) do nothing returning id`,
    [courierId, d.amount_due_cents, discount, method,
     provider, provider === 'infinitepay' ? 'production' : provider, autoRenew, idem]);
  if (!row) {
    const raced = await one<Record<string, unknown>>(db,
      'select * from public.subscription_payments where idempotency_key = $1', [idem]);
    return {
      payment_id: String(raced!.id), amount_cents: Number(raced!.amount_cents),
      discount_cents: Number(raced!.discount_cents ?? 0), method,
      provider: String(raced!.provider ?? provider), courier: profile!,
      asaas_customer_id: courier.asaas_customer_id, auto_renew: autoRenew, existing: raced!,
    };
  }
  return {
    payment_id: row.id, amount_cents: d.amount_due_cents, discount_cents: discount,
    method, provider, courier: profile!, asaas_customer_id: courier.asaas_customer_id,
    auto_renew: autoRenew,
  };
}

/**
 * Confirma um pagamento e estende o período em 1 mês a partir do fim da
 * validade atual (pagar no grátis não perde o grátis) ou de agora.
 * Idempotente; desbloqueia na hora.
 */
export interface ConfirmSubscriptionInfo {
  receiptUrl?: string | null;
  txid?: string | null;
  gatewayFeeCents?: number | null;
  captureMethod?: string | null;
  paidAmountCents?: number | null;
  transactionNsu?: string | null;
  invoiceSlug?: string | null;
}

export async function confirmSubscriptionPayment(
  db: Db, paymentId: string,
  info: ConfirmSubscriptionInfo = {},
): Promise<{ duplicate: boolean; courier_id: string }> {
  const pay = await one<Record<string, unknown>>(db,
    'select * from public.subscription_payments where id = $1 for update', [paymentId]);
  if (!pay) throw new ApiError(404, 'not_found', 'Pagamento não encontrado.');
  const courierId = String(pay.courier_id);
  if (pay.status === 'confirmed' || pay.status === 'refunded' || pay.status === 'chargeback') {
    // Repetido não estende de novo; só completa dados do provedor que faltam.
    if (pay.status === 'confirmed') {
      await query(db,
        `update public.subscription_payments set
           capture_method = coalesce(capture_method, $2),
           paid_amount_cents = coalesce(paid_amount_cents, $3),
           provider_transaction_nsu = coalesce(provider_transaction_nsu, $4),
           provider_invoice_slug = coalesce(provider_invoice_slug, $5),
           receipt_url = coalesce(receipt_url, $6),
           method = coalesce($7, method), updated_at = now()
         where id = $1`,
        [paymentId, info.captureMethod ?? null, info.paidAmountCents ?? null,
         info.transactionNsu ?? null, info.invoiceSlug ?? null,
         safeReceiptUrl(info.receiptUrl), captureMethodToMethod(info.captureMethod)]);
    }
    return { duplicate: true, courier_id: courierId };
  }
  const cfg = await getMonetizationConfig(db);
  const sub = await one<SubscriptionRow>(db,
    'select * from public.courier_subscriptions where courier_id = $1 for update', [courierId]);
  const now = new Date();
  // Cobrança pendente paga DEPOIS de o admin cancelar/suspender não
  // reativa nem estende: fica registrada p/ estorno manual (auditoria),
  // sem divergir TS (bloqueia) x SQL (elegibilidade).
  if (sub && (sub.cancelled_at || sub.suspended_at
      || sub.status === 'cancelled' || sub.status === 'suspended')) {
    await query(db,
      `update public.subscription_payments
          set status = 'failed', paid_at = coalesce(paid_at, now()),
              failure_reason = 'Assinatura cancelada/suspensa pelo admin; estornar o valor pago',
              updated_at = now()
        where id = $1`, [paymentId]);
    await query(db,
      `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
       values (null, 'subscription_payment.blocked_cancelled', 'subscription_payments', $1, $2::jsonb)`,
      [paymentId, JSON.stringify({ courier_id: courierId, amount_cents: Number(pay.amount_cents) })]);
    return { duplicate: true, courier_id: courierId };
  }
  // R$ 0 sob concorrência: confirmações simultâneas serializam no lock da
  // assinatura; a segunda vê período vigente e não empilha outro mês.
  if (Number(pay.amount_cents) === 0) {
    const paidUntil = toDate(sub?.paid_until);
    if (paidUntil && dueDayBlockAt(paidUntil) > now) {
      await query(db,
        `update public.subscription_payments
            set status = 'failed', failure_reason = 'Período vigente já ativo (R$ 0 não empilha)',
                updated_at = now()
          where id = $1`, [paymentId]);
      return { duplicate: true, courier_id: courierId };
    }
  }
  const ends = [toDate(sub?.paid_until), toDate(sub?.exempt_until)]
    .filter((x): x is Date => !!x && dueDayBlockAt(x) > now);
  const periodStart = ends.length ? new Date(Math.max(...ends.map((x) => x.getTime()))) : now;
  const periodEnd = addOneMonth(periodStart);
  const amount = Number(pay.amount_cents);
  const gatewayFee = Math.max(0, Math.round(info.gatewayFeeCents ?? Number(pay.gateway_fee_cents ?? 0)));
  await query(db,
    `update public.subscription_payments set status = 'confirmed', paid_at = now(),
       receipt_url = coalesce($2, receipt_url), txid = coalesce($3, txid),
       gateway_fee_cents = $4, net_cents = $5, period_start = $6, period_end = $7,
       failure_reason = null,
       capture_method = coalesce($8, capture_method),
       paid_amount_cents = coalesce($9, paid_amount_cents),
       provider_transaction_nsu = coalesce($10, provider_transaction_nsu),
       provider_invoice_slug = coalesce($11, provider_invoice_slug),
       method = coalesce($12, method), updated_at = now()
     where id = $1`,
    [paymentId, safeReceiptUrl(info.receiptUrl), info.txid ?? null, gatewayFee,
     amount - gatewayFee, periodStart.toISOString(), periodEnd.toISOString(),
     info.captureMethod ?? null, info.paidAmountCents ?? null,
     info.transactionNsu ?? null, info.invoiceSlug ?? null,
     captureMethodToMethod(info.captureMethod)]);
  await query(db,
    `insert into public.courier_subscriptions(courier_id, plan_name, price_cents, status, started_at)
     values ($1, $2, $3, 'active', now())
     on conflict (courier_id) do update set
       status = 'active',
       current_period_start = $4, current_period_end = $5, paid_until = $5,
       next_due_at = $5, last_payment_at = now(),
       auto_renew = case when $6 then true else public.courier_subscriptions.auto_renew end,
       updated_at = now()`,
    [courierId, cfg.plan_name, cfg.subscription_price_cents,
     periodStart.toISOString(), periodEnd.toISOString(), pay.auto_renew === true]);
  if (amount > 0 && pay.method !== 'balance') {
    await query(db,
      `insert into public.financial_transactions(
         courier_id, kind, amount_cents, bucket, available_at, released_at,
         idempotency_key, description, metadata)
       values ($1, 'subscription_charge', $2, 'available', now(), now(), $3, $4, $5::jsonb)
       on conflict (idempotency_key) do nothing`,
      [courierId, amount, `subscription-pay:${paymentId}`,
       `Mensalidade GO Delivery (${(captureMethodToMethod(info.captureMethod) ?? pay.method) === 'pix' ? 'Pix' : 'cartão'})`,
       JSON.stringify({ subscription_payment_id: paymentId, period_end: periodEnd.toISOString() })]);
  }
  const renewed = !!sub && (!!toDate(sub.paid_until) || sub.trial_used === true);
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [courierId, renewed ? 'subscription_renewed' : 'subscription_payment_approved',
     renewed ? 'Assinatura renovada' : 'Pagamento aprovado',
     `Sua mensalidade de ${formatBRL(amount)} foi confirmada. Você pode receber entregas até ${periodEnd.toLocaleDateString('pt-BR', { timeZone: 'America/Cuiaba' })}.`,
     JSON.stringify({ subscription_payment_id: paymentId, period_end: periodEnd.toISOString() }),
     `subscription:payment:${paymentId}`]);
  return { duplicate: false, courier_id: courierId };
}

/** Falha/expiração de cobrança: não estende período; avisa uma vez. */
export async function failSubscriptionPayment(
  db: Db, paymentId: string, status: 'failed' | 'expired', reason: string,
): Promise<void> {
  const pay = await one<Record<string, unknown>>(db,
    'select * from public.subscription_payments where id = $1 for update', [paymentId]);
  if (!pay || pay.status !== 'pending') return;
  await query(db,
    `update public.subscription_payments set status = $2, failure_reason = $3, updated_at = now()
      where id = $1`, [paymentId, status, reason]);
  if (pay.auto_renew === true) {
    await query(db,
      'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
      [pay.courier_id, 'subscription_renewal_failed', 'Falha na renovação da assinatura',
       'Não conseguimos renovar sua mensalidade automaticamente. Regularize para continuar recebendo entregas.',
       JSON.stringify({ subscription_payment_id: paymentId }),
       `subscription:renewal_failed:${paymentId}`]);
  }
}

/**
 * Cancela a cobrança de mensalidade que está aguardando pagamento. Só o
 * motoboy dono, só se ainda pendente — não cancela a assinatura, só esta
 * cobrança. Se o Pix/cartão for pago depois (link ainda válido),
 * confirmSubscriptionPayment ativa normalmente a partir de 'cancelled'.
 * Já paga não cancela aqui — estorno é pelo app InfinitePay.
 */
export async function cancelSubscriptionPayment(
  db: Db, paymentId: string, courierId: string,
): Promise<{ status: string; already_cancelled: boolean }> {
  const pay = await one<Record<string, unknown>>(db,
    `select * from public.subscription_payments
      where id = $1 and courier_id = $2 for update`, [paymentId, courierId]);
  if (!pay) throw new ApiError(404, 'not_found', 'Pagamento não encontrado.');
  const status = String(pay.status);
  if (status === 'cancelled') return { status, already_cancelled: true };
  if (status === 'confirmed') {
    throw new ApiError(409, 'already_paid',
      'Esta mensalidade já foi paga e sua assinatura já está ativa. Para devolver o valor, o estorno é feito pelo app da InfinitePay.');
  }
  if (status !== 'pending') {
    throw new ApiError(409, 'not_pending',
      'Esta cobrança não está mais aguardando pagamento, então não há o que cancelar.');
  }
  await query(db,
    `update public.subscription_payments
        set status = 'cancelled', failure_reason = 'Cancelada pelo entregador', updated_at = now()
      where id = $1`, [paymentId]);
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [courierId, 'subscription_payment.cancelled', 'subscription_payments', paymentId, JSON.stringify({
      previous_status: status, amount_cents: Number(pay.amount_cents),
      provider: pay.provider,
    })]);
  return { status: 'cancelled', already_cancelled: false };
}

/**
 * Estorno/chargeback: reverte a extensão daquele pagamento (se ainda for
 * o período vigente) e registra no ledger.
 */
export async function refundSubscriptionPayment(
  db: Db, paymentId: string, kind: 'refunded' | 'chargeback',
): Promise<void> {
  const pay = await one<Record<string, unknown>>(db,
    'select * from public.subscription_payments where id = $1 for update', [paymentId]);
  if (!pay || pay.status === kind) return;
  const wasConfirmed = pay.status === 'confirmed';
  await query(db,
    `update public.subscription_payments set status = $2, refunded_at = now(), updated_at = now()
      where id = $1`, [paymentId, kind]);
  if (!wasConfirmed) return;
  const courierId = String(pay.courier_id);
  const sub = await one<SubscriptionRow>(db,
    'select * from public.courier_subscriptions where courier_id = $1 for update', [courierId]);
  const periodEnd = toDate(pay.period_end as string | null);
  const periodStart = toDate(pay.period_start as string | null);
  const paidUntil = toDate(sub?.paid_until);
  if (sub && periodEnd && periodStart && paidUntil) {
    // Recomputa a partir do que continua confirmado: âncora = início mais
    // antigo, duração = soma dos períodos confirmados. Estornar meses
    // empilhados em qualquer ordem não mantém mês grátis (subtrair só a
    // duração falhava quando o estorno era fora de ordem).
    const rows = await query<{ status: string; period_start: Date | string | null; period_end: Date | string | null }>(db,
      `select status, period_start, period_end from public.subscription_payments
        where courier_id = $1 and period_start is not null and period_end is not null
          and status in ('confirmed', 'refunded', 'chargeback')`, [courierId]);
    const starts = rows.map((r) => toDate(r.period_start)).filter((x): x is Date => !!x);
    const anchor = starts.length ? Math.min(...starts.map((x) => x.getTime())) : periodStart.getTime();
    const confirmedMs = rows.filter((r) => r.status === 'confirmed').reduce((acc, r) => {
      const a = toDate(r.period_start); const b = toDate(r.period_end);
      return acc + (a && b ? Math.max(0, b.getTime() - a.getTime()) : 0);
    }, 0);
    const recomputed = new Date(anchor + confirmedMs);
    const newPaidUntil = recomputed < paidUntil ? recomputed : paidUntil;
    if (newPaidUntil.getTime() !== paidUntil.getTime()) {
      const cfg = await getMonetizationConfig(db);
      await query(db,
        `update public.courier_subscriptions set paid_until = $2, current_period_end = $2,
           next_due_at = $2, updated_at = now() where courier_id = $1`,
        [courierId, newPaidUntil.toISOString()]);
      const fresh = await loadSubscription(db, courierId);
      const d = deriveSubscription(fresh, cfg, new Date(), await loadAccessLevel(db, courierId));
      if (!d.eligible) {
        await query(db, 'update public.couriers set is_online = false where id = $1', [courierId]);
        await query(db,
          `update public.delivery_offers set status = 'expired', responded_at = now()
            where courier_id = $1 and status = 'pending'`, [courierId]);
      }
    }
  }
  const amount = Number(pay.amount_cents);
  if (amount > 0) {
    await query(db,
      `insert into public.financial_transactions(
         courier_id, kind, amount_cents, idempotency_key, description, metadata)
       values ($1, 'subscription_refund', $2, $3, $4, $5::jsonb)
       on conflict (idempotency_key) do nothing`,
      [courierId, amount, `subscription-refund:${paymentId}`,
       kind === 'chargeback' ? 'Chargeback da mensalidade' : 'Estorno da mensalidade',
       JSON.stringify({ subscription_payment_id: paymentId })]);
  }
}

/** Renovação debitando do saldo da carteira (botão legado). */
export async function renewSubscriptionFromBalance(
  db: Db, courierId: string, opts: { idempotencyKey?: string | null } = {},
) {
  const cfg = await getMonetizationConfig(db);
  const courier = await one<{ approval_status: string; access_level: string | null }>(db,
    'select approval_status, access_level from public.couriers where id = $1', [courierId]);
  if (normalizeAccessLevel(courier?.access_level) === 'free') {
    throw new ApiError(409, 'subscription_not_required',
      'Seu nível de acesso é Grátis; não há mensalidade a pagar.');
  }
  if (!courier || courier.approval_status !== 'approved') {
    throw new ApiError(403, 'forbidden_role', 'A mensalidade vale depois que seu cadastro for aprovado.');
  }
  const sub = await ensureSubscriptionRow(db, courierId);
  const d = deriveSubscription(sub, cfg, new Date(), 'pro');
  if (d.status === 'exempt') {
    throw new ApiError(409, 'subscription_exempt', 'Sua assinatura está isenta; não há mensalidade a pagar.');
  }
  if (d.status === 'suspended') {
    throw new ApiError(403, 'subscription_suspended', 'Sua assinatura está suspensa. Fale com o suporte.');
  }
  if (d.status === 'cancelled') {
    throw new ApiError(403, 'subscription_cancelled', 'Sua assinatura foi cancelada. Fale com o suporte.');
  }
  const amount = d.amount_due_cents;
  // Retry com a mesma chave não debita de novo (a chave é única no banco;
  // sem chave, cada chamada é uma renovação nova).
  if (opts.idempotencyKey) {
    const existing = await one<{ status: string }>(db,
      'select status from public.subscription_payments where idempotency_key = $1',
      [`sub-balance:${courierId}:${opts.idempotencyKey}`]);
    if (existing) {
      const view = await subscriptionView(db, courierId);
      return { ...view, renewed: existing.status === 'confirmed' };
    }
  }
  assertZeroAmountNotStacking(amount, sub);
  await query(db,
    `insert into public.wallets(courier_id, available_cents) values ($1, 0)
     on conflict (courier_id) do nothing`, [courierId]);
  const wallet = await one<{ available_cents: number }>(db,
    'select available_cents from public.wallets where courier_id = $1 for update', [courierId]);
  // Repasse já fechado (congelado p/ Pix manual) não é gastável: gastar
  // dele deixava o repasse impagável depois do Pix externo.
  const frozen = await one<{ total: string | number }>(db,
    `select coalesce(sum(amount_cents), 0) as total from public.payouts
      where courier_id = $1 and status in ('scheduled', 'processing')`, [courierId]);
  const balance = Number(wallet?.available_cents ?? 0) - Number(frozen?.total ?? 0);
  const lockedSub = await one<SubscriptionRow>(db,
    'select * from public.courier_subscriptions where courier_id = $1 for update', [courierId]);
  assertZeroAmountNotStacking(amount, lockedSub);
  if (balance < amount) {
    throw new ApiError(402, 'subscription_expired',
      `Saldo insuficiente para a mensalidade de ${formatBRL(amount)}. ` +
      `Seu saldo é ${formatBRL(balance)}; faltam ${formatBRL(amount - balance)}.`);
  }
  if (amount > 0) {
    await query(db,
      'update public.wallets set available_cents = available_cents - $2, updated_at = now() where courier_id = $1',
      [courierId, amount]);
  }
  const pay = await one<{ id: string }>(db,
    `insert into public.subscription_payments(
       courier_id, amount_cents, discount_cents, method, status, provider, environment,
       net_cents, idempotency_key)
     values ($1, $2, $3, 'balance', 'pending', 'internal', 'internal', $2, $4) returning id`,
    [courierId, amount, d.price_cents - amount,
     opts.idempotencyKey ? `sub-balance:${courierId}:${opts.idempotencyKey}`
       : `sub-balance:${courierId}:${randomSuffix()}`]);
  if (amount > 0) {
    await query(db,
      `insert into public.financial_transactions(
         courier_id, kind, amount_cents, bucket, available_at, released_at,
         idempotency_key, description, metadata)
       values ($1, 'subscription_charge', $2, 'available', now(), now(), $3, $4, $5::jsonb)
       on conflict (idempotency_key) do nothing`,
      [courierId, -amount, `subscription-pay:${pay!.id}`,
       'Mensalidade GO Delivery debitada do saldo — 100% do frete é seu',
       JSON.stringify({ subscription_payment_id: pay!.id })]);
  }
  await confirmSubscriptionPayment(db, pay!.id);
  const view = await subscriptionView(db, courierId);
  return { ...view, renewed: true };
}

/** Cancela a renovação automática (período vigente continua valendo). */
export async function cancelAutoRenew(db: Db, courierId: string): Promise<string | null> {
  const sub = await ensureSubscriptionRow(db, courierId);
  if (!sub) throw new ApiError(404, 'not_found', 'Assinatura não encontrada.');
  await query(db,
    'update public.courier_subscriptions set auto_renew = false, updated_at = now() where courier_id = $1',
    [courierId]);
  const periodKey = (toDate(sub.paid_until) ?? toDate(sub.trial_ends_at))?.toISOString() ?? 'sem-periodo';
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [courierId, 'subscription_cancelled', 'Renovação automática cancelada',
     'Sua assinatura não será renovada automaticamente. O período atual continua valendo até o vencimento.',
     JSON.stringify({}), `subscription:cancel_auto_renew:${courierId}:${periodKey}`]);
  return sub.provider_subscription_id;
}

// ---------------------------------------------------------------------
// Notificações do ciclo, sem duplicar (dedup por período).
// ---------------------------------------------------------------------
export async function sweepSubscriptionNotifications(db: Db, onlyCourierId?: string): Promise<number> {
  const cfg = await getMonetizationConfig(db);
  const subs = await query<SubscriptionRow & { access_level: string | null }>(db,
    `select s.*, c.access_level from public.courier_subscriptions s
       join public.couriers c on c.id = s.courier_id and c.approval_status = 'approved'
      ${onlyCourierId ? 'where s.courier_id = $1' : ''}`,
    onlyCourierId ? [onlyCourierId] : []);
  let sent = 0;
  const now = new Date();
  for (const sub of subs) {
    const d = deriveSubscription(sub, cfg, now, normalizeAccessLevel(sub.access_level));
    const periodKey = (d.valid_until ?? toDate(sub.next_due_at))?.toISOString().slice(0, 10) ?? 'sem-periodo';
    const notify = async (kind: string, title: string, body: string) => {
      const row = await one<{ ok: boolean }>(db,
        'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6) as ok',
        [sub.courier_id, `subscription_${kind}`, title, body,
         JSON.stringify({ status: d.status, next_due_at: d.next_due_at?.toISOString() ?? null }),
         `subscription:${kind}:${sub.courier_id}:${periodKey}`]);
      if (row?.ok) sent++;
    };
    if (d.status === 'trial' || d.status === 'active' || d.status === 'near_due') {
      const days = d.days_remaining ?? 99;
      if (days === 0) {
        await notify('due_today', 'Sua assinatura vence hoje',
          'Hoje é o vencimento da sua mensalidade. Regularize para continuar recebendo entregas.');
      } else if (days <= 1) {
        await notify('due_in_1', 'Sua assinatura vence amanhã',
          `Sua mensalidade de ${formatBRL(d.amount_due_cents)} vence em 1 dia. Regularize para continuar recebendo entregas.`);
      } else if (days <= 3) {
        await notify('due_in_3', 'Sua assinatura vence em 3 dias',
          `Faltam 3 dias para o vencimento da sua mensalidade de ${formatBRL(d.amount_due_cents)}.`);
      } else if (days <= 7) {
        await notify('due_in_7', 'Sua assinatura vence em 7 dias',
          `Faltam 7 dias para o vencimento da sua mensalidade de ${formatBRL(d.amount_due_cents)}.`);
      }
    }
    if (d.status === 'expired' || d.status === 'awaiting_payment') {
      if (d.status === 'expired') {
        await notify('expired', 'Mensalidade vencida', SUBSCRIPTION_BLOCK_MESSAGE);
      }
      if (d.blocked) {
        await query(db, 'update public.couriers set is_online = false where id = $1 and is_online',
          [sub.courier_id]);
        await query(db,
          'update public.courier_sessions set ended_at = now() where courier_id = $1 and ended_at is null',
          [sub.courier_id]);
        await query(db,
          `update public.delivery_offers set status = 'expired', responded_at = now()
            where courier_id = $1 and status = 'pending'`, [sub.courier_id]);
      }
    }
    if (sub.status !== d.status && !['suspended', 'cancelled'].includes(sub.status)) {
      await query(db,
        'update public.courier_subscriptions set status = $2, updated_at = now() where courier_id = $1',
        [sub.courier_id, d.status]);
    }
  }
  return sent;
}

/**
 * Vencimento de quem ligou a renovação automática: a InfinitePay não tem
 * recorrência integrada, então NUNCA cobramos no gateway (nem no Asaas
 * legado) — o entregador paga um link novo no app. Aqui só garantimos o
 * aviso/bloqueio pelo sweep existente (dedup por período).
 */
export async function runAutoRenewals(log: (m: string) => void): Promise<void> {
  void log;
  const due = await tx(null, async (db) => {
    const cfg = await getMonetizationConfig(db);
    if (!cfg.subscriptions_enabled || !cfg.auto_renew_enabled) return [];
    return query<{ courier_id: string }>(db,
      `select courier_id from public.courier_subscriptions
        where auto_renew and status not in ('suspended', 'cancelled', 'exempt')
          and not exempt_permanent
          and coalesce(paid_until, trial_ends_at) is not null
          and coalesce(paid_until, trial_ends_at) <= now() + interval '1 day'`);
  });
  for (const row of due) {
    await tx(null, (db) => sweepSubscriptionNotifications(db, row.courier_id))
      .catch(() => undefined);
  }
}

export interface SubscriptionCharge {
  provider: string;
  checkout_url?: string;
  invoice_url?: string;
  expires_at?: string | null;
  pix_qr_code?: string;
  pix_copy_paste?: string;
  provider_payment_id: string;
}

/** Comprador da mensalidade = o próprio motoboy (código vai para ele). */
export function subscriptionCheckoutCustomer(prepared: PreparedSubscriptionPayment) {
  return {
    name: prepared.courier.full_name,
    email: prepared.courier.email,
    phone: prepared.courier.phone,
    tax_id: prepared.courier.cpf,
  };
}

/**
 * Cria a cobrança da mensalidade: link InfinitePay (Pix e cartão no
 * checkout dela; method do body é compatibilidade — o método real é
 * gravado na confirmação), pendência do modo de teste, ou confirmação
 * interna quando o valor é R$ 0. checkout_url salvo antes de responder;
 * order_nsu = id da cobrança. Sem recorrência: cada ciclo é um link novo.
 */
export async function createGatewayCharge(
  courierId: string, prepared: PreparedSubscriptionPayment,
  opts: { publicBaseUrl?: string } = {},
): Promise<SubscriptionCharge> {
  void courierId;
  if (prepared.amount_cents === 0) {
    await tx(null, (db) => confirmSubscriptionPayment(db, prepared.payment_id));
    return { provider: 'internal', checkout_url: undefined, expires_at: null, provider_payment_id: 'internal-zero' };
  }
  if (prepared.provider === 'test') {
    const providerId = `test_sub_${prepared.payment_id}`;
    const copyPaste = `TESTE-GO-ASSINATURA-${prepared.payment_id}`;
    const invoiceUrl = `https://teste.local/assinatura/${prepared.payment_id}`;
    await tx(null, (db) => query(db,
      `update public.subscription_payments set provider_payment_id = $2, pix_copy_paste = $3,
         invoice_url = $4, checkout_url = $4, updated_at = now() where id = $1`,
      [prepared.payment_id, providerId, copyPaste, invoiceUrl]));
    return {
      provider: 'test', checkout_url: invoiceUrl, invoice_url: invoiceUrl,
      expires_at: null, pix_copy_paste: copyPaste, provider_payment_id: providerId,
    };
  }
  if (prepared.provider !== 'infinitepay') throw gatewayNotConfiguredError();
  const link = await createInfinitePayLink({
    orderNsu: prepared.payment_id,
    amountCents: prepared.amount_cents,
    description: 'GO Delivery - assinatura',
    redirectUrl: `${config.publicAppUrl}/entregador/assinatura`,
    webhookUrl: infinitepayWebhookUrl(opts.publicBaseUrl),
    customer: subscriptionCheckoutCustomer(prepared),
  });
  await tx(null, (db) => query(db,
    `update public.subscription_payments set checkout_url = $2, invoice_url = $2,
       expires_at = $3, updated_at = now() where id = $1`,
    [prepared.payment_id, link.checkout_url, link.expires_at]));
  return {
    provider: 'infinitepay', checkout_url: link.checkout_url,
    invoice_url: link.checkout_url, expires_at: link.expires_at,
    provider_payment_id: prepared.payment_id,
  };
}
