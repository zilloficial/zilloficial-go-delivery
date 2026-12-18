import { config, infinitepayConfigured } from './config';
import { one, query, tx, type Db } from './db';
import { ApiError } from './errors';
import { safeReceiptUrl } from './receipt';
import {
  captureMethodToMethod, createInfinitePayLink, infinitepayWebhookUrl,
} from './infinitepay';
import {
  assertCanCharge, gatewayNotConfiguredError, getMonetizationConfig,
  infinitepayEnabledFor, type MonetizationConfig,
} from './monetization';
import { formatBRL } from './subscription';
import { rechargeOffset } from './negativeCap';
import { createWooviCharge } from './woovi';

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
    // Gateway selecionado pelo Admin manda na tela: texto e checkout
    // acompanham o provedor (nunca menciona o outro).
    provider: cfg.recharge_provider,
    infinitepay: cfg.recharge_provider === 'infinitepay' ? {
      configured: infinitepayConfigured(),
      enabled: infinitepayEnabledFor(cfg, 'recharge'),
    } : null,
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
    const priorUse = await one(db,
      `select 1 as ok from public.merchant_recharges r
         join public.merchants m on m.id = r.merchant_id
         join public.merchants me on me.id = $2
        where upper(r.coupon_code) = $1 and r.discount_cents > 0
          and r.status in ('pending','confirmed')
          and (r.merchant_id = $2 or (me.cnpj is not null and m.cnpj = me.cnpj))
        limit 1`, [code, merchantId]);
    if (priorUse) throw new ApiError(422, 'coupon_invalid', 'Cupom inválido ou já utilizado.');
    const approved = await one(db,
      "select 1 as ok from public.merchants where id = $1 and public.merchant_approved_or_test(id)", [merchantId]);
    if (!approved) throw new ApiError(422, 'coupon_invalid', 'Cupom disponível após aprovação do cadastro.');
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
  /** Quem cobra: InfinitePay (produção) ou modo de teste local. */
  provider: 'infinitepay' | 'test' | string;
  merchant: { trade_name: string; legal_name?: string | null; cnpj: string | null; business_phone: string | null; asaas_customer_id: string | null };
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
  const merchant = await one<{ trade_name: string; legal_name: string | null; cnpj: string | null; business_phone: string | null; asaas_customer_id: string | null }>(db,
    'select trade_name, legal_name, cnpj, business_phone, asaas_customer_id from public.merchants where id = $1', [merchantId]);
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
      provider: String(existing.provider ?? 'asaas'),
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
  // Provedor decidido antes de reservar cupom/criar a pendência: sem
  // InfinitePay configurada (503) ou desligada pelo Admin (409), nenhuma
  // cobrança nasce — e nunca cai para outro gateway. Link já gerado
  // (existing, acima) continua valendo mesmo com o toggle desligado.
  const cfg = await getMonetizationConfig(db);
  const provider = assertCanCharge(cfg, 'recharge');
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
  const row = await one<{ id: string }>(db,
    `insert into public.merchant_recharges(
       merchant_id, package_id, package_name, credits_cents, fee_bps, fee_cents,
       discount_cents, coupon_code, total_cents, method, status, provider, environment,
       idempotency_key, metadata)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11,$12,$13,$14::jsonb)
     on conflict (idempotency_key) do nothing returning id`,
    [merchantId, quote.package_id, quote.package_name, quote.credits_cents, quote.fee_bps,
     quote.fee_cents, quote.discount_cents, quote.coupon_code, quote.total_cents, method,
     provider, provider === 'test' ? 'test' : 'production', idem,
     JSON.stringify(quote.coupon_code ? { coupon_reserved: true } : {})]);
  if (!row) {
    // Corrida com a mesma chave: devolve a existente e libera a reserva
    // de cupom desta tentativa (retry idempotente, sem erro nem uso dobrado).
    if (quote.coupon_code) {
      await query(db,
        `update public.monetization_coupons
            set used_count = greatest(used_count - 1, 0), updated_at = now()
          where upper(code) = upper($1)`, [quote.coupon_code]);
    }
    const raced = await one<Record<string, unknown>>(db,
      'select * from public.merchant_recharges where idempotency_key = $1', [idem]);
    return {
      recharge_id: String(raced!.id), method, merchant, profile: profile!,
      provider: String(raced!.provider ?? provider),
      quote: {
        amount_cents: Number(raced!.total_cents), credits_cents: Number(raced!.credits_cents),
        fee_bps: Number(raced!.fee_bps), fee_cents: Number(raced!.fee_cents),
        discount_cents: Number(raced!.discount_cents ?? 0), total_cents: Number(raced!.total_cents),
        package_id: (raced!.package_id as string | null) ?? null,
        package_name: (raced!.package_name as string | null) ?? null,
        coupon_code: (raced!.coupon_code as string | null) ?? null,
      },
      existing: raced!,
    };
  }
  return { recharge_id: row.id, quote, method, merchant, profile: profile!, provider };
}

export interface RechargeCharge {
  provider: string;
  checkout_url?: string;
  invoice_url?: string;
  expires_at?: string | null;
  pix_qr_code?: string;
  pix_copy_paste?: string;
  provider_payment_id: string;
}

/** Comprador da recarga = responsável da loja (código vai para ele). */
export function rechargeCheckoutCustomer(prepared: PreparedRecharge) {
  // Documento cadastrado: CNPJ da loja quando existe (nome = razão
  // social/fantasia), senão o CPF do responsável. Sem cadastro, vazio.
  const hasCnpj = Boolean(prepared.merchant.cnpj?.replace(/\D/g, ''));
  return {
    name: hasCnpj
      ? (prepared.merchant.legal_name || prepared.merchant.trade_name)
      : (prepared.profile.full_name || prepared.merchant.trade_name),
    email: prepared.profile.email,
    phone: prepared.profile.phone ?? prepared.merchant.business_phone,
    tax_id: prepared.merchant.cnpj ?? prepared.profile.cpf,
  };
}

/**
 * Cria a cobrança: link InfinitePay (Pix e cartão no checkout dela; o
 * method do body é compatibilidade — o método real é gravado na
 * confirmação) ou pendência do modo de teste local. O checkout_url é
 * salvo no registro ANTES de responder (a API não consulta link por
 * order_nsu). order_nsu = id da recarga.
 */
export async function createRechargeCharge(
  merchantId: string, prepared: PreparedRecharge,
  opts: { publicBaseUrl?: string } = {},
): Promise<RechargeCharge> {
  void merchantId;
  if (prepared.provider === 'test') {
    const providerId = `test_rec_${prepared.recharge_id}`;
    const copyPaste = `TESTE-GO-RECARGA-${prepared.recharge_id}`;
    const invoiceUrl = `https://teste.local/recarga/${prepared.recharge_id}`;
    await tx(null, (db) => query(db,
      `update public.merchant_recharges set provider_payment_id = $2, pix_copy_paste = $3,
         invoice_url = $4, checkout_url = $4, updated_at = now() where id = $1`,
      [prepared.recharge_id, providerId, copyPaste, invoiceUrl]));
    return {
      provider: 'test', checkout_url: invoiceUrl, invoice_url: invoiceUrl,
      expires_at: null, pix_copy_paste: copyPaste, provider_payment_id: providerId,
    };
  }
  if (prepared.provider === 'woovi') {
    // Mesma tela do lojista, provedor por trás: cobrança Pix Woovi com
    // QR/copia-e-cola. correlationID = id da recarga (idempotência).
    const customer = rechargeCheckoutCustomer(prepared);
    const charge = await createWooviCharge({
      correlationId: prepared.recharge_id,
      amountCents: prepared.quote.total_cents,
      comment: 'GO Delivery - créditos',
      expiresInSeconds: 3600,
      customer: {
        name: customer.name, taxId: customer.tax_id,
        email: customer.email, phone: customer.phone,
      },
    });
    await tx(null, (db) => query(db,
      `update public.merchant_recharges
          set provider_payment_id = $2, pix_copy_paste = $3, pix_qr_code = $4,
              checkout_url = $5, invoice_url = $5, expires_at = $6, updated_at = now()
        where id = $1`,
      [prepared.recharge_id, charge.correlation_id, charge.br_code,
       charge.qr_code_image, charge.payment_link_url, charge.expires_at]));
    return {
      provider: 'woovi', checkout_url: charge.payment_link_url ?? undefined,
      invoice_url: charge.payment_link_url ?? undefined,
      expires_at: charge.expires_at,
      pix_qr_code: charge.qr_code_image ?? undefined,
      pix_copy_paste: charge.br_code ?? undefined,
      provider_payment_id: charge.correlation_id,
    };
  }
  if (prepared.provider !== 'infinitepay') throw gatewayNotConfiguredError();
  const link = await createInfinitePayLink({
    orderNsu: prepared.recharge_id,
    amountCents: prepared.quote.total_cents,
    description: 'GO Delivery - créditos',
    redirectUrl: `${config.publicAppUrl}/lojista/financeiro`,
    webhookUrl: infinitepayWebhookUrl(opts.publicBaseUrl),
    customer: rechargeCheckoutCustomer(prepared),
  });
  await tx(null, (db) => query(db,
    `update public.merchant_recharges set checkout_url = $2, invoice_url = $2,
       expires_at = $3, updated_at = now() where id = $1`,
    [prepared.recharge_id, link.checkout_url, link.expires_at]));
  return {
    provider: 'infinitepay', checkout_url: link.checkout_url,
    invoice_url: link.checkout_url, expires_at: link.expires_at,
    provider_payment_id: prepared.recharge_id,
  };
}

/**
 * Confirma a recarga e credita os créditos (uma única vez). Registra
 * tarifa do gateway e receita líquida da taxa de serviço.
 */
export interface ConfirmChargeInfo {
  receiptUrl?: string | null;
  txid?: string | null;
  gatewayFeeCents?: number | null;
  captureMethod?: string | null;
  paidAmountCents?: number | null;
  transactionNsu?: string | null;
  invoiceSlug?: string | null;
}

export async function confirmRecharge(
  db: Db, rechargeId: string,
  info: ConfirmChargeInfo = {},
): Promise<{ duplicate: boolean; merchant_id: string }> {
  const rec = await one<Record<string, unknown>>(db,
    'select * from public.merchant_recharges where id = $1 for update', [rechargeId]);
  if (!rec) throw new ApiError(404, 'not_found', 'Recarga não encontrada.');
  const merchantId = String(rec.merchant_id);
  const prevStatus = String(rec.status);
  if (prevStatus === 'confirmed' || prevStatus === 'refunded' || prevStatus === 'chargeback') {
    // Repetido não credita de novo; só completa dados do provedor que
    // ainda faltam (ex.: webhook traz o recibo depois do retorno).
    if (prevStatus === 'confirmed') {
      await query(db,
        `update public.merchant_recharges set
           capture_method = coalesce(capture_method, $2),
           paid_amount_cents = coalesce(paid_amount_cents, $3),
           provider_transaction_nsu = coalesce(provider_transaction_nsu, $4),
           provider_invoice_slug = coalesce(provider_invoice_slug, $5),
           receipt_url = coalesce(receipt_url, $6),
           method = coalesce($7, method), updated_at = now()
         where id = $1`,
        [rechargeId, info.captureMethod ?? null, info.paidAmountCents ?? null,
         info.transactionNsu ?? null, info.invoiceSlug ?? null,
         safeReceiptUrl(info.receiptUrl), captureMethodToMethod(info.captureMethod)]);
    }
    return { duplicate: true, merchant_id: merchantId };
  }
  let credits = Number(rec.credits_cents);
  let fee = Number(rec.fee_cents);
  let discount = Number(rec.discount_cents ?? 0);
  // Cupom cuja reserva foi liberada (link cancelado/expirado pago depois):
  // só honra o desconto se ainda houver uso, reservando atomicamente.
  // Sem uso, credita sem desconto (créditos menores, taxa cheia).
  const couponReservedEarly = (rec.metadata as { coupon_reserved?: boolean } | null)?.coupon_reserved === true;
  const couponReleasedEarly = ['failed', 'expired', 'cancelled'].includes(prevStatus);
  if (rec.coupon_code && (!couponReservedEarly || couponReleasedEarly) && discount > 0) {
    const reserved = await one(db,
      `update public.monetization_coupons
          set used_count = used_count + 1, updated_at = now()
        where upper(code) = upper($1) and active
          and (expires_at is null or expires_at > now())
          and (max_uses is null or used_count < max_uses)
        returning id`, [rec.coupon_code]);
    if (!reserved) {
      credits = Math.max(0, credits - discount);
      fee += discount;
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values (null, 'recharge.coupon_not_honored', 'merchant_recharges', $1, $2::jsonb)`,
        [rechargeId, JSON.stringify({ coupon_code: rec.coupon_code, discount_cents: discount })]);
      discount = 0;
    }
  }
  const gatewayFee = Math.max(0, Math.round(info.gatewayFeeCents ?? Number(rec.gateway_fee_cents ?? 0)));
  await query(db,
    `insert into public.merchant_credit_wallets(merchant_id) values ($1)
     on conflict (merchant_id) do nothing`, [merchantId]);
  const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
    'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1 for update',
    [merchantId]);
  // Saldo negativo é descontado automaticamente da recarga: os
  // créditos abatem o negativo primeiro (ex.: -R$ 8,00 + R$ 45,00 em
  // créditos = saldo final de R$ 37,00), com o abatimento explícito
  // na descrição do extrato e na notificação.
  const offset = rechargeOffset({
    balanceCents: Number(wallet?.balance_cents ?? 0),
    reservedCents: Number(wallet?.reserved_cents ?? 0),
    creditsCents: credits,
  });
  const after = offset.balanceAfterCents;
  await query(db,
    'update public.merchant_credit_wallets set balance_cents = $2, updated_at = now() where merchant_id = $1',
    [merchantId, after]);
  await query(db,
    `insert into public.merchant_credit_transactions(
       merchant_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
     values ($1, 'recharge', $2, $3, $4, $5) on conflict (idempotency_key) do nothing`,
    [merchantId, credits, after,
     `Recarga de créditos${rec.package_name ? ` (${rec.package_name})` : ''}`
       + (offset.offsetCents > 0
         ? ` — +${formatBRL(credits)} abateu ${formatBRL(offset.offsetCents)} do saldo negativo; saldo final ${formatBRL(offset.availableAfterCents)}`
         : ''),
     `recharge-credit:${rechargeId}`]);
  await query(db,
    `update public.merchant_recharges set status = 'confirmed', credited_at = now(),
       credits_cents = $11, fee_cents = $12, discount_cents = $13,
       receipt_url = coalesce($2, receipt_url), txid = coalesce($3, txid),
       gateway_fee_cents = $4, net_revenue_cents = $5, failure_reason = null,
       capture_method = coalesce($6, capture_method),
       paid_amount_cents = coalesce($7, paid_amount_cents),
       provider_transaction_nsu = coalesce($8, provider_transaction_nsu),
       provider_invoice_slug = coalesce($9, provider_invoice_slug),
       method = coalesce($10, method), updated_at = now()
     where id = $1`,
    [rechargeId, safeReceiptUrl(info.receiptUrl), info.txid ?? null, gatewayFee, fee - gatewayFee,
     info.captureMethod ?? null, info.paidAmountCents ?? null,
     info.transactionNsu ?? null, info.invoiceSlug ?? null,
     captureMethodToMethod(info.captureMethod), credits, fee, discount]);
  if (fee > 0) {
    await query(db,
      `insert into public.financial_transactions(
         merchant_id, kind, amount_cents, idempotency_key, description, metadata)
       values ($1, 'recharge_fee', $2, $3, 'Taxa de serviço da recarga de créditos', $4::jsonb)
       on conflict (idempotency_key) do nothing`,
      [merchantId, fee, `recharge-fee:${rechargeId}`,
       JSON.stringify({ recharge_id: rechargeId, fee_bps: Number(rec.fee_bps) })]);
  }
  // Uso do cupom: reservado na criação ou re-reservado acima (com teto).
  await query(db,
    'select public.notify_user_dedup($1, $2, $3, $4, $5::jsonb, $6)',
    [merchantId, 'recharge_confirmed', 'Recarga confirmada',
     offset.offsetCents > 0
       ? `${formatBRL(credits)} em créditos entraram, abateram ${formatBRL(offset.offsetCents)} do seu saldo negativo e seu saldo final é ${formatBRL(offset.availableAfterCents)}.`
       : `${formatBRL(credits)} em créditos foram adicionados ao seu saldo.`,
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
 * Cancela a cobrança de recarga que está aguardando pagamento (pedido do
 * dono: não esperar o link expirar). Só o lojista dono, só se ainda
 * pendente. Cancelar NÃO apaga pagamento: se o Pix/cartão for pago depois
 * (link ainda válido), confirmRecharge credita normalmente a partir de
 * 'cancelled' e a auditoria registra paid_after_expiry. Já paga não
 * cancela aqui — estorno é pelo app InfinitePay.
 */
export async function cancelRecharge(
  db: Db, rechargeId: string, merchantId: string,
): Promise<{ status: string; already_cancelled: boolean }> {
  const rec = await one<Record<string, unknown>>(db,
    `select * from public.merchant_recharges
      where id = $1 and merchant_id = $2 for update`, [rechargeId, merchantId]);
  if (!rec) throw new ApiError(404, 'not_found', 'Recarga não encontrada.');
  const status = String(rec.status);
  if (status === 'cancelled') return { status, already_cancelled: true };
  if (status === 'confirmed') {
    throw new ApiError(409, 'already_paid',
      'Esta recarga já foi paga e o saldo já entrou. Para devolver o valor, o estorno é feito pelo app da InfinitePay.');
  }
  if (status !== 'pending') {
    throw new ApiError(409, 'not_pending',
      'Esta cobrança não está mais aguardando pagamento, então não há o que cancelar.');
  }
  await query(db,
    `update public.merchant_recharges
        set status = 'cancelled', failure_reason = 'Cancelada pelo lojista', updated_at = now()
      where id = $1`, [rechargeId]);
  await releaseCouponReservation(db, rec.coupon_code, rec.metadata);
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [merchantId, 'recharge.cancelled', 'merchant_recharges', rechargeId, JSON.stringify({
      previous_status: status, total_cents: Number(rec.total_cents),
      credits_cents: Number(rec.credits_cents), provider: rec.provider,
    })]);
  return { status: 'cancelled', already_cancelled: false };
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
