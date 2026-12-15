import { asaas, centsToValue, todayInBrazil } from './asaas';
import { asaasConfigured, asaasEnvironment } from './config';
import { one, query, tx, type Db } from './db';
import { ApiError } from './errors';
import {
  gatewayNotConfiguredError, gatewayReady, getMonetizationConfig,
  testPaymentsEnabled, type MonetizationConfig,
} from './monetization';
import { formatBRL } from './subscription';

/**
 * Recarga de créditos do lojista: sem mensalidade, créditos sem
 * vencimento. Pacotes dinâmicos e valor personalizado com taxa de
 * serviço EMBUTIDA no valor pago (menor nas recargas maiores): o lojista
 * paga X, a taxa é % de X e o saldo recebe X − taxa. Tudo calculado e
 * validado no backend em centavos — o frontend nunca define o valor.
 * Crédito só entra após a confirmação do gateway (webhook idempotente).
 */

export interface RechargePackageView {
  id: string; name: string;
  /** Valor pago pelo lojista (taxa já inclusa). */
  amount_cents: number;
  /** Saldo líquido que entra na carteira (amount − taxa). */
  credits_cents: number; fee_bps: number;
  fee_cents: number; total_cents: number; badge: string | null; sort: number;
  active: boolean;
}

/** Taxa em centavos sobre o valor pago (half-up, como o servidor sempre fez). */
export function feeCentsFor(creditsCents: number, feeBps: number): number {
  return Math.floor((creditsCents * feeBps + 5000) / 10000);
}

export async function merchantFeeOverrideBps(db: Db, merchantId: string): Promise<number | null> {
  const row = await one<{ fee_bps: number }>(db,
    'select fee_bps from public.merchant_fee_overrides where merchant_id = $1', [merchantId]);
  return row ? Number(row.fee_bps) : null;
}

export async function listPackages(
  db: Db, cfg: MonetizationConfig, opts: { includeArchived?: boolean; overrideBps?: number | null } = {},
): Promise<RechargePackageView[]> {
  const rows = await query<Record<string, unknown>>(db,
    `select id, name, credits_cents, fee_bps, badge, sort, active, archived_at
       from public.recharge_packages
      ${opts.includeArchived ? '' : 'where active and archived_at is null'}
      order by sort, credits_cents`);
  return rows.map((r) => {
    // credits_cents do pacote = valor pago pelo lojista (taxa embutida).
    const amount = Number(r.credits_cents);
    const bps = !cfg.recharge_fee_enabled ? 0
      : opts.overrideBps != null ? opts.overrideBps : Number(r.fee_bps);
    const fee = feeCentsFor(amount, bps);
    return {
      id: String(r.id), name: String(r.name), amount_cents: amount,
      credits_cents: amount - fee,
      fee_bps: bps, fee_cents: fee, total_cents: amount,
      badge: (r.badge as string | null) ?? null, sort: Number(r.sort),
      active: r.active === true && !r.archived_at,
    };
  });
}

export async function listTiers(db: Db) {
  const rows = await query<Record<string, unknown>>(db,
    'select min_cents, max_cents, fee_bps from public.recharge_tiers order by sort, min_cents');
  return rows.map((r) => ({
    min_cents: Number(r.min_cents),
    max_cents: r.max_cents == null ? null : Number(r.max_cents),
    fee_bps: Number(r.fee_bps),
  }));
}

/** Visão pública/lojista da recarga (contrato), com taxa especial se houver. */
export async function rechargeOptionsView(db: Db, merchantId?: string) {
  const cfg = await getMonetizationConfig(db);
  const overrideBps = merchantId ? await merchantFeeOverrideBps(db, merchantId) : null;
  const pricing = await one<{ base_fare_cents: number }>(db,
    'select base_fare_cents from public.pricing_settings where active order by created_at desc limit 1')
    .catch(() => null);
  return {
    fee_enabled: cfg.recharge_fee_enabled,
    fee_embedded: true,
    base_fare_cents: pricing ? Number(pricing.base_fare_cents) : 800,
    custom_min_cents: cfg.custom_min_cents,
    custom_max_cents: cfg.custom_max_cents ?? 100_000_000,
    custom_max_unlimited: cfg.custom_max_cents == null,
    special_fee_bps: overrideBps,
    packages: await listPackages(db, cfg, { overrideBps }),
    tiers: await listTiers(db),
  };
}

export interface RechargeQuote {
  /** Valor pago pelo lojista (taxa inclusa) = total_cents. */
  amount_cents: number;
  /** Saldo líquido creditado (amount − taxa). */
  credits_cents: number; fee_bps: number; fee_cents: number;
  discount_cents: number; total_cents: number;
  package_id: string | null; package_name: string | null; coupon_code: string | null;
}

/**
 * Cotação autoritativa da recarga: pacote ou personalizada (faixas,
 * mínimo/máximo), taxa especial do lojista e cupom (toggle) por cima.
 */
export async function quoteRecharge(
  db: Db, merchantId: string,
  input: { package_id?: string; amount_cents?: number; credits_cents?: number; coupon_code?: string },
): Promise<RechargeQuote> {
  const cfg = await getMonetizationConfig(db);
  const overrideBps = await merchantFeeOverrideBps(db, merchantId);
  // amount = valor pago (taxa embutida); credits_cents é alias legado do mesmo valor.
  let amount: number;
  let feeBps: number;
  let packageId: string | null = null;
  let packageName: string | null = null;

  if (input.package_id) {
    const pkg = await one<Record<string, unknown>>(db,
      `select id, name, credits_cents, fee_bps from public.recharge_packages
        where id = $1 and active and archived_at is null`, [input.package_id]);
    if (!pkg) throw new ApiError(404, 'package_not_found', 'Pacote de recarga não encontrado.');
    amount = Number(pkg.credits_cents);
    feeBps = overrideBps ?? Number(pkg.fee_bps);
    packageId = String(pkg.id);
    packageName = String(pkg.name);
  } else if (input.amount_cents != null || input.credits_cents != null) {
    amount = (input.amount_cents ?? input.credits_cents)!;
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new ApiError(400, 'invalid_amount', 'Informe um valor de recarga válido.');
    }
    if (amount < cfg.custom_min_cents) {
      throw new ApiError(422, 'recharge_below_minimum',
        `A recarga personalizada mínima é de ${formatBRL(cfg.custom_min_cents)}.`);
    }
    if (cfg.custom_max_cents != null && amount > cfg.custom_max_cents) {
      throw new ApiError(422, 'recharge_above_maximum',
        `A recarga personalizada máxima é de ${formatBRL(cfg.custom_max_cents)}.`);
    }
    if (overrideBps != null) {
      feeBps = overrideBps;
    } else {
      const tiers = await listTiers(db);
      const tier = tiers.find((t) => amount >= t.min_cents && (t.max_cents == null || amount <= t.max_cents));
      if (!tier) {
        throw new ApiError(422, 'recharge_tier_not_found',
          'Não há faixa de taxa para esse valor. Escolha um pacote ou outro valor.');
      }
      feeBps = tier.fee_bps;
    }
  } else {
    throw new ApiError(400, 'invalid_body', 'Escolha um pacote ou informe o valor da recarga.');
  }

  if (!cfg.recharge_fee_enabled) feeBps = 0;
  let fee = feeCentsFor(amount, feeBps);
  let discount = 0;
  let couponCode: string | null = null;
  if (input.coupon_code) {
    if (!cfg.coupons_enabled) {
      throw new ApiError(422, 'coupons_disabled', 'Cupons não estão ativos no momento.');
    }
    const code = input.coupon_code.trim().toUpperCase();
    const coupon = await one<Record<string, unknown>>(db,
      `select * from public.monetization_coupons where upper(code) = $1 and active
         and (expires_at is null or expires_at > now())
         and (max_uses is null or used_count < max_uses)`, [code]);
    if (!coupon) throw new ApiError(422, 'coupon_invalid', 'Cupom inválido ou expirado.');
    discount = Math.floor((fee * Number(coupon.discount_bps)) / 10000);
    fee -= discount;
    couponCode = code;
  }
  return {
    amount_cents: amount, credits_cents: amount - fee, fee_bps: feeBps, fee_cents: fee,
    discount_cents: discount, total_cents: amount,
    package_id: packageId, package_name: packageName, coupon_code: couponCode,
  };
}

export interface PreparedRecharge {
  recharge_id: string;
  quote: RechargeQuote;
  method: 'pix' | 'credit_card';
  merchant: { trade_name: string; cnpj: string | null; asaas_customer_id: string | null };
  profile: { full_name: string; cpf: string | null; email: string | null; phone: string | null };
  existing?: Record<string, unknown>;
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export async function prepareRecharge(
  db: Db, merchantId: string, method: 'pix' | 'credit_card',
  input: { package_id?: string; amount_cents?: number; credits_cents?: number; coupon_code?: string },
  opts: { idempotencyKey?: string | null } = {},
): Promise<PreparedRecharge> {
  const merchant = await one<{ trade_name: string; cnpj: string | null; asaas_customer_id: string | null }>(db,
    'select trade_name, cnpj, asaas_customer_id from public.merchants where id = $1', [merchantId]);
  if (!merchant) throw new ApiError(404, 'not_found', 'Lojista não encontrado.');
  const profile = await one<{ full_name: string; cpf: string | null; email: string | null; phone: string | null }>(db,
    'select full_name, cpf, email, phone from public.profiles where id = $1', [merchantId]);
  const idem = opts.idempotencyKey
    ? `recharge:${merchantId}:${opts.idempotencyKey}` : `recharge:${merchantId}:${randomSuffix()}`;
  const existing = await one<Record<string, unknown>>(db,
    'select * from public.merchant_recharges where idempotency_key = $1', [idem]);
  if (existing) {
    return {
      recharge_id: String(existing.id), method, merchant, profile: profile!,
      quote: {
        amount_cents: Number(existing.total_cents),
        credits_cents: Number(existing.credits_cents), fee_bps: Number(existing.fee_bps),
        fee_cents: Number(existing.fee_cents), discount_cents: Number(existing.discount_cents ?? 0),
        total_cents: Number(existing.total_cents),
        package_id: (existing.package_id as string | null) ?? null,
        package_name: (existing.package_name as string | null) ?? null,
        coupon_code: (existing.coupon_code as string | null) ?? null,
      },
      existing,
    };
  }
  const quote = await quoteRecharge(db, merchantId, input);
  // Reserva o uso do cupom já na criação (atômico): sem isso, N recargas
  // pendentes com o mesmo cupom de uso único passariam na cotação e todas
  // confirmariam com desconto, estourando o max_uses. A reserva é liberada
  // em failRecharge/refundRecharge; confirmação não conta de novo.
  if (quote.coupon_code) {
    const reserved = await one(db,
      `update public.monetization_coupons
          set used_count = used_count + 1, updated_at = now()
        where upper(code) = upper($1) and active
          and (expires_at is null or expires_at > now())
          and (max_uses is null or used_count < max_uses)
        returning id`, [quote.coupon_code]);
    if (!reserved) throw new ApiError(422, 'coupon_invalid', 'Cupom inválido ou expirado.');
  }
  const testMode = testPaymentsEnabled() && !asaasConfigured();
  const row = await one<{ id: string }>(db,
    `insert into public.merchant_recharges(
       merchant_id, package_id, package_name, credits_cents, fee_bps, fee_cents,
       discount_cents, coupon_code, total_cents, method, status, provider, environment,
       idempotency_key, metadata)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12,$13,$14::jsonb) returning id`,
    [merchantId, quote.package_id, quote.package_name, quote.credits_cents, quote.fee_bps,
     quote.fee_cents, quote.discount_cents, quote.coupon_code, quote.total_cents, method,
     testMode ? 'test' : 'asaas', testMode ? 'test' : asaasEnvironment(), idem,
     JSON.stringify(quote.coupon_code ? { coupon_reserved: true } : {})]);
  return { recharge_id: row!.id, quote, method, merchant, profile: profile! };
}

/** Cria a cobrança no gateway (ou pendência de teste). 503 honesto sem gateway. */
export async function createRechargeCharge(
  merchantId: string, prepared: PreparedRecharge,
): Promise<{ pix_qr_code?: string; pix_copy_paste?: string; invoice_url?: string; provider_payment_id: string }> {
  if (!gatewayReady()) throw gatewayNotConfiguredError();
  if (testPaymentsEnabled() && !asaasConfigured()) {
    const providerId = `test_rec_${prepared.recharge_id}`;
    const copyPaste = `TESTE-GO-RECARGA-${prepared.recharge_id}`;
    const invoiceUrl = `https://teste.local/recarga/${prepared.recharge_id}`;
    await tx(null, (db) => query(db,
      `update public.merchant_recharges set provider_payment_id = $2, pix_copy_paste = $3,
         invoice_url = $4, updated_at = now() where id = $1`,
      [prepared.recharge_id, providerId, copyPaste, invoiceUrl]));
    return { pix_copy_paste: copyPaste, invoice_url: invoiceUrl, provider_payment_id: providerId };
  }
  let customerId = prepared.merchant.asaas_customer_id;
  if (!customerId) {
    const created = await asaas<{ id: string }>('/customers', {
      method: 'POST',
      body: {
        name: prepared.merchant.trade_name ?? prepared.profile.full_name,
        cpfCnpj: prepared.merchant.cnpj ?? prepared.profile.cpf,
        email: prepared.profile.email,
        mobilePhone: prepared.profile.phone,
        externalReference: merchantId,
        notificationDisabled: true,
      },
    });
    customerId = created.id;
    await tx(null, (db) => query(db,
      'update public.merchants set asaas_customer_id = $2 where id = $1', [merchantId, customerId]));
  }
  const charge = await asaas<{ id: string; invoiceUrl?: string }>('/payments', {
    method: 'POST',
    body: {
      customer: customerId,
      billingType: prepared.method === 'pix' ? 'PIX' : 'CREDIT_CARD',
      value: centsToValue(prepared.quote.total_cents),
      dueDate: todayInBrazil(),
      description: `GO Delivery — recarga de créditos ${formatBRL(prepared.quote.amount_cents)} (taxa inclusa)`,
      externalReference: `recharge:${prepared.recharge_id}`,
    },
  });
  let pix: { encodedImage?: string; payload?: string } = {};
  if (prepared.method === 'pix') pix = await asaas(`/payments/${charge.id}/pixQrCode`);
  await tx(null, (db) => query(db,
    `update public.merchant_recharges set provider_payment_id = $2, pix_qr_code = $3,
       pix_copy_paste = $4, invoice_url = $5, updated_at = now() where id = $1`,
    [prepared.recharge_id, charge.id, pix.encodedImage ?? null, pix.payload ?? null,
     charge.invoiceUrl ?? null]));
  return {
    pix_qr_code: pix.encodedImage, pix_copy_paste: pix.payload,
    invoice_url: charge.invoiceUrl, provider_payment_id: charge.id,
  };
}

/**
 * Confirma a recarga e credita os créditos (uma única vez). Registra
 * tarifa do gateway e receita líquida da taxa de serviço.
 */
export async function confirmRecharge(
  db: Db, rechargeId: string,
  info: { receiptUrl?: string | null; txid?: string | null; gatewayFeeCents?: number | null } = {},
): Promise<{ duplicate: boolean; merchant_id: string }> {
  const rec = await one<Record<string, unknown>>(db,
    'select * from public.merchant_recharges where id = $1 for update', [rechargeId]);
  if (!rec) throw new ApiError(404, 'not_found', 'Recarga não encontrada.');
  const merchantId = String(rec.merchant_id);
  if (rec.status === 'confirmed' || rec.status === 'refunded' || rec.status === 'chargeback') {
    return { duplicate: true, merchant_id: merchantId };
  }
  const credits = Number(rec.credits_cents);
  const fee = Number(rec.fee_cents);
  const gatewayFee = Math.max(0, Math.round(info.gatewayFeeCents ?? Number(rec.gateway_fee_cents ?? 0)));
  await query(db,
    `insert into public.merchant_credit_wallets(merchant_id) values ($1)
     on conflict (merchant_id) do nothing`, [merchantId]);
  const wallet = await one<{ balance_cents: number }>(db,
    'select balance_cents from public.merchant_credit_wallets where merchant_id = $1 for update',
    [merchantId]);
  const after = Number(wallet?.balance_cents ?? 0) + credits;
  await query(db,
    'update public.merchant_credit_wallets set balance_cents = $2, updated_at = now() where merchant_id = $1',
    [merchantId, after]);
  await query(db,
    `insert into public.merchant_credit_transactions(
       merchant_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
     values ($1, 'recharge', $2, $3, $4, $5) on conflict (idempotency_key) do nothing`,
    [merchantId, credits, after,
     `Recarga de créditos${rec.package_name ? ` (${rec.package_name})` : ''}`,
     `recharge-credit:${rechargeId}`]);
  await query(db,
    `update public.merchant_recharges set status = 'confirmed', credited_at = now(),
       receipt_url = coalesce($2, receipt_url), txid = coalesce($3, txid),
       gateway_fee_cents = $4, net_revenue_cents = $5, failure_reason = null, updated_at = now()
     where id = $1`,
    [rechargeId, info.receiptUrl ?? null, info.txid ?? null, gatewayFee, fee - gatewayFee]);
  if (fee > 0) {
    await query(db,
      `insert into public.financial_transactions(
         merchant_id, kind, amount_cents, idempotency_key, description, metadata)
       values ($1, 'recharge_fee', $2, $3, 'Taxa de serviço da recarga de créditos', $4::jsonb)
       on conflict (idempotency_key) do nothing`,
      [merchantId, fee, `recharge-fee:${rechargeId}`,
       JSON.stringify({ recharge_id: rechargeId, fee_bps: Number(rec.fee_bps) })]);
  }
  // Uso do cupom já reservado na criação (prepareRecharge). Recargas
  // pendentes anteriores a essa reserva (sem a marca) contam aqui, uma vez.
  const couponReserved = (rec.metadata as { coupon_reserved?: boolean } | null)?.coupon_reserved === true;
  if (rec.coupon_code && !couponReserved) {
    await query(db,
      'update public.monetization_coupons set used_count = used_count + 1, updated_at = now() where upper(code) = upper($1)',
      [rec.coupon_code]);
  }
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [merchantId, 'recharge_confirmed', 'Recarga confirmada',
     `${formatBRL(credits)} em créditos foram adicionados ao seu saldo.`,
     JSON.stringify({ recharge_id: rechargeId }), `recharge:confirmed:${rechargeId}`]);
  return { duplicate: false, merchant_id: merchantId };
}

/** Libera a reserva do cupom feita na criação (só com a marca). */
async function releaseCouponReservation(
  db: Db, couponCode: unknown, metadata: unknown,
): Promise<void> {
  const reserved = (metadata as { coupon_reserved?: boolean } | null)?.coupon_reserved === true;
  if (!couponCode || !reserved) return;
  await query(db,
    `update public.monetization_coupons
        set used_count = greatest(used_count - 1, 0), updated_at = now()
      where upper(code) = upper($1)`, [couponCode]);
}

export async function failRecharge(
  db: Db, rechargeId: string, status: 'failed' | 'expired', reason: string,
): Promise<void> {
  const row = await one<Record<string, unknown>>(db,
    `update public.merchant_recharges set status = $2, failure_reason = $3, updated_at = now()
      where id = $1 and status = 'pending'
      returning coupon_code, metadata`, [rechargeId, status, reason]);
  if (row) await releaseCouponReservation(db, row.coupon_code, row.metadata);
}

/**
 * Estorno/chargeback de recarga confirmada: retira os créditos (saldo
 * pode ficar negativo = dívida visível) e reverte a receita da taxa.
 */
export async function refundRecharge(
  db: Db, rechargeId: string, kind: 'refunded' | 'chargeback',
): Promise<void> {
  const rec = await one<Record<string, unknown>>(db,
    'select * from public.merchant_recharges where id = $1 for update', [rechargeId]);
  if (!rec || rec.status === kind) return;
  const wasConfirmed = rec.status === 'confirmed';
  const prevStatus = String(rec.status);
  await query(db,
    `update public.merchant_recharges set status = $2, refunded_at = now(), updated_at = now()
      where id = $1`, [rechargeId, kind]);
  // Estorno/chargeback devolve o uso do cupom (uma vez: só na saída de
  // pending/confirmed; refunded -> chargeback não libera de novo).
  if (prevStatus === 'pending' || prevStatus === 'confirmed') {
    await releaseCouponReservation(db, rec.coupon_code, rec.metadata);
  }
  if (!wasConfirmed) return;
  const merchantId = String(rec.merchant_id);
  const credits = Number(rec.credits_cents);
  const fee = Number(rec.fee_cents);
  await query(db,
    `insert into public.merchant_credit_wallets(merchant_id) values ($1)
     on conflict (merchant_id) do nothing`, [merchantId]);
  const wallet = await one<{ balance_cents: number }>(db,
    'select balance_cents from public.merchant_credit_wallets where merchant_id = $1 for update',
    [merchantId]);
  const after = Number(wallet?.balance_cents ?? 0) - credits;
  await query(db,
    'update public.merchant_credit_wallets set balance_cents = $2, updated_at = now() where merchant_id = $1',
    [merchantId, after]);
  await query(db,
    `insert into public.merchant_credit_transactions(
       merchant_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
     values ($1, $2, $3, $4, $5, $6) on conflict (idempotency_key) do nothing`,
    [merchantId, kind === 'chargeback' ? 'recharge_chargeback' : 'recharge_refund',
     -credits, after,
     kind === 'chargeback' ? 'Chargeback da recarga — créditos retirados' : 'Estorno da recarga — créditos retirados',
     `recharge-refund:${rechargeId}`]);
  if (fee > 0) {
    await query(db,
      `insert into public.financial_transactions(
         merchant_id, kind, amount_cents, idempotency_key, description, metadata)
       values ($1, 'recharge_refund', $2, $3, 'Estorno da taxa de serviço da recarga', $4::jsonb)
       on conflict (idempotency_key) do nothing`,
      [merchantId, fee, `recharge-fee-refund:${rechargeId}`,
       JSON.stringify({ recharge_id: rechargeId })]);
  }
}
