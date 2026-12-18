import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { asaas } from '../asaas';
import { requireAuth } from '../auth';
import { asaasConfigured, config, infinitepayConfigured, infinitepayHandle } from '../config';
import { derivePublicBaseUrl, maskHandle, paymentCheckRaw } from '../infinitepay';
import { confirmInfinitePayPayment } from '../infinitepay-payments';
import { escapeCsvCell } from '../csv';
import { hitRateLimit, one, pool, query, tx, type Db } from '../db';
import { ApiError } from '../errors';
import {
  getMonetizationConfig, modelName, parseModel, previousMonetizationConfig,
  publicConfigView, restorePreviousMonetizationConfig, saveMonetizationConfig,
  type MonetizationConfig,
} from '../monetization';
import {
  ACCESS_LEVEL_LABELS, cancelAutoRenew, cancelSubscriptionPayment, createGatewayCharge, deriveSubscription,
  failSubscriptionPayment, formatBRL, normalizeAccessLevel, prepareSubscriptionPayment,
  refundSubscriptionPayment,
  STATUS_LABELS, SUBSCRIPTION_BLOCK_MESSAGE, subscriptionView, toDate,
  type SubscriptionRow,
} from '../subscription';
import {
  cancelRecharge, createRechargeCharge, failRecharge, listPackages, listTiers,
  prepareRecharge, rechargeOptionsView, refundRecharge,
} from '../recharge';
import { pagination, parseBody, uuidParam } from './helpers';
import { adminPayoutsView, confirmManualPayout } from '../payouts';
import {
  adminManualWithdrawView, approveManualWithdraw, rejectManualWithdraw,
} from '../manual-withdraw';
import {
  deleteWooviCharge, fallbackWooviPayoutToManual, handleWooviRechargeRefund,
  processWooviAll, processWooviDebits, wooviAdminView,
} from '../woovi';

/**
 * API de monetização (contrato com o frontend):
 *  - público: modelo vigente, mensalidade e recarga;
 *  - entregador: assinatura, pagamento e cancelar renovação;
 *  - lojista: opções/recarga/histórico (etapa pacotes/recarga);
 *  - Super Admin: configuração, pacotes, painel e auditoria.
 */

export async function requireSuperadmin(req: FastifyRequest): Promise<void> {
  const ok = await tx(req.user!.id, (db) => one(db, 'select 1 where public.is_superadmin()'));
  if (!ok) throw new ApiError(403, 'forbidden', 'Somente Super Admin.');
}

/** Base pública p/ webhook_url: PUBLIC_BASE_URL, ou derivada da requisição. */
function publicBaseUrl(req: FastifyRequest): string | undefined {
  return config.publicBaseUrl ?? derivePublicBaseUrl(req.hostname, req.protocol);
}

const isoValue = (v: unknown): string | null =>
  (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);

async function rateLimit(db: Parameters<Parameters<typeof tx>[1]>[0], key: string, max: number) {
  if (!(await hitRateLimit(db, key, max))) {
    throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
  }
}

/** Recarga pública: pacotes dinâmicos + faixas da personalizada. */
export async function rechargePublicView(cfg: MonetizationConfig, db: Db = pool) {
  return rechargeOptionsView(db);
}

async function auditMonetization(
  db: Db, actorId: string, action: string, entity: string, entityId: string,
  data: Record<string, unknown>,
) {
  const sanitize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sanitize);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, val]) => [
        k,
        k === 'coupon_code' || (k === 'code' && action.includes('coupon'))
          ? '[mascarado]'
          : k === 'email' && typeof val === 'string' ? val.replace(/^[^@]+/, '***') : sanitize(val),
      ]));
    }
    return v;
  };
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [actorId, action, entity, entityId, JSON.stringify(sanitize(data))]);
}


// ------------------------------------------------------- painel (etapa 3)
// Filtros do painel: período (dias em America/Cuiaba), cidade, lojista e
// entregador. Cidade vale onde há cidade registrada (endereço do lojista /
// destino da entrega); assinatura e repasse não têm cidade no cadastro,
// então com filtro de cidade eles saem da conta (sem inventar dado).
interface PanelFilters {
  from: Date; to: Date; city: string | null;
  merchantId: string | null; courierId: string | null;
}
const CUIABA_OFFSET_MS = 4 * 3600_000; // UTC-4, sem horário de verão
function cuiabaDayStart(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m - 1, d) + CUIABA_OFFSET_MS);
}
function parsePanelFilters(req: FastifyRequest): PanelFilters {
  const q = (req.query ?? {}) as Record<string, string | undefined>;
  const parseDay = (v?: string): Date | null => {
    if (!v) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
    if (m) return cuiabaDayStart(Number(m[1]), Number(m[2]), Number(m[3]));
    const d = new Date(v);
    return Number.isFinite(d.getTime()) ? d : null;
  };
  const nowCuiaba = new Date(Date.now() - CUIABA_OFFSET_MS);
  const todayStart = cuiabaDayStart(nowCuiaba.getUTCFullYear(), nowCuiaba.getUTCMonth() + 1, nowCuiaba.getUTCDate());
  let to = parseDay(q.to);
  to = to ? new Date(to.getTime() + 86400_000) : new Date(todayStart.getTime() + 86400_000);
  let from = parseDay(q.from) ?? new Date(to.getTime() - 30 * 86400_000);
  if (from >= to) from = new Date(to.getTime() - 86400_000);
  if (to.getTime() - from.getTime() > 366 * 86400_000) {
    from = new Date(to.getTime() - 366 * 86400_000);
  }
  const clean = (v?: string) => (v && v.trim() ? v.trim().slice(0, 120) : null);
  return { from, to, city: clean(q.city), merchantId: clean(q.merchant_id), courierId: clean(q.courier_id) };
}
function dayLabel(d: Date): string {
  return new Date(d.getTime() - CUIABA_OFFSET_MS).toISOString().slice(0, 10);
}
const num = (v: unknown): number => Number(v ?? 0);

interface RevenueDay {
  day: string; kind: string; revenue_cents: number; credits_cents: number;
  inflow_cents: number; cnt: number; gateway_cents: number;
}
/** Receita por dia/fonte: mensalidade + taxa de recarga + comissão,
 *  líquida de estornos/chargebacks no dia em que eles acontecem. */
async function revenueByDay(db: Db, f: PanelFilters, from: Date, to: Date): Promise<RevenueDay[]> {
  return query<RevenueDay>(db, `
    with ev as (
      select (sp.paid_at at time zone 'America/Cuiaba')::date as day, 'subscription' as kind,
             sp.amount_cents as revenue, 0::bigint as credits, sp.amount_cents as inflow,
             1 as cnt, sp.gateway_fee_cents as gateway
        from public.subscription_payments sp
       where sp.status in ('confirmed','refunded','chargeback')
         and sp.paid_at >= $1 and sp.paid_at < $2
         and $3::text is null and $4::text is null
         and ($5::text is null or sp.courier_id::text = $5)
      union all
      select (sp.refunded_at at time zone 'America/Cuiaba')::date, 'subscription',
             -sp.amount_cents, 0, -sp.amount_cents, 0, 0
        from public.subscription_payments sp
       where sp.status in ('refunded','chargeback')
         and sp.refunded_at >= $1 and sp.refunded_at < $2
         and $3::text is null and $4::text is null
         and ($5::text is null or sp.courier_id::text = $5)
      union all
      select (mr.credited_at at time zone 'America/Cuiaba')::date, 'recharge_fee',
             mr.fee_cents, mr.credits_cents, mr.total_cents, 1, mr.gateway_fee_cents
        from public.merchant_recharges mr
       where mr.status in ('confirmed','refunded','chargeback')
         and mr.credited_at >= $1 and mr.credited_at < $2
         and $5::text is null
         and ($4::text is null or mr.merchant_id::text = $4)
         and ($3::text is null or exists (select 1 from public.merchant_addresses ma
               where ma.merchant_id = mr.merchant_id and lower(ma.city) = lower($3)))
      union all
      select (mr.refunded_at at time zone 'America/Cuiaba')::date, 'recharge_fee',
             -mr.fee_cents, -mr.credits_cents, -mr.total_cents, 0, 0
        from public.merchant_recharges mr
       where mr.status in ('refunded','chargeback')
         and mr.refunded_at >= $1 and mr.refunded_at < $2
         and $5::text is null
         and ($4::text is null or mr.merchant_id::text = $4)
         and ($3::text is null or exists (select 1 from public.merchant_addresses ma
               where ma.merchant_id = mr.merchant_id and lower(ma.city) = lower($3)))
      union all
      select (pc.created_at at time zone 'America/Cuiaba')::date, 'commission',
             pc.amount_cents, 0, 0, 1, 0
        from public.platform_commissions pc
        join public.deliveries d on d.id = pc.delivery_id
       where pc.created_at >= $1 and pc.created_at < $2 and pc.amount_cents > 0
         and ($4::text is null or d.merchant_id::text = $4)
         and ($5::text is null or d.courier_id::text = $5)
         and ($3::text is null or lower(coalesce(d.dropoff_city, '')) = lower($3)
              or exists (select 1 from public.merchant_addresses ma
                   where ma.merchant_id = d.merchant_id and lower(ma.city) = lower($3)))
    )
    select day::text as day, kind, sum(revenue)::bigint as revenue_cents,
           sum(credits)::bigint as credits_cents, sum(inflow)::bigint as inflow_cents,
           sum(cnt)::int as cnt, sum(gateway)::bigint as gateway_cents
      from ev group by day, kind order by day`,
    [from.toISOString(), to.toISOString(), f.city, f.merchantId, f.courierId]);
}

interface AdminSubRow extends SubscriptionRow {
  courier_name: string; email: string | null; approval_status: string;
  is_online: boolean; balance_cents: number; access_level: string | null;
}
async function loadAdminSubscriptions(db: Db): Promise<AdminSubRow[]> {
  return query<AdminSubRow>(db, `
    select c.id as courier_id, p.full_name as courier_name, p.email,
           c.approval_status, c.is_online, c.access_level,
           coalesce(w.available_cents, 0) + coalesce(w.pending_cents, 0) as balance_cents,
           s.*
      from public.couriers c
      join public.profiles p on p.id = c.id
      left join public.courier_subscriptions s on s.courier_id = c.id
      left join public.wallets w on w.courier_id = c.id
     where c.approval_status = 'approved' and p.deleted_at is null
     order by p.full_name`);
}
function adminSubView(row: AdminSubRow, cfg: MonetizationConfig) {
  const hasSub = row.plan_name != null;
  const accessLevel = normalizeAccessLevel(row.access_level);
  const d = deriveSubscription(hasSub ? row : null, cfg, new Date(), accessLevel);
  const iso = (v: unknown) => toDate(v as Date | string | null)?.toISOString() ?? null;
  return {
    id: row.courier_id, courier_id: row.courier_id,
    courier_name: row.courier_name, name: row.courier_name, email: row.email, city: null,
    is_online: row.is_online, balance_cents: num(row.balance_cents),
    plan_name: hasSub ? row.plan_name : cfg.plan_name,
    access_level: accessLevel, access_level_label: ACCESS_LEVEL_LABELS[accessLevel],
    price_cents: d.price_cents, amount_due_cents: d.amount_due_cents,
    discount_bps: hasSub ? num(row.discount_bps) : 0,
    status: d.status, status_label: STATUS_LABELS[d.status],
    blocked: d.blocked, block_message: d.block_message, trial: d.trial,
    eligible: d.eligible,
    started_at: hasSub ? iso(row.started_at) : null,
    current_period_start: hasSub ? iso(row.current_period_start) : null,
    current_period_end: d.valid_until?.toISOString() ?? null,
    trial_ends_at: hasSub ? iso(row.trial_ends_at) : null,
    paid_until: hasSub ? iso(row.paid_until) : null,
    exempt_until: hasSub ? iso(row.exempt_until) : null,
    exempt_permanent: hasSub ? !!row.exempt_permanent : false,
    next_due_at: d.next_due_at?.toISOString() ?? null,
    days_remaining: d.days_remaining,
    auto_renew: hasSub ? !!row.auto_renew : false,
    cancelled_at: hasSub ? iso(row.cancelled_at) : null,
    suspended_at: hasSub ? iso(row.suspended_at) : null,
    last_payment_at: hasSub ? iso(row.last_payment_at) : null,
  };
}
async function forceCourierOffline(db: Db, courierId: string): Promise<void> {
  await query(db, 'update public.couriers set is_online = false where id = $1', [courierId]);
  await query(db,
    'update public.courier_sessions set ended_at = now() where courier_id = $1 and ended_at is null',
    [courierId]);
  await query(db,
    `update public.delivery_offers set status = 'expired', responded_at = now()
      where courier_id = $1 and status = 'pending'`, [courierId]);
}

export function monetizationRoutes(app: FastifyInstance): void {
  const admin = { preHandler: requireAuth('admin') };

  app.get('/monetization/public', async () => {
    const cfg = await getMonetizationConfig(pool);
    return {
      model: modelName(cfg.model),
      model_id: cfg.model,
      subscription: {
        enabled: cfg.subscriptions_enabled,
        price_cents: cfg.subscription_price_cents,
        plan_name: cfg.plan_name,
        trial_enabled: cfg.trial_enabled,
        trial_days: cfg.trial_days,
      },
      recharge: await rechargePublicView(cfg, pool),
      commission_bps: cfg.commission_enabled ? cfg.commission_bps : 0,
    };
  });

  // ---------------------------------------------------------- entregador
  app.get('/courier/me/subscription', { preHandler: requireAuth('courier') }, async (req) => {
    const subscription = await tx(req.user!.id, (db) => subscriptionView(db, req.user!.id));
    return { ...subscription, subscription };
  });

  app.post('/courier/me/subscription/pay', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({
      // Opcional: no checkout InfinitePay o pagador escolhe Pix/cartão lá.
      method: z.enum(['pix', 'credit_card']).optional(),
      auto_renew: z.boolean().optional(),
    }), req);
    const uid = req.user!.id;
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.slice(0, 120) ?? null;
    // prepareSubscriptionPayment decide o provedor: InfinitePay ligada,
    // teste local, ou 503/409 honesto (link já gerado volta como está).
    const prepared = await tx(uid, async (db) => {
      await rateLimit(db, `subscription-pay:${uid}`, 5);
      return prepareSubscriptionPayment(db, uid, b.method ?? 'pix', {
        idempotencyKey, autoRenew: b.auto_renew,
      });
    });
    if (prepared.existing) {
      const e = prepared.existing;
      const checkoutUrl = (e.checkout_url as string | null) ?? (e.invoice_url as string | null) ?? undefined;
      return {
        payment_id: prepared.payment_id, status: e.status, amount_cents: prepared.amount_cents,
        provider: prepared.provider, checkout_url: checkoutUrl,
        expires_at: isoValue(e.expires_at),
        capture_method: (e.capture_method as string | null) ?? null,
        paid_amount_cents: e.paid_amount_cents == null ? null : Number(e.paid_amount_cents),
        pix_qr_code: e.pix_qr_code ?? undefined, pix_copy_paste: e.pix_copy_paste ?? undefined,
        invoice_url: checkoutUrl, provider_payment_id: e.provider_payment_id ?? undefined,
      };
    }
    try {
      const charge = await createGatewayCharge(uid, prepared, { publicBaseUrl: publicBaseUrl(req) });
      const status = prepared.amount_cents === 0 ? 'confirmed' : 'pending';
      return {
        payment_id: prepared.payment_id, status, amount_cents: prepared.amount_cents,
        provider: charge.provider, checkout_url: charge.checkout_url,
        expires_at: charge.expires_at ?? null,
        pix_qr_code: charge.pix_qr_code, pix_copy_paste: charge.pix_copy_paste,
        invoice_url: charge.invoice_url, provider_payment_id: charge.provider_payment_id,
      };
    } catch (e) {
      await tx(null, (db) => failSubscriptionPayment(db, prepared.payment_id, 'failed', (e as Error).message))
        .catch(() => undefined);
      throw e;
    }
  });

  app.get('/courier/me/subscription/payments/:id',
    { preHandler: requireAuth('courier') }, async (req) => {
      const id = uuidParam(req);
      const uid = req.user!.id;
      return tx(uid, async (db) => {
        const pay = await one<Record<string, unknown>>(db,
          `select id, status, amount_cents, checkout_url, invoice_url, expires_at,
                  capture_method, paid_amount_cents
             from public.subscription_payments where id = $1 and courier_id = $2`,
          [id, uid]);
        if (!pay) throw new ApiError(404, 'not_found', 'Pagamento não encontrado.');
        return {
          payment_id: String(pay.id), status: pay.status,
          amount_cents: Number(pay.amount_cents),
          checkout_url: (pay.checkout_url as string | null) ?? (pay.invoice_url as string | null),
          expires_at: isoValue(pay.expires_at),
          capture_method: (pay.capture_method as string | null) ?? null,
          paid_amount_cents: pay.paid_amount_cents == null ? null : Number(pay.paid_amount_cents),
          subscription: await subscriptionView(db, uid),
        };
      });
    });

  // Cancela a cobrança de mensalidade aguardando pagamento (só a cobrança,
  // não a assinatura). Se pagar depois pelo link, ativa normalmente.
  app.post('/courier/me/subscription/payments/:id/cancel',
    { preHandler: requireAuth('courier') }, async (req) => {
      const id = uuidParam(req);
      const uid = req.user!.id;
      const out = await tx(uid, (db) => cancelSubscriptionPayment(db, id, uid));
      const subscription = await tx(uid, (db) => subscriptionView(db, uid));
      return { payment_id: id, ...out, subscription };
    });

  // Retorno do checkout InfinitePay: só gatilho — o servidor confirma via
  // payment_check e só credita/ativa se paid=true e a cobrança for do usuário.
  app.post('/payments/infinitepay/confirm-return', { preHandler: requireAuth() }, async (req) => {
    if (req.user!.role !== 'merchant' && req.user!.role !== 'courier') {
      throw new ApiError(403, 'forbidden_role', 'Seu perfil não tem acesso a esta área.');
    }
    const b = parseBody(z.object({
      order_nsu: z.string().trim().min(1).max(200),
      transaction_nsu: z.string().trim().min(1).max(200),
      slug: z.string().trim().min(1).max(200),
      capture_method: z.string().trim().max(60).optional(),
      receipt_url: z.string().trim().max(500).optional(),
    }), req);
    const uid = req.user!.id;
    await tx(uid, (db) => rateLimit(db, `infinitepay-return:${uid}`, 30));
    const result = await confirmInfinitePayPayment({
      order_nsu: b.order_nsu, transaction_nsu: b.transaction_nsu, slug: b.slug,
      capture_method: b.capture_method ?? null,
      receipt_url: b.receipt_url && /^https:\/\//i.test(b.receipt_url) ? b.receipt_url : null,
      source: 'return', ownerId: uid,
    });
    if (result.status === 'unknown') {
      throw new ApiError(404, 'not_found', 'Cobrança não encontrada.');
    }
    return { status: result.status, kind: result.kind };
  });

  app.post('/courier/me/subscription/cancel-auto-renew',
    { preHandler: requireAuth('courier') }, async (req) => {
      const uid = req.user!.id;
      const providerSubId = await tx(uid, (db) => cancelAutoRenew(db, uid));
      if (providerSubId && asaasConfigured()) {
        await asaas(`/subscriptions/${providerSubId}`, { method: 'DELETE' }).catch(() => undefined);
        await tx(null, (db) => query(db,
          'update public.courier_subscriptions set provider_subscription_id = null where courier_id = $1',
          [uid])).catch(() => undefined);
      }
      const subscription = await tx(uid, (db) => subscriptionView(db, uid));
      return { ...subscription, subscription };
    });

  // ---------------------------------------------------------- Super Admin
  app.get('/admin/monetization/config', admin, async (req) => {
    await requireSuperadmin(req);
    const out = await tx(req.user!.id, async (db) => {
      const cfg = await getMonetizationConfig(db);
      const prev = await previousMonetizationConfig(db);
      return {
        ...publicConfigView(cfg), has_previous: !!prev,
        previous: prev ? publicConfigView(prev) : null,
      };
    });
    return { config: out, ...out };
  });

  const ConfigBody = z.object({
    model: z.union([z.number().int().min(1).max(4), z.enum(['commission', 'subscription', 'hybrid', 'go'])]).optional(),
    toggles: z.object({
      subscriptions: z.boolean().optional(), commission: z.boolean().optional(),
      recharge_fee: z.boolean().optional(), trial: z.boolean().optional(),
      coupons: z.boolean().optional(), bonuses: z.boolean().optional(),
      auto_renew: z.boolean().optional(), delinquency_block: z.boolean().optional(),
      infinitepay: z.boolean().optional(), infinitepay_recharges: z.boolean().optional(),
      infinitepay_subscription: z.boolean().optional(),
    }).optional(),
    plan_name: z.string().trim().min(2).max(80).optional(),
    subscriptions_enabled: z.boolean().optional(),
    commission_enabled: z.boolean().optional(),
    recharge_fee_enabled: z.boolean().optional(),
    trial_enabled: z.boolean().optional(),
    trial_days: z.number().int().min(1).max(3650).optional(),
    coupons_enabled: z.boolean().optional(),
    bonuses_enabled: z.boolean().optional(),
    auto_renew_enabled: z.boolean().optional(),
    delinquency_block_enabled: z.boolean().optional(),
    subscription_price_cents: z.number().int().min(0).max(10_000_000).optional(),
    grace_days: z.number().int().min(0).max(365).optional(),
    commission_bps: z.number().int().min(0).max(10000).optional(),
    custom_min_cents: z.number().int().min(0).max(100_000_000).optional(),
    custom_max_cents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    infinitepay_enabled: z.boolean().optional(),
    infinitepay_recharges_enabled: z.boolean().optional(),
    infinitepay_subscription_enabled: z.boolean().optional(),
    payout_close_weekday: z.number().int().min(0).max(6).optional(),
    reason: z.string().trim().max(300).optional(),
  });

  app.put('/admin/monetization/config', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(ConfigBody, req);
    const { reason, toggles, model, ...rest } = b;
    const patch: Partial<MonetizationConfig> = { ...rest };
    const parsedModel = parseModel(model);
    if (model !== undefined && !parsedModel) {
      throw new ApiError(400, 'invalid_model', 'Modelo inválido.');
    }
    if (parsedModel) patch.model = parsedModel;
    if (toggles) {
      if (toggles.subscriptions !== undefined) patch.subscriptions_enabled = toggles.subscriptions;
      if (toggles.commission !== undefined) patch.commission_enabled = toggles.commission;
      if (toggles.recharge_fee !== undefined) patch.recharge_fee_enabled = toggles.recharge_fee;
      if (toggles.trial !== undefined) patch.trial_enabled = toggles.trial;
      if (toggles.coupons !== undefined) patch.coupons_enabled = toggles.coupons;
      if (toggles.bonuses !== undefined) patch.bonuses_enabled = toggles.bonuses;
      if (toggles.auto_renew !== undefined) patch.auto_renew_enabled = toggles.auto_renew;
      if (toggles.delinquency_block !== undefined) patch.delinquency_block_enabled = toggles.delinquency_block;
      if (toggles.infinitepay !== undefined) patch.infinitepay_enabled = toggles.infinitepay;
      if (toggles.infinitepay_recharges !== undefined) patch.infinitepay_recharges_enabled = toggles.infinitepay_recharges;
      if (toggles.infinitepay_subscription !== undefined) patch.infinitepay_subscription_enabled = toggles.infinitepay_subscription;
    }
    const result = await tx(req.user!.id, async (db) => {
      await rateLimit(db, `monetization-config:${req.user!.id}`, 30);
      return saveMonetizationConfig(db, patch, {
        actorId: req.user!.id, reason: reason ?? null,
      });
    });
    const view = { ...publicConfigView(result.config), has_previous: true };
    return {
      ...view,
      config: view,
      previous: publicConfigView(result.before),
      activated_couriers: result.activated_couriers,
    };
  });


  app.post('/admin/monetization/restore-previous', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(z.object({
      reason: z.string().trim().min(3).max(300),
    }), req);
    const result = await tx(req.user!.id, async (db) => {
      await rateLimit(db, `monetization-config:${req.user!.id}`, 30);
      return restorePreviousMonetizationConfig(db, {
        actorId: req.user!.id, reason: b.reason,
      });
    });
    const view = { ...publicConfigView(result.config), has_previous: true };
    return {
      ok: true, restored: true,
      restored_from_version: result.restored_from_version,
      ...view,
      config: view,
      previous: publicConfigView(result.before),
      activated_couriers: result.activated_couriers,
    };
  });

  // ---------------------------------------------------------- lojista
  app.get('/merchant/recharge/options', { preHandler: requireAuth('merchant') }, async (req) => {
    return tx(req.user!.id, async (db) => {
      const options = await rechargeOptionsView(db, req.user!.id);
      const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
        'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1',
        [req.user!.id]);
      const last = await one(db,
        `select id, package_name, credits_cents, fee_cents, fee_bps, total_cents, method,
                case when status = 'pending' and expires_at is not null and expires_at <= now()
                     then 'expired' else status end as status,
                checkout_url, expires_at, created_at, credited_at as paid_at
           from public.merchant_recharges where merchant_id = $1
          order by created_at desc, id desc limit 1`, [req.user!.id]);
      const balance = Number(wallet?.balance_cents ?? 0);
      const reserved = Number(wallet?.reserved_cents ?? 0);
      const available = balance - reserved;
      const baseFare = options.base_fare_cents > 0 ? options.base_fare_cents : 800;
      const estimatedRidesLeft = Math.floor(Math.max(available, 0) / baseFare);
      return {
        ...options,
        balance_cents: balance,
        reserved_cents: reserved,
        available_cents: available,
        estimated_rides_left: estimatedRidesLeft,
        low_balance_warning: estimatedRidesLeft <= 10,
        can_call_couriers: available >= baseFare,
        last_recharge: last,
      };
    });
  });

  app.post('/merchant/recharge', { preHandler: requireAuth('merchant') }, async (req) => {
    const b = parseBody(z.object({
      package_id: z.string().uuid().optional(),
      // Valor pago pelo lojista, taxa embutida (credits_cents = alias legado).
      amount_cents: z.number().int().positive().max(100_000_000).optional(),
      credits_cents: z.number().int().positive().max(100_000_000).optional(),
      coupon_code: z.string().trim().max(40).optional(),
      method: z.enum(['pix', 'credit_card']).optional(),
    }), req);
    const uid = req.user!.id;
    // prepareRecharge decide o provedor (InfinitePay/teste/503/409);
    // method é compatibilidade: o checkout oferece Pix e cartão.
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.slice(0, 120) ?? null;
    const prepared = await tx(uid, async (db) => {
      await rateLimit(db, `recharge:${uid}`, 30);
      return prepareRecharge(db, uid, b.method ?? 'pix', b, { idempotencyKey });
    });
    if (prepared.existing) {
      const e = prepared.existing;
      const checkoutUrl = (e.checkout_url as string | null) ?? (e.invoice_url as string | null) ?? undefined;
      return {
        recharge_id: prepared.recharge_id, amount_cents: prepared.quote.amount_cents, credits_cents: prepared.quote.credits_cents,
        fee_cents: prepared.quote.fee_cents, fee_bps: prepared.quote.fee_bps,
        total_cents: prepared.quote.total_cents, status: e.status,
        provider: prepared.provider, checkout_url: checkoutUrl,
        expires_at: isoValue(e.expires_at),
        pix_qr_code: e.pix_qr_code ?? undefined, pix_copy_paste: e.pix_copy_paste ?? undefined,
        invoice_url: checkoutUrl, provider_payment_id: e.provider_payment_id ?? undefined,
      };
    }
    try {
      const charge = await createRechargeCharge(uid, prepared, { publicBaseUrl: publicBaseUrl(req) });
      return {
        recharge_id: prepared.recharge_id, amount_cents: prepared.quote.amount_cents, credits_cents: prepared.quote.credits_cents,
        fee_cents: prepared.quote.fee_cents, fee_bps: prepared.quote.fee_bps,
        discount_cents: prepared.quote.discount_cents,
        total_cents: prepared.quote.total_cents, status: 'pending',
        provider: charge.provider, checkout_url: charge.checkout_url,
        expires_at: charge.expires_at ?? null,
        pix_qr_code: charge.pix_qr_code, pix_copy_paste: charge.pix_copy_paste,
        invoice_url: charge.invoice_url, provider_payment_id: charge.provider_payment_id,
      };
    } catch (e) {
      await tx(null, (db) => failRecharge(db, prepared.recharge_id, 'failed', (e as Error).message))
        .catch(() => undefined);
      throw e;
    }
  });

  app.get('/merchant/recharge/:id', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      const rec = await one<Record<string, unknown>>(db,
        `select id, status, credits_cents, total_cents, checkout_url, invoice_url,
                expires_at, capture_method, paid_amount_cents
           from public.merchant_recharges where id = $1 and merchant_id = $2`,
        [id, uid]);
      if (!rec) throw new ApiError(404, 'not_found', 'Recarga não encontrada.');
      const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
        'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1',
        [uid]);
      const balance = Number(wallet?.balance_cents ?? 0);
      const reserved = Number(wallet?.reserved_cents ?? 0);
      return {
        recharge_id: String(rec.id), status: rec.status,
        credits_cents: Number(rec.credits_cents), total_cents: Number(rec.total_cents),
        balance_cents: balance, available_cents: balance - reserved,
        checkout_url: (rec.checkout_url as string | null) ?? (rec.invoice_url as string | null),
        expires_at: isoValue(rec.expires_at),
        capture_method: (rec.capture_method as string | null) ?? null,
        paid_amount_cents: rec.paid_amount_cents == null ? null : Number(rec.paid_amount_cents),
      };
    });
  });

  // Cancela a recarga aguardando pagamento (sem esperar o link expirar).
  // Se pagar depois pelo link, o saldo credita normalmente.
  app.post('/merchant/recharge/:id/cancel', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    // Cobrança Woovi: cancela lá também (best-effort; o cancelamento
    // local não fica refém da rede). Pagamento depois ainda credita.
    const provider = await tx(uid, (db) => one<{ provider: string; status: string }>(db,
      'select provider, status from public.merchant_recharges where id = $1 and merchant_id = $2',
      [id, uid]));
    if (provider?.provider === 'woovi' && provider.status === 'pending') {
      await deleteWooviCharge(id).catch(() => false);
    }
    const out = await tx(uid, (db) => cancelRecharge(db, id, uid));
    return { recharge_id: id, ...out };
  });

  app.get('/merchant/recharge/history', { preHandler: requireAuth('merchant') }, async (req) => {
    const { limit, offset } = pagination(req, 50);
    const items = await tx(req.user!.id, (db) => query(db,
      // Histórico completo, sem filtro de status: aguardando, paga,
      // cancelada e expirada aparecem. Pendente com link vencido vira
      // 'expired' na leitura (não some, não fica aguardando p/ sempre).
      `select id, package_id, package_name, credits_cents, fee_cents, fee_bps, discount_cents,
              coupon_code, total_cents, gateway_fee_cents, net_revenue_cents, method,
              case when status = 'pending' and expires_at is not null and expires_at <= now()
                   then 'expired' else status end as status,
              txid, receipt_url, invoice_url, checkout_url, expires_at,
              created_at, credited_at as paid_at, refunded_at
         from public.merchant_recharges where merchant_id = $1
        order by created_at desc, id desc limit $2 offset $3`, [req.user!.id, limit, offset]));
    return { items };
  });


  // ------------------------------------------- InfinitePay (Super Admin)
  // Status/toggles/teste da conexão. Handle mascarado, chave NUNCA sai do
  // servidor. Toggles persistem na config versionada (auditoria inclusa)
  // e valem na hora para links novos; links gerados pagam/creditam normal.
  async function infinitepayAdminView(db: Db) {
    const cfg = await getMonetizationConfig(db);
    const recent = await query<Record<string, unknown>>(db, `
      select * from (
        select 'recharge' as kind, mr.id,
               coalesce(m.trade_name, p.full_name) as payer_name,
               mr.total_cents as amount_cents, mr.credits_cents, mr.status,
               mr.capture_method, mr.paid_amount_cents, mr.created_at,
               mr.credited_at as paid_at
          from public.merchant_recharges mr
          join public.merchants m on m.id = mr.merchant_id
          join public.profiles p on p.id = mr.merchant_id
         where mr.provider = 'infinitepay'
        union all
        select 'subscription', sp.id, p2.full_name, sp.amount_cents, null,
               sp.status, sp.capture_method, sp.paid_amount_cents, sp.created_at,
               sp.paid_at
          from public.subscription_payments sp
          join public.profiles p2 on p2.id = sp.courier_id
         where sp.provider = 'infinitepay'
      ) t order by created_at desc limit 20`);
    const last = await one<{ last_confirmed_at: Date | null }>(db, `
      select max(paid_at) as last_confirmed_at from (
        select credited_at as paid_at from public.merchant_recharges
         where provider = 'infinitepay' and status = 'confirmed'
        union all
        select paid_at from public.subscription_payments
         where provider = 'infinitepay' and status = 'confirmed'
      ) t`);
    return {
      configured: infinitepayConfigured(),
      handle_masked: maskHandle(infinitepayHandle()),
      environment: 'production' as const,
      enabled: cfg.infinitepay_enabled,
      recharges_enabled: cfg.infinitepay_recharges_enabled,
      subscription_enabled: cfg.infinitepay_subscription_enabled,
      last_confirmed_at: isoValue(last?.last_confirmed_at),
      recent: recent.map((r) => ({
        kind: r.kind, id: String(r.id), payer_name: r.payer_name,
        amount_cents: Number(r.amount_cents),
        credits_cents: r.credits_cents == null ? null : Number(r.credits_cents),
        status: r.status,
        capture_method: (r.capture_method as string | null) ?? null,
        paid_amount_cents: r.paid_amount_cents == null ? null : Number(r.paid_amount_cents),
        created_at: isoValue(r.created_at), paid_at: isoValue(r.paid_at),
      })),
    };
  }

  app.get('/admin/monetization/infinitepay', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, (db) => infinitepayAdminView(db));
  });

  app.put('/admin/monetization/infinitepay', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(z.object({
      enabled: z.boolean().optional(),
      recharges_enabled: z.boolean().optional(),
      subscription_enabled: z.boolean().optional(),
    }), req);
    return tx(req.user!.id, async (db) => {
      await rateLimit(db, `monetization-infinitepay:${req.user!.id}`, 30);
      const patch: Partial<MonetizationConfig> = {};
      if (b.enabled !== undefined) patch.infinitepay_enabled = b.enabled;
      if (b.recharges_enabled !== undefined) patch.infinitepay_recharges_enabled = b.recharges_enabled;
      if (b.subscription_enabled !== undefined) patch.infinitepay_subscription_enabled = b.subscription_enabled;
      if (Object.keys(patch).length) {
        await saveMonetizationConfig(db, patch, {
          actorId: req.user!.id, action: 'monetization.infinitepay_update',
          reason: 'Toggles InfinitePay (Admin)',
        });
      }
      return infinitepayAdminView(db);
    });
  });

  // Testa a conexão sem criar link nem cobrar: payment_check com ids
  // fictícios. 403 = handle/chave divergentes; success:false = conexão ok.
  app.post('/admin/monetization/infinitepay/test', admin, async (req) => {
    await requireSuperadmin(req);
    if (!infinitepayConfigured()) {
      return {
        ok: false, configured: false,
        message: 'InfinitePay não configurada no servidor (INFINITEPAY_HANDLE/INFINITEPAY_API_KEY).',
      };
    }
    await tx(req.user!.id, (db) => rateLimit(db, `monetization-infinitepay-test:${req.user!.id}`, 10));
    try {
      const { status, check } = await paymentCheckRaw({
        order_nsu: randomUUID(),
        transaction_nsu: 'go-delivery-connection-test',
        slug: 'go-delivery-connection-test',
      });
      if (status === 403) {
        return {
          ok: false, configured: true,
          message: 'Handle e chave divergentes: confira INFINITEPAY_HANDLE/INFINITEPAY_API_KEY no servidor.',
        };
      }
      if (status >= 200 && status < 300 && check.success === false) {
        return { ok: true, configured: true, message: 'Conexão com a InfinitePay ok.' };
      }
      if (status >= 200 && status < 300) {
        return { ok: true, configured: true, message: 'Conexão com a InfinitePay ok.' };
      }
      return {
        ok: false, configured: true,
        message: `InfinitePay respondeu HTTP ${status} no teste de conexão.`,
      };
    } catch (e) {
      return { ok: false, configured: true, message: (e as Error).message };
    }
  });

  // Estorno/chargeback feito no app InfinitePay não chega por webhook:
  // o superadmin registra aqui e o GO retira créditos/período uma vez só
  // (funções idempotentes; repetir não retira de novo).
  app.post('/admin/monetization/infinitepay/refund', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(z.object({
      kind: z.enum(['recharge', 'subscription']),
      id: z.string().uuid(),
      type: z.enum(['refunded', 'chargeback']),
    }), req);
    return tx(req.user!.id, async (db) => {
      await rateLimit(db, `infinitepay-refund:${req.user!.id}`, 30);
      const table = b.kind === 'recharge' ? 'merchant_recharges' : 'subscription_payments';
      const row = await one<{ status: string; provider: string }>(db,
        `select status, provider from public.${table} where id = $1`, [b.id]);
      if (!row) throw new ApiError(404, 'not_found', 'Pagamento não encontrado.');
      if (row.provider !== 'infinitepay') {
        throw new ApiError(409, 'provider_mismatch', 'Este pagamento não é da InfinitePay.');
      }
      if (b.kind === 'recharge') await refundRecharge(db, b.id, b.type);
      else await refundSubscriptionPayment(db, b.id, b.type);
      await auditMonetization(db, req.user!.id, 'infinitepay.manual_refund',
        table, b.id, { kind: b.kind, type: b.type, previous_status: row.status });
      const fresh = await one<{ status: string }>(db,
        `select status from public.${table} where id = $1`, [b.id]);
      return { ok: true, status: fresh?.status ?? b.type };
    });
  });

  // ------------------------------------------------- pacotes/faixas (admin)
  const PackageBody = z.object({
    name: z.string().trim().min(2).max(80),
    // Valor pago pelo lojista (taxa embutida); credits_cents = alias legado.
    amount_cents: z.number().int().positive().max(100_000_000).optional(),
    credits_cents: z.number().int().positive().max(100_000_000).optional(),
    // Taxa embutida sempre menor que 100%: saldo do lojista nunca zera.
    fee_bps: z.number().int().min(0).max(9999),
    badge: z.string().trim().max(60).nullable().optional(),
    sort: z.number().int().min(-1000).max(1000).optional(),
    active: z.boolean().optional(),
    reason: z.string().trim().max(300).optional(),
  });

  app.get('/admin/monetization/packages', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, async (db) => {
      const cfg = await getMonetizationConfig(db);
      const items = await listPackages(db, cfg, { includeArchived: true });
      return { items, packages: items };
    });
  });

  /** Dois pacotes ATIVOS com o mesmo valor confundem a vitrine: recusa. */
  async function assertNoDuplicateActivePackage(
    db: Db, amountCents: number, excludeId: string | null,
  ): Promise<void> {
    const dup = await one(db,
      `select id, name from public.recharge_packages
        where credits_cents = $1 and active and archived_at is null
          and ($2::uuid is null or id <> $2) limit 1`,
      [amountCents, excludeId]);
    if (dup) {
      throw new ApiError(409, 'package_duplicate',
        'Já existe um pacote ativo com esse valor. Edite o existente ou desative-o antes.');
    }
  }

  app.post('/admin/monetization/packages', admin, async (req, reply) => {
    await requireSuperadmin(req);
    const b = parseBody(PackageBody, req);
    if (b.amount_cents == null && b.credits_cents == null) throw new ApiError(400, 'invalid_body', 'Informe o valor da recarga.');
    const pkg = await tx(req.user!.id, async (db) => {
      if (b.active ?? true) {
        await assertNoDuplicateActivePackage(db, (b.amount_cents ?? b.credits_cents)!, null);
      }
      const row = await one<Record<string, unknown>>(db,
        `insert into public.recharge_packages(name, credits_cents, fee_bps, badge, sort, active)
         values ($1,$2,$3,$4,$5,$6) returning id, name, credits_cents, fee_bps, badge, sort, active`,
        [b.name, b.amount_cents ?? b.credits_cents, b.fee_bps, b.badge ?? null, b.sort ?? 0, b.active ?? true]);
      await auditMonetization(db, req.user!.id, 'monetization.package_create',
        'recharge_packages', String(row!.id), { after: row, reason: b.reason ?? null });
      return row;
    });
    return reply.code(201).send({ package: pkg, ...pkg });
  });

  app.put('/admin/monetization/packages/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(PackageBody, req);
    if (b.amount_cents == null && b.credits_cents == null) throw new ApiError(400, 'invalid_body', 'Informe o valor da recarga.');
    const pkg = await tx(req.user!.id, async (db) => {
      const before = await one(db, 'select * from public.recharge_packages where id = $1 for update', [id]);
      if (!before) throw new ApiError(404, 'package_not_found', 'Pacote não encontrado.');
      if (b.active ?? true) {
        await assertNoDuplicateActivePackage(db, (b.amount_cents ?? b.credits_cents)!, id);
      }
      const row = await one<Record<string, unknown>>(db,
        `update public.recharge_packages set name = $2, credits_cents = $3, fee_bps = $4,
           badge = $5, sort = $6, active = $7, archived_at = case when $7 then null else archived_at end,
           updated_at = now()
         where id = $1 returning id, name, credits_cents, fee_bps, badge, sort, active`,
        [id, b.name, b.amount_cents ?? b.credits_cents, b.fee_bps, b.badge ?? null, b.sort ?? 0, b.active ?? true]);
      await auditMonetization(db, req.user!.id, 'monetization.package_update',
        'recharge_packages', id, { before, after: row, reason: b.reason ?? null });
      return row;
    });
    return { package: pkg, ...pkg };
  });

  app.delete('/admin/monetization/packages/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    await tx(req.user!.id, async (db) => {
      const before = await one(db, 'select * from public.recharge_packages where id = $1 for update', [id]);
      if (!before) throw new ApiError(404, 'package_not_found', 'Pacote não encontrado.');
      // Arquiva (histórico de recargas preservado), não apaga.
      await query(db,
        `update public.recharge_packages set active = false, archived_at = now(), updated_at = now()
          where id = $1`, [id]);
      await auditMonetization(db, req.user!.id, 'monetization.package_archive',
        'recharge_packages', id, { before, after: { active: false, archived: true } });
    });
    return { ok: true, archived: true };
  });

  app.get('/admin/monetization/tiers', admin, async (req) => {
    await requireSuperadmin(req);
    const tiers = await tx(req.user!.id, (db) => listTiers(db));
    return { tiers, items: tiers };
  });

  app.put('/admin/monetization/tiers', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(z.object({
      tiers: z.array(z.object({
        min_cents: z.number().int().min(0).max(100_000_000),
        max_cents: z.number().int().min(0).max(100_000_000).nullable(),
        fee_bps: z.number().int().min(0).max(9999),
      })).min(1).max(50),
      reason: z.string().trim().max(300).optional(),
    }), req);
    const sorted = [...b.tiers].sort((a, c) => a.min_cents - c.min_cents);
    for (let i = 0; i < sorted.length; i++) {
      const t = sorted[i];
      if (t.max_cents != null && t.max_cents < t.min_cents) {
        throw new ApiError(400, 'invalid_tier', 'Faixa com máximo menor que o mínimo.');
      }
      const next = sorted[i + 1];
      if (next && (t.max_cents == null || next.min_cents <= t.max_cents)) {
        throw new ApiError(400, 'invalid_tier', 'Faixas de taxa sobrepostas.');
      }
    }
    const tiers = await tx(req.user!.id, async (db) => {
      const before = await listTiers(db);
      await query(db, 'delete from public.recharge_tiers');
      for (const [i, t] of sorted.entries()) {
        await query(db,
          'insert into public.recharge_tiers(min_cents, max_cents, fee_bps, sort) values ($1,$2,$3,$4)',
          [t.min_cents, t.max_cents, t.fee_bps, i + 1]);
      }
      const after = await listTiers(db);
      await auditMonetization(db, req.user!.id, 'monetization.tiers_update',
        'recharge_tiers', 'all', { before, after, reason: b.reason ?? null });
      return after;
    });
    return { tiers, items: tiers };
  });

  // Taxa especial por lojista (null remove).
  app.put('/admin/monetization/merchants/:id/fee', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({
      fee_bps: z.number().int().min(0).max(10000).nullable(),
      reason: z.string().trim().max(300).optional(),
    }), req);
    await tx(req.user!.id, async (db) => {
      const merchant = await one(db, 'select id from public.merchants where id = $1', [id]);
      if (!merchant) throw new ApiError(404, 'not_found', 'Lojista não encontrado.');
      const before = await one(db,
        'select fee_bps, reason from public.merchant_fee_overrides where merchant_id = $1', [id]);
      if (b.fee_bps == null) {
        await query(db, 'delete from public.merchant_fee_overrides where merchant_id = $1', [id]);
      } else {
        await query(db,
          `insert into public.merchant_fee_overrides(merchant_id, fee_bps, reason, updated_by)
           values ($1,$2,$3,$4)
           on conflict (merchant_id) do update set fee_bps = excluded.fee_bps,
             reason = excluded.reason, updated_by = excluded.updated_by, updated_at = now()`,
          [id, b.fee_bps, b.reason ?? null, req.user!.id]);
      }
      await auditMonetization(db, req.user!.id, 'monetization.merchant_fee_update',
        'merchants', id, { before, after: { fee_bps: b.fee_bps }, reason: b.reason ?? null });
    });
    return { ok: true, merchant_id: id, fee_bps: b.fee_bps };
  });

  // Cupons de desconto sobre a taxa (toggle coupons_enabled).
  const CouponBody = z.object({
    code: z.string().trim().min(3).max(40),
    discount_bps: z.number().int().min(1).max(10000),
    max_uses: z.number().int().positive().nullable().optional(),
    active: z.boolean().optional(),
    expires_at: z.string().datetime().nullable().optional(),
  });
  app.get('/admin/monetization/coupons', admin, async (req) => {
    await requireSuperadmin(req);
    const items = await tx(req.user!.id, (db) => query(db,
      'select * from public.monetization_coupons order by created_at desc limit 200'));
    return { items, coupons: items };
  });
  app.post('/admin/monetization/coupons', admin, async (req, reply) => {
    await requireSuperadmin(req);
    const b = parseBody(CouponBody, req);
    const coupon = await tx(req.user!.id, async (db) => {
      const row = await one(db,
        `insert into public.monetization_coupons(code, discount_bps, max_uses, active, expires_at, created_by)
         values ($1,$2,$3,$4,$5,$6) returning *`,
        [b.code.toUpperCase(), b.discount_bps, b.max_uses ?? null, b.active ?? true,
         b.expires_at ?? null, req.user!.id]);
      await auditMonetization(db, req.user!.id, 'monetization.coupon_create',
        'monetization_coupons', String((row as { id: string }).id), { after: row });
      return row;
    });
    return reply.code(201).send({ coupon });
  });
  app.put('/admin/monetization/coupons/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(CouponBody, req);
    const coupon = await tx(req.user!.id, async (db) => {
      const before = await one(db, 'select * from public.monetization_coupons where id = $1 for update', [id]);
      if (!before) throw new ApiError(404, 'not_found', 'Cupom não encontrado.');
      const row = await one(db,
        `update public.monetization_coupons set code = $2, discount_bps = $3, max_uses = $4,
           active = $5, expires_at = $6, updated_at = now() where id = $1 returning *`,
        [id, b.code.toUpperCase(), b.discount_bps, b.max_uses ?? null, b.active ?? true, b.expires_at ?? null]);
      await auditMonetization(db, req.user!.id, 'monetization.coupon_update',
        'monetization_coupons', id, { before, after: row });
      return row;
    });
    return { coupon };
  });
  app.delete('/admin/monetization/coupons/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    await tx(req.user!.id, async (db) => {
      const before = await one(db, 'select * from public.monetization_coupons where id = $1 for update', [id]);
      if (!before) throw new ApiError(404, 'not_found', 'Cupom não encontrado.');
      await query(db, 'update public.monetization_coupons set active = false, updated_at = now() where id = $1', [id]);
      await auditMonetization(db, req.user!.id, 'monetization.coupon_deactivate',
        'monetization_coupons', id, { before, after: { active: false } });
    });
    return { ok: true };
  });

  // ------------------------------------------------- painel / dashboard
  app.get('/admin/monetization/dashboard', admin, async (req) => {
    await requireSuperadmin(req);
    const f = parsePanelFilters(req);
    return tx(req.user!.id, async (db) => {
      const cfg = await getMonetizationConfig(db);
      const spanMs = f.to.getTime() - f.from.getTime();
      const [days, prevDays] = await Promise.all([
        revenueByDay(db, f, f.from, f.to),
        revenueByDay(db, f, new Date(f.from.getTime() - spanMs), f.from),
      ]);
      const sumKind = (rows: RevenueDay[], kind: string, key: keyof RevenueDay) =>
        rows.filter((r) => r.kind === kind).reduce((a, r) => a + num(r[key]), 0);
      const subscriptionRevenue = sumKind(days, 'subscription', 'revenue_cents');
      const rechargeFeeRevenue = sumKind(days, 'recharge_fee', 'revenue_cents');
      const commissionRevenue = sumKind(days, 'commission', 'revenue_cents');
      const revenueTotal = subscriptionRevenue + rechargeFeeRevenue + commissionRevenue;
      const gatewayFees = days.reduce((a, r) => a + num(r.gateway_cents), 0);
      const creditsSold = sumKind(days, 'recharge_fee', 'credits_cents');
      const rechargesCount = sumKind(days, 'recharge_fee', 'cnt');
      const subPaymentsCount = sumKind(days, 'subscription', 'cnt');

      const del = await one<{ deliveries: number; volume_cents: number; avg_fare_cents: number }>(db, `
        select count(*)::int as deliveries,
               coalesce(sum(price_total_cents), 0)::bigint as volume_cents,
               coalesce(round(avg(price_total_cents)), 0)::bigint as avg_fare_cents
          from public.deliveries d
         where d.status = 'delivered' and d.delivered_at >= $1 and d.delivered_at < $2
           and ($4::text is null or d.merchant_id::text = $4)
           and ($5::text is null or d.courier_id::text = $5)
           and ($3::text is null or lower(coalesce(d.dropoff_city, '')) = lower($3)
                or exists (select 1 from public.merchant_addresses ma
                     where ma.merchant_id = d.merchant_id and lower(ma.city) = lower($3)))`,
        [f.from.toISOString(), f.to.toISOString(), f.city, f.merchantId, f.courierId]);
      const merchantWallet = await one<{ balance_cents: number; reserved_cents: number }>(db, `
        select coalesce(sum(w.balance_cents), 0)::bigint as balance_cents,
               coalesce(sum(w.reserved_cents), 0)::bigint as reserved_cents
          from public.merchant_credit_wallets w
         where ($2::text is null or w.merchant_id::text = $2)
           and ($1::text is null or exists (select 1 from public.merchant_addresses ma
                 where ma.merchant_id = w.merchant_id and lower(ma.city) = lower($1)))`,
        [f.city, f.merchantId]);
      const courierWallet = await one<{ payable_cents: number }>(db, `
        select coalesce(sum(available_cents + pending_cents), 0)::bigint as payable_cents
          from public.wallets where ($1::text is null or courier_id::text = $1)`,
        [f.courierId]);
      const payouts = await one<{ done_cents: number; pending_cents: number; pending_count: number }>(db, `
        select coalesce(sum(amount_cents) filter (where status = 'done'
                 and updated_at >= $1 and updated_at < $2), 0)::bigint as done_cents,
               coalesce(sum(amount_cents) filter (where status in ('scheduled','processing')), 0)::bigint as pending_cents,
               count(*) filter (where status in ('scheduled','processing'))::int as pending_count
          from public.payouts
         where $3::text is null and $4::text is null
           and ($5::text is null or courier_id::text = $5)`,
        [f.from.toISOString(), f.to.toISOString(), f.city, f.merchantId, f.courierId]);
      const payoutDays = await query<{ day: string; outflow_cents: number }>(db, `
        select (updated_at at time zone 'America/Cuiaba')::date::text as day,
               sum(amount_cents)::bigint as outflow_cents
          from public.payouts
         where status = 'done' and updated_at >= $1 and updated_at < $2
           and $3::text is null and $4::text is null
           and ($5::text is null or courier_id::text = $5)
         group by 1`,
        [f.from.toISOString(), f.to.toISOString(), f.city, f.merchantId, f.courierId]);
      const byPackage = await query(db, `
        select coalesce(mr.package_name, 'Personalizada') as package_name,
               count(*)::int as count, sum(mr.credits_cents)::bigint as credits_cents,
               sum(mr.fee_cents)::bigint as fee_cents, sum(mr.total_cents)::bigint as total_cents
          from public.merchant_recharges mr
         where mr.status in ('confirmed','refunded','chargeback')
           and mr.credited_at >= $1 and mr.credited_at < $2 and $5::text is null
           and ($4::text is null or mr.merchant_id::text = $4)
           and ($3::text is null or exists (select 1 from public.merchant_addresses ma
                 where ma.merchant_id = mr.merchant_id and lower(ma.city) = lower($3)))
         group by 1 order by credits_cents desc`,
        [f.from.toISOString(), f.to.toISOString(), f.city, f.merchantId, f.courierId]);

      // Assinaturas (foto atual + movimentos do período)
      const subs = (await loadAdminSubscriptions(db))
        .filter((r) => !f.courierId || r.courier_id === f.courierId)
        .filter(() => !f.merchantId && !f.city);
      const views = subs.map((r) => adminSubView(r, cfg));
      const countStatus = (...st: string[]) => views.filter((v) => st.includes(v.status)).length;
      const mrr = views
        .filter((v) => (v.status === 'active' || v.status === 'near_due') && v.paid_until
          && new Date(v.paid_until) > new Date())
        .reduce((a, v) => a + v.amount_due_cents, 0);
      const inPeriod = (v: string | null) => !!v && new Date(v) >= f.from && new Date(v) < f.to;
      const newSubs = views.filter((v) => inPeriod(v.started_at)).length;
      const cancelledSubs = views.filter((v) => inPeriod(v.cancelled_at)).length;
      const activeNow = countStatus('active', 'near_due', 'trial', 'exempt');
      const churnPercent = activeNow + cancelledSubs > 0
        ? Math.round((cancelledSubs / (activeNow + cancelledSubs)) * 10000) / 100 : 0;
      const delinquencyCents = views
        .filter((v) => v.status === 'expired' || v.status === 'awaiting_payment')
        .reduce((a, v) => a + v.amount_due_cents, 0);

      // Série diária completa (dias sem movimento entram zerados)
      const byDay = new Map<string, RevenueDay[]>();
      for (const r of days) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
      const prevByOffset = new Map<number, number>();
      for (const r of prevDays) {
        const offset = Math.round(
          (new Date(`${r.day}T12:00:00Z`).getTime()
            - new Date(`${dayLabel(new Date(f.from.getTime() - spanMs))}T12:00:00Z`).getTime()) / 86400_000);
        prevByOffset.set(offset, (prevByOffset.get(offset) ?? 0) + num(r.revenue_cents));
      }
      const outflowByDay = new Map(payoutDays.map((r) => [r.day, num(r.outflow_cents)]));
      const newSubsByDay = new Map<string, number>();
      for (const v of views) {
        if (v.started_at && inPeriod(v.started_at)) {
          const d = dayLabel(new Date(v.started_at));
          newSubsByDay.set(d, (newSubsByDay.get(d) ?? 0) + 1);
        }
      }
      const series = [];
      const totalDays = Math.round(spanMs / 86400_000);
      for (let i = 0; i < totalDays; i++) {
        const dayDate = new Date(f.from.getTime() + i * 86400_000);
        const label = dayLabel(dayDate);
        const rows = byDay.get(label) ?? [];
        const dayEnd = new Date(dayDate.getTime() + 86400_000);
        const overdueThatDay = views
          .filter((v) => (v.status === 'expired' || v.status === 'awaiting_payment')
            && v.next_due_at && new Date(v.next_due_at) < dayEnd)
          .reduce((a, v) => a + v.amount_due_cents, 0);
        series.push({
          date: label, label,
          revenue_cents: rows.reduce((a, r) => a + num(r.revenue_cents), 0),
          revenue_previous_cents: prevByOffset.get(i) ?? 0,
          subscription_revenue_cents: rows.filter((r) => r.kind === 'subscription')
            .reduce((a, r) => a + num(r.revenue_cents), 0),
          recharge_fee_cents: rows.filter((r) => r.kind === 'recharge_fee')
            .reduce((a, r) => a + num(r.revenue_cents), 0),
          commission_cents: rows.filter((r) => r.kind === 'commission')
            .reduce((a, r) => a + num(r.revenue_cents), 0),
          new_subscriptions: newSubsByDay.get(label) ?? 0,
          subscriptions: newSubsByDay.get(label) ?? 0,
          recharges_cents: rows.filter((r) => r.kind === 'recharge_fee')
            .reduce((a, r) => a + num(r.credits_cents), 0),
          credits_sold_cents: rows.filter((r) => r.kind === 'recharge_fee')
            .reduce((a, r) => a + num(r.credits_cents), 0),
          delinquency_cents: overdueThatDay,
          inflow_cents: rows.reduce((a, r) => a + num(r.inflow_cents), 0),
          outflow_cents: outflowByDay.get(label) ?? 0,
          payouts_cents: outflowByDay.get(label) ?? 0,
        });
      }

      const txCount = subPaymentsCount + rechargesCount;
      const receivedRecharges = days.filter((r) => r.kind === 'recharge_fee')
        .reduce((a, r) => a + num(r.inflow_cents), 0);
      const receivedSubscriptions = days.filter((r) => r.kind === 'subscription')
        .reduce((a, r) => a + num(r.inflow_cents), 0);
      const indicators = {
        // Blocos simples da tela financeira (etapa B): dinheiro que entrou,
        // a repassar, saldo dos lojistas, assinaturas e entregas.
        received_recharges_cents: receivedRecharges,
        received_subscriptions_cents: receivedSubscriptions,
        received_total_cents: receivedRecharges + receivedSubscriptions,
        payouts_due_cents: num(payouts?.pending_cents),
        payouts_due_count: num(payouts?.pending_count),
        courier_accumulating_cents: Math.max(0,
          num(courierWallet?.payable_cents) - num(payouts?.pending_cents)),
        revenue_total_cents: revenueTotal,
        gross_revenue_cents: revenueTotal,
        subscription_revenue_cents: subscriptionRevenue,
        recharge_fee_revenue_cents: rechargeFeeRevenue,
        commission_revenue_cents: commissionRevenue,
        net_revenue_cents: revenueTotal - gatewayFees,
        gateway_fees_cents: gatewayFees,
        mrr_cents: mrr,
        volume_cents: num(del?.volume_cents),
        credits_sold_cents: creditsSold,
        merchant_balance_cents: num(merchantWallet?.balance_cents),
        reserved_cents: num(merchantWallet?.reserved_cents),
        courier_payable_cents: num(courierWallet?.payable_cents),
        payouts_cents: num(payouts?.done_cents),
        payouts_pending_cents: num(payouts?.pending_cents),
        payouts_pending_count: num(payouts?.pending_count),
        active_subscriptions: countStatus('active', 'near_due'),
        trial_subscriptions: countStatus('trial'),
        exempt_subscriptions: countStatus('exempt'),
        overdue_subscriptions: countStatus('expired', 'awaiting_payment'),
        cancelled_subscriptions: cancelledSubs,
        new_subscriptions: newSubs,
        churn_percent: churnPercent,
        average_ticket_cents: txCount > 0
          ? Math.round((subscriptionRevenue
              + days.filter((r) => r.kind === 'recharge_fee')
                  .reduce((a, r) => a + num(r.inflow_cents), 0)) / txCount) : 0,
        deliveries: num(del?.deliveries),
        average_fare_cents: num(del?.avg_fare_cents),
        delinquency_cents: delinquencyCents,
        recharges_count: rechargesCount,
        subscription_payments_count: subPaymentsCount,
      };
      return {
        ...indicators,
        indicators,
        period: { from: dayLabel(f.from), to: dayLabel(new Date(f.to.getTime() - 86400_000)) },
        filters: { city: f.city, merchant_id: f.merchantId, courier_id: f.courierId },
        model: modelName(cfg.model), model_id: cfg.model,
        series,
        revenue_by_source: [
          { source: 'Assinaturas', label: 'Assinaturas', amount_cents: subscriptionRevenue },
          { source: 'Taxas de recarga', label: 'Taxas de recarga', amount_cents: rechargeFeeRevenue },
          { source: 'Comissão por entrega', label: 'Comissão por entrega', amount_cents: commissionRevenue },
        ],
        recharges_by_package: byPackage,
      };
    });
  });

  // ------------------------------------------------- repasses (admin)
  // Repasse semanal manual: fecha o ciclo vencido, lista devido x
  // acumulando por motoboy e confirma o Pix feito no app InfinitePay.
  app.get('/admin/monetization/payouts', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, async (db) => ({
      ...(await adminPayoutsView(db)),
      manual_withdraw_requests: await adminManualWithdrawView(db),
    }));
  });

  // Woovi: card em Repasses (provedor de recarga, modo de saque, taxa,
  // contagens) + retry manual. Sem chave/flag no servidor, responde o
  // estado honesto e não chama nada. Mensalidade segue InfinitePay.
  app.get('/admin/monetization/woovi', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, (db) => wooviAdminView(db));
  });
  app.get('/admin/monetization/woovi-subaccounts', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, (db) => wooviAdminView(db));
  });

  app.put('/admin/monetization/woovi', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(z.object({
      recharge_provider: z.enum(['infinitepay', 'woovi']).optional(),
      withdraw_mode: z.enum(['weekly', 'anytime', 'both']).optional(),
      withdraw_fee_policy: z.enum(['platform', 'courier', 'one_free_weekly']).optional(),
      withdraw_fee_cents: z.number().int().min(0).max(100_000).optional(),
      withdraw_min_cents: z.number().int().min(0).max(100_000_000).optional(),
    }), req);
    return tx(req.user!.id, async (db) => {
      await rateLimit(db, `monetization-woovi:${req.user!.id}`, 30);
      const patch: Partial<MonetizationConfig> = {};
      if (b.recharge_provider !== undefined) patch.recharge_provider = b.recharge_provider;
      if (b.withdraw_mode !== undefined) patch.woovi_withdraw_mode = b.withdraw_mode;
      if (b.withdraw_fee_policy !== undefined) patch.woovi_withdraw_fee_policy = b.withdraw_fee_policy;
      if (b.withdraw_fee_cents !== undefined) patch.woovi_withdraw_fee_cents = b.withdraw_fee_cents;
      if (b.withdraw_min_cents !== undefined) patch.woovi_withdraw_min_cents = b.withdraw_min_cents;
      await saveMonetizationConfig(db, patch, {
        actorId: req.user!.id, reason: 'Configuração Woovi (Admin)',
        action: 'monetization.woovi_update',
      });
      return wooviAdminView(db);
    });
  });

  app.post('/admin/monetization/woovi/process', admin, async (req) => {
    await requireSuperadmin(req);
    await tx(req.user!.id, async (db) => {
      if (!(await hitRateLimit(db, `woovi-process:${req.user!.id}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
      }
    });
    const result = await processWooviAll({ force: true });
    const view = await tx(req.user!.id, (db) => wooviAdminView(db));
    return { ok: true, result, ...view };
  });
  app.post('/admin/monetization/woovi-subaccounts/process', admin, async (req) => {
    await requireSuperadmin(req);
    await tx(req.user!.id, async (db) => {
      if (!(await hitRateLimit(db, `woovi-subaccounts:${req.user!.id}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
      }
    });
    const result = await processWooviAll({ force: true });
    const view = await tx(req.user!.id, (db) => wooviAdminView(db));
    return { ok: true, result, ...view };
  });

  // Fallback manual: parte Woovi do ciclo volta para a fila manual.
  app.post('/admin/monetization/payouts/:id/woovi-fallback', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const result = await tx(req.user!.id, async (db) => {
      await rateLimit(db, `woovi-fallback:${req.user!.id}`, 30);
      return fallbackWooviPayoutToManual(db, id, req.user!.id);
    });
    void processWooviDebits({ force: true }).catch(() => undefined);
    return { ok: true, ...result };
  });

  app.post('/admin/monetization/payouts/:id/confirm', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({
      note: z.string().trim().max(300).optional(),
    }), req);
    const result = await tx(req.user!.id, async (db) => {
      await rateLimit(db, `payout-confirm:${req.user!.id}`, 60);
      return confirmManualPayout(db, id, req.user!.id, b.note ?? null);
    });
    return { ok: true, ...result };
  });

  // Saque manual solicitado pelo motoboy (InfinitePay): aprovar =
  // Pix manual já enviado pelo Admin. Recusar devolve o valor.
  // Fila também em Admin › Solicitações Pix (onde o dono procura):
  // antes só existia enterrada em Configurações Financeiras ›
  // Repasses, sem aviso — bug relatado em 2026-12-18.
  app.get('/admin/manual-withdraw-requests', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, async (db) => {
      const requests = await adminManualWithdrawView(db);
      return {
        requests,
        pending_count: requests.filter((r) => r.status === 'aguardando').length,
      };
    });
  });

  app.post('/admin/monetization/manual-withdraw/:id/approve', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({
      note: z.string().trim().max(300).optional(),
    }), req);
    const result = await tx(req.user!.id, async (db) => {
      await rateLimit(db, `manual-withdraw-approve:${req.user!.id}`, 60);
      return approveManualWithdraw(db, id, req.user!.id, b.note ?? null);
    });
    return { ok: true, ...result };
  });

  app.post('/admin/monetization/manual-withdraw/:id/reject', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({
      note: z.string().trim().max(300).optional(),
    }), req);
    const result = await tx(req.user!.id, async (db) => {
      await rateLimit(db, `manual-withdraw-reject:${req.user!.id}`, 60);
      return rejectManualWithdraw(db, id, req.user!.id, b.note ?? null);
    });
    return { ok: true, ...result };
  });

  app.put('/admin/monetization/payouts/config', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(z.object({
      payout_close_weekday: z.number().int().min(0).max(6),
    }), req);
    const result = await tx(req.user!.id, async (db) => {
      await rateLimit(db, `payout-config:${req.user!.id}`, 30);
      const saved = await saveMonetizationConfig(db,
        { payout_close_weekday: b.payout_close_weekday },
        { actorId: req.user!.id, reason: 'Dia de fechamento do repasse semanal' });
      return adminPayoutsView(db).then((view) => ({
        ...view, payout_close_weekday: saved.config.payout_close_weekday,
      }));
    });
    return result;
  });

  // ------------------------------------------------- assinaturas (admin)
  app.get('/admin/monetization/subscriptions', admin, async (req) => {
    await requireSuperadmin(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    return tx(req.user!.id, async (db) => {
      const cfg = await getMonetizationConfig(db);
      let items = (await loadAdminSubscriptions(db)).map((r) => adminSubView(r, cfg));
      if (q.status) items = items.filter((i) => i.status === q.status);
      if (q.q) {
        const needle = q.q.toLowerCase();
        items = items.filter((i) => i.courier_name.toLowerCase().includes(needle)
          || (i.email ?? '').toLowerCase().includes(needle));
      }
      return { items, subscriptions: items, total: items.length };
    });
  });

  app.post('/admin/monetization/subscriptions/:courierId/action', admin, async (req) => {
    await requireSuperadmin(req);
    const courierId = (req.params as { courierId: string }).courierId;
    if (!/^[0-9a-f-]{36}$/i.test(courierId)) {
      throw new ApiError(404, 'not_found', 'Entregador não encontrado.');
    }
    const b = parseBody(z.object({
      action: z.enum(['grant_days', 'exempt', 'exempt_temporary', 'exempt_permanent',
        'cancel', 'discount', 'charge', 'suspend', 'reactivate', 'set_access_level']),
      access_level: z.enum(['free', 'pro']).optional(),
      days: z.number().int().min(-3650).max(3650).optional(),
      discount_bps: z.number().int().min(0).max(10000).optional(),
      method: z.enum(['pix', 'credit_card']).optional(),
      reason: z.string().trim().min(3).max(300),
    }), req);

    if (b.action === 'charge') {
      const prepared = await tx(req.user!.id, async (db) => {
        const courier = await one(db,
          `select c.id from public.couriers c where c.id = $1 and c.approval_status = 'approved'`,
          [courierId]);
        if (!courier) throw new ApiError(404, 'not_found', 'Entregador aprovado não encontrado.');
        const cfg = await getMonetizationConfig(db);
        await query(db, 'select public.ensure_courier_subscription($1)', [courierId]);
        void cfg;
        const p = await prepareSubscriptionPayment(db, courierId, b.method ?? 'pix',
          { idempotencyKey: `admin-charge:${courierId}:${Date.now()}` });
        await query(db,
          `select public.notify_user($1, 'subscription_charge', 'Mensalidade GO Delivery',
             $2, $3::jsonb)`,
          [courierId,
           `Foi gerada uma cobrança da sua mensalidade de ${formatBRL(p.amount_cents)}. Motivo: ${b.reason}`,
           JSON.stringify({ payment_id: p.payment_id })]);
        await auditMonetization(db, req.user!.id, 'monetization.subscription_action',
          'courier_subscriptions', courierId,
          { action: 'charge', after: { payment_id: p.payment_id, amount_cents: p.amount_cents }, reason: b.reason });
        return p;
      });
      try {
        const charge = await createGatewayCharge(courierId, prepared, { publicBaseUrl: publicBaseUrl(req) });
        const view = await tx(req.user!.id, (db) => subscriptionView(db, courierId));
        return { ok: true, action: 'charge', payment_id: prepared.payment_id,
          amount_cents: prepared.amount_cents,
          status: prepared.amount_cents === 0 ? 'confirmed' : 'pending',
          provider: charge.provider, checkout_url: charge.checkout_url,
          expires_at: charge.expires_at ?? null,
          pix_qr_code: charge.pix_qr_code, pix_copy_paste: charge.pix_copy_paste,
          invoice_url: charge.invoice_url, provider_payment_id: charge.provider_payment_id,
          subscription: view };
      } catch (e) {
        await tx(null, (db) => failSubscriptionPayment(db, prepared.payment_id, 'failed', (e as Error).message))
          .catch(() => undefined);
        throw e;
      }
    }

    const result = await tx(req.user!.id, async (db) => {
      const cfg = await getMonetizationConfig(db);
      const courier = await one<{ id: string; access_level: string | null }>(db,
        `select c.id, c.access_level from public.couriers c
          where c.id = $1 and c.approval_status = 'approved'`,
        [courierId]);
      if (!courier) throw new ApiError(404, 'not_found', 'Entregador aprovado não encontrado.');
      await query(db, 'select public.ensure_courier_subscription($1)', [courierId]);
      let sub = await one<SubscriptionRow>(db,
        'select * from public.courier_subscriptions where courier_id = $1 for update', [courierId]);
      if (!sub) {
        // Modelo sem mensalidade: cria a linha para a ação valer quando ativar.
        sub = await one<SubscriptionRow>(db,
          `insert into public.courier_subscriptions(courier_id, plan_name, price_cents, status, started_at)
           values ($1, $2, $3, 'awaiting_payment', now()) returning *`,
          [courierId, cfg.plan_name, cfg.subscription_price_cents]);
      }
      const before = adminSubView(
        { ...sub!, courier_name: '', email: null, approval_status: 'approved', is_online: false,
          balance_cents: 0, access_level: courier.access_level }, cfg);
      const now = new Date();
      const dayMs = 86400_000;
      let notifyTitle = 'Assinatura GO Delivery';
      let notifyBody: string | null = null;

      if (b.action === 'grant_days') {
        const days = b.days ?? 0;
        if (days === 0) throw new ApiError(400, 'invalid_days', 'Informe quantos dias conceder.');
        const ends = [toDate(sub!.trial_ends_at), toDate(sub!.paid_until), toDate(sub!.exempt_until)]
          .filter((d): d is Date => !!d);
        const latest = ends.length ? new Date(Math.max(...ends.map((d) => d.getTime()))) : null;
        if (days > 0) {
          const base = latest && latest > now ? latest : now;
          const until = new Date(base.getTime() + days * dayMs);
          const inTrial = !!toDate(sub!.trial_ends_at) && toDate(sub!.trial_ends_at)! >= (latest ?? now)
            && !toDate(sub!.paid_until);
          if (inTrial) {
            await query(db,
              `update public.courier_subscriptions set trial_ends_at = $2, current_period_end = $2,
                 next_due_at = $2, status = 'trial', cancelled_at = null, updated_at = now()
               where courier_id = $1`, [courierId, until.toISOString()]);
          } else {
            await query(db,
              `update public.courier_subscriptions set paid_until = $2, current_period_end = $2,
                 next_due_at = $2, status = 'active', cancelled_at = null, updated_at = now(),
                 current_period_start = coalesce(current_period_start, now())
               where courier_id = $1`, [courierId, until.toISOString()]);
          }
          notifyBody = `Você ganhou ${days} dia(s) de assinatura. Válido até ${until.toLocaleDateString('pt-BR')}.`;
        } else {
          // Ajuste negativo (correção/teste de vencimento): encurta o fim vigente.
          if (!latest) throw new ApiError(400, 'no_period', 'Não há período vigente para ajustar.');
          const until = new Date(latest.getTime() + days * dayMs);
          await query(db,
            `update public.courier_subscriptions set
               trial_ends_at = case when trial_ends_at = $3 then $2 else trial_ends_at end,
               paid_until = case when paid_until = $3 then $2 else paid_until end,
               exempt_until = case when exempt_until = $3 then $2 else exempt_until end,
               current_period_end = $2, next_due_at = $2, updated_at = now()
             where courier_id = $1`,
            [courierId, until.toISOString(), latest.toISOString()]);
          notifyBody = 'Sua assinatura foi ajustada pelo suporte.';
        }
      } else if (b.action === 'exempt' || b.action === 'exempt_temporary' || b.action === 'exempt_permanent') {
        const permanent = b.action === 'exempt_permanent' || (b.action === 'exempt' && !b.days);
        if (permanent) {
          await query(db,
            `update public.courier_subscriptions set exempt_permanent = true, exempt_until = null,
               status = 'exempt', cancelled_at = null, suspended_at = null, updated_at = now()
             where courier_id = $1`, [courierId]);
          notifyBody = 'Sua mensalidade foi isenta pela GO Delivery.';
        } else {
          const days = b.days ?? 30;
          if (days <= 0) throw new ApiError(400, 'invalid_days', 'Informe os dias de isenção.');
          const base = toDate(sub!.exempt_until);
          const from = base && base > now ? base : now;
          const until = new Date(from.getTime() + days * dayMs);
          await query(db,
            `update public.courier_subscriptions set exempt_permanent = false, exempt_until = $2,
               status = 'exempt', cancelled_at = null, suspended_at = null, updated_at = now()
             where courier_id = $1`, [courierId, until.toISOString()]);
          notifyBody = `Sua mensalidade foi isenta por ${days} dia(s), até ${until.toLocaleDateString('pt-BR')}.`;
        }
      } else if (b.action === 'cancel') {
        await query(db,
          `update public.courier_subscriptions set status = 'cancelled', cancelled_at = now(),
             auto_renew = false, updated_at = now() where courier_id = $1`, [courierId]);
        await forceCourierOffline(db, courierId);
        notifyTitle = 'Assinatura cancelada';
        notifyBody = 'Sua assinatura foi cancelada. Você não receberá novos chamados.';
      } else if (b.action === 'discount') {
        if (b.discount_bps == null) throw new ApiError(400, 'invalid_discount', 'Informe o desconto.');
        await query(db,
          'update public.courier_subscriptions set discount_bps = $2, updated_at = now() where courier_id = $1',
          [courierId, b.discount_bps]);
        notifyBody = b.discount_bps > 0
          ? `Você ganhou ${(b.discount_bps / 100).toLocaleString('pt-BR')}% de desconto na mensalidade.`
          : 'O desconto da sua mensalidade foi removido.';
      } else if (b.action === 'suspend') {
        await query(db,
          `update public.courier_subscriptions set status = 'suspended', suspended_at = now(),
             updated_at = now() where courier_id = $1`, [courierId]);
        await forceCourierOffline(db, courierId);
        notifyTitle = 'Assinatura suspensa';
        notifyBody = 'Sua assinatura foi suspensa. Fale com o suporte.';
      } else if (b.action === 'reactivate') {
        await query(db,
          `update public.courier_subscriptions set suspended_at = null, cancelled_at = null,
             exempt_permanent = false, exempt_until = null,
             status = 'awaiting_payment', updated_at = now() where courier_id = $1`, [courierId]);
        notifyBody = 'Sua assinatura foi reativada.';
      } else if (b.action === 'set_access_level') {
        if (!b.access_level) throw new ApiError(400, 'invalid_access_level', 'Informe o nível: Grátis ou Pro.');
        await query(db,
          'update public.couriers set access_level = $2 where id = $1',
          [courierId, b.access_level]);
        courier.access_level = b.access_level;
        if (b.access_level === 'free') {
          notifyTitle = 'Nível de acesso Grátis';
          notifyBody = 'Seu nível de acesso agora é Grátis: você recebe chamados sem mensalidade.';
        } else {
          const d = deriveSubscription(sub, cfg, new Date(), 'pro');
          if (!d.eligible) {
            await forceCourierOffline(db, courierId);
            notifyTitle = 'Mensalidade vencida';
            notifyBody = SUBSCRIPTION_BLOCK_MESSAGE;
          } else {
            notifyTitle = 'Nível de acesso Pro';
            notifyBody = 'Seu nível de acesso agora é Pro. Sua mensalidade está em dia e você segue recebendo chamados.';
          }
        }
      }

      const afterRow = await one<SubscriptionRow>(db,
        'select * from public.courier_subscriptions where courier_id = $1', [courierId]);
      const after = adminSubView(
        { ...afterRow!, courier_name: '', email: null, approval_status: 'approved', is_online: false,
          balance_cents: 0, access_level: courier.access_level }, cfg);
      // Persiste o status derivado (exceto estados explícitos já gravados).
      if (!['cancelled', 'suspended', 'exempt'].includes(after.status)) {
        await query(db,
          'update public.courier_subscriptions set status = $2, updated_at = now() where courier_id = $1',
          [courierId, after.status]);
      }
      if (notifyBody) {
        await query(db, 'select public.notify_user($1, $2, $3, $4, $5::jsonb)',
          [courierId, `subscription_admin_${b.action}`, notifyTitle, notifyBody,
           JSON.stringify({ reason: b.reason })]);
      }
      await auditMonetization(db, req.user!.id, 'monetization.subscription_action',
        'courier_subscriptions', courierId,
        { action: b.action, access_level: b.access_level ?? null, days: b.days ?? null, discount_bps: b.discount_bps ?? null,
          before, after, reason: b.reason });
      const view = await subscriptionView(db, courierId);
      return { ok: true, action: b.action, subscription: view, item: after };
    });
    return result;
  });

  // ------------------------------------------------- transações/receitas
  async function panelTransactions(db: Db, f: PanelFilters) {
    return query<Record<string, unknown>>(db, `
      select * from (
        select sp.id, sp.created_at, 'subscription' as kind, 'Assinatura' as source,
               sp.method, sp.status, sp.amount_cents, null::bigint as credits_cents,
               null::bigint as fee_cents, sp.courier_id, p.full_name as courier_name,
               null::uuid as merchant_id, null::text as merchant_name,
               null::text as package_name, sp.paid_at, sp.receipt_url,
               'Mensalidade do entregador' as description
          from public.subscription_payments sp
          join public.profiles p on p.id = sp.courier_id
         where sp.created_at >= $1 and sp.created_at < $2
           and $3::text is null and $4::text is null
           and ($5::text is null or sp.courier_id::text = $5)
        union all
        select mr.id, mr.created_at, 'recharge', 'Recarga', mr.method, mr.status,
               mr.total_cents, mr.credits_cents, mr.fee_cents, null, null,
               mr.merchant_id, coalesce(m.trade_name, p2.full_name), mr.package_name,
               mr.credited_at, mr.receipt_url, 'Recarga de créditos do lojista'
          from public.merchant_recharges mr
          join public.merchants m on m.id = mr.merchant_id
          join public.profiles p2 on p2.id = mr.merchant_id
         where mr.created_at >= $1 and mr.created_at < $2 and $5::text is null
           and ($4::text is null or mr.merchant_id::text = $4)
           and ($3::text is null or exists (select 1 from public.merchant_addresses ma
                 where ma.merchant_id = mr.merchant_id and lower(ma.city) = lower($3)))
        union all
        select pc.id, pc.created_at, 'commission', 'Comissão', null, 'confirmed',
               pc.amount_cents, null, null, d.courier_id, pc2.full_name,
               d.merchant_id, m2.trade_name, null, pc.created_at, null,
               'Comissão da entrega ' || d.code
          from public.platform_commissions pc
          join public.deliveries d on d.id = pc.delivery_id
          left join public.profiles pc2 on pc2.id = d.courier_id
          left join public.merchants m2 on m2.id = d.merchant_id
         where pc.created_at >= $1 and pc.created_at < $2 and pc.amount_cents > 0
           and ($4::text is null or d.merchant_id::text = $4)
           and ($5::text is null or d.courier_id::text = $5)
           and ($3::text is null or lower(coalesce(d.dropoff_city, '')) = lower($3)
                or exists (select 1 from public.merchant_addresses ma
                     where ma.merchant_id = d.merchant_id and lower(ma.city) = lower($3)))
        union all
        select po.id, po.created_at, 'payout', 'Repasse', 'pix', po.status,
               po.amount_cents, null, null, po.courier_id, p3.full_name,
               null, null, null, case when po.status = 'done' then po.updated_at end, null,
               'Repasse ao entregador'
          from public.payouts po
          join public.profiles p3 on p3.id = po.courier_id
         where po.created_at >= $1 and po.created_at < $2
           and $3::text is null and $4::text is null
           and ($5::text is null or po.courier_id::text = $5)
        union all
        select rf.id, rf.created_at, 'refund', 'Estorno', null, rf.status,
               -rf.amount_cents, null, null, null, null,
               rf.merchant_id, m3.trade_name, null, null, null, rf.reason
          from public.refunds rf
          left join public.merchants m3 on m3.id = rf.merchant_id
         where rf.created_at >= $1 and rf.created_at < $2 and $5::text is null
           and ($4::text is null or rf.merchant_id::text = $4)
           and ($3::text is null or exists (select 1 from public.merchant_addresses ma
                 where ma.merchant_id = rf.merchant_id and lower(ma.city) = lower($3)))
      ) t order by created_at desc limit 500`,
      [f.from.toISOString(), f.to.toISOString(), f.city, f.merchantId, f.courierId]);
  }

  app.get('/admin/monetization/transactions', admin, async (req) => {
    await requireSuperadmin(req);
    const f = parsePanelFilters(req);
    const items = await tx(req.user!.id, (db) => panelTransactions(db, f));
    return { items, transactions: items, total: items.length };
  });

  app.get('/admin/monetization/revenues', admin, async (req) => {
    await requireSuperadmin(req);
    const f = parsePanelFilters(req);
    const items = await tx(req.user!.id, async (db) => {
      const rows = await query<Record<string, unknown>>(db, `
        select * from (
          select sp.id, coalesce(sp.paid_at, sp.created_at) as created_at,
                 'subscription' as kind, 'Assinatura' as source, sp.status,
                 case when sp.status in ('refunded','chargeback') then -sp.amount_cents
                      else sp.amount_cents end as amount_cents,
                 sp.courier_id, p.full_name as courier_name,
                 null::uuid as merchant_id, null::text as merchant_name,
                 'Mensalidade do entregador' as description
            from public.subscription_payments sp
            join public.profiles p on p.id = sp.courier_id
           where sp.status in ('confirmed','refunded','chargeback')
             and coalesce(sp.paid_at, sp.created_at) >= $1
             and coalesce(sp.paid_at, sp.created_at) < $2
             and $3::text is null and $4::text is null
             and ($5::text is null or sp.courier_id::text = $5)
          union all
          select mr.id, coalesce(mr.credited_at, mr.created_at),
                 'recharge_fee', 'Taxa de recarga', mr.status,
                 case when mr.status in ('refunded','chargeback') then -mr.fee_cents
                      else mr.fee_cents end,
                 null, null, mr.merchant_id, m.trade_name,
                 'Taxa da recarga' || coalesce(' ' || mr.package_name, ' personalizada')
            from public.merchant_recharges mr
            join public.merchants m on m.id = mr.merchant_id
           where mr.status in ('confirmed','refunded','chargeback')
             and coalesce(mr.credited_at, mr.created_at) >= $1
             and coalesce(mr.credited_at, mr.created_at) < $2 and $5::text is null
             and ($4::text is null or mr.merchant_id::text = $4)
             and ($3::text is null or exists (select 1 from public.merchant_addresses ma
                   where ma.merchant_id = mr.merchant_id and lower(ma.city) = lower($3)))
          union all
          select pc.id, pc.created_at, 'commission', 'Comissão', 'confirmed',
                 pc.amount_cents, d.courier_id, p2.full_name,
                 d.merchant_id, m2.trade_name, 'Comissão da entrega ' || d.code
            from public.platform_commissions pc
            join public.deliveries d on d.id = pc.delivery_id
            left join public.profiles p2 on p2.id = d.courier_id
            left join public.merchants m2 on m2.id = d.merchant_id
           where pc.created_at >= $1 and pc.created_at < $2 and pc.amount_cents > 0
             and ($4::text is null or d.merchant_id::text = $4)
             and ($5::text is null or d.courier_id::text = $5)
             and ($3::text is null or lower(coalesce(d.dropoff_city, '')) = lower($3)
                  or exists (select 1 from public.merchant_addresses ma
                       where ma.merchant_id = d.merchant_id and lower(ma.city) = lower($3)))
        ) t order by created_at desc limit 500`,
        [f.from.toISOString(), f.to.toISOString(), f.city, f.merchantId, f.courierId]);
      return rows;
    });
    const total = items.reduce((a, r) => a + num(r.amount_cents), 0);
    return { items, revenues: items, total_cents: total, total: items.length };
  });

  app.get('/admin/monetization/delinquency', admin, async (req) => {
    await requireSuperadmin(req);
    const f = parsePanelFilters(req);
    return tx(req.user!.id, async (db) => {
      const cfg = await getMonetizationConfig(db);
      const now = new Date();
      const items = (await loadAdminSubscriptions(db))
        .filter((r) => !f.courierId || r.courier_id === f.courierId)
        .filter(() => !f.merchantId && !f.city)
        .map((r) => adminSubView(r, cfg))
        .filter((v) => v.status === 'expired' || v.status === 'awaiting_payment')
        .map((v) => ({
          ...v,
          amount_cents: v.amount_due_cents,
          days_overdue: v.next_due_at
            ? Math.max(0, Math.floor((now.getTime() - new Date(v.next_due_at).getTime()) / 86400_000))
            : 0,
        }))
        .sort((a, b) => b.days_overdue - a.days_overdue);
      const total = items.reduce((a, i) => a + i.amount_cents, 0);
      return { items, delinquency: items, total_cents: total, delinquency_cents: total, total: items.length };
    });
  });

  app.get('/admin/monetization/audit', admin, async (req) => {
    await requireSuperadmin(req);
    const { limit, offset } = pagination(req, 100);
    const items = await tx(req.user!.id, async (db) => {
      const versions = await query<Record<string, unknown>>(db, `
        select v.id, v.created_at, 'monetization.config_update' as action, 'monetization_config' as entity,
               v.reason, p.full_name as actor_name,
               jsonb_build_object('before', v.previous_config, 'after', v.config) as changes,
               v.version
          from public.monetization_config_versions v
          left join public.profiles p on p.id = v.actor_id
         order by v.created_at desc limit $1 offset $2`, [limit, offset]);
      const logs = await query<Record<string, unknown>>(db, `
        select a.id, a.created_at, a.action, a.entity, a.entity_id,
               a.data->>'reason' as reason, p.full_name as actor_name,
               jsonb_build_object('before', a.data->'before', 'after', a.data->'after') as changes,
               a.data
          from public.audit_logs a
          left join public.profiles p on p.id = a.actor_id
         where a.action like 'monetization.%'
         order by a.created_at desc limit $1 offset $2`, [limit, offset]);
      return [...versions, ...logs]
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, limit);
    });
    return { items, audit: items, history: items, total: items.length };
  });

  app.get('/admin/monetization/export.csv', admin, async (req, reply) => {
    await requireSuperadmin(req);
    const f = parsePanelFilters(req);
    const items = await tx(req.user!.id, (db) => panelTransactions(db, f));
    const esc = escapeCsvCell; // neutraliza injeção de fórmula (prefixo ')
    const header = ['data', 'tipo', 'fonte', 'status', 'metodo', 'valor_centavos',
      'valor_reais', 'creditos_centavos', 'taxa_centavos', 'entregador', 'lojista',
      'pacote', 'descricao'];
    const lines = items.map((r) => [
      r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      r.kind, r.source, r.status, r.method, r.amount_cents,
      (num(r.amount_cents) / 100).toFixed(2).replace('.', ','),
      r.credits_cents, r.fee_cents, r.courier_name, r.merchant_name,
      r.package_name, r.description,
    ].map(esc).join(';'));
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="go-delivery-monetizacao.csv"')
      .send(`\uFEFF${header.map(esc).join(';')}\n${lines.join('\n')}\n`);
  });
}
