import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { safeEqual } from '../auth';
import { env } from '../config';
import { hitRateLimit, one, query, tx, type Db } from '../db';
import { ApiError } from '../errors';
import {
  confirmSubscriptionPayment, failSubscriptionPayment, refundSubscriptionPayment,
} from '../subscription';
import { confirmRecharge, failRecharge, refundRecharge } from '../recharge';
import { confirmInfinitePayPayment } from '../infinitepay-payments';
import {
  handleWooviMovementFailed, handleWooviRechargeRefund, processWooviDebits,
  verifyWooviWebhookSignature, wooviWebhookConfigured,
} from '../woovi';

const PAYMENT_OK = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED']);
const PAYMENT_FAIL = new Set(['PAYMENT_OVERDUE', 'PAYMENT_DELETED', 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', 'PAYMENT_REPROVED_BY_RISK_ANALYSIS']);
// Estorno PARCIAL não é estorno total: não retira todos os créditos nem
// revoga o mês inteiro por uma devolução parcial (contabilidade do parcial
// fica para o painel/ops; o evento é só registrado como processado).
const PAYMENT_REFUND = new Set(['PAYMENT_REFUNDED']);
const PAYMENT_PARTIAL_REFUND = new Set(['PAYMENT_PARTIALLY_REFUNDED']);
const PAYMENT_CHARGEBACK = new Set([
  'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE',
]);

interface AsaasPayload {
  id?: string;
  event: string;
  dateCreated?: string;
  payment?: {
    id: string; transactionReceiptUrl?: string; value?: number; netValue?: number;
    billingType?: string; subscription?: string; externalReference?: string;
    pixTransaction?: string; txid?: string;
  };
  transfer?: { id: string; failReason?: string };
}

const cents = (v?: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : null);

/**
 * Confirmação só vale se o gateway cobrou pelo menos o valor esperado.
 * Sem isso, uma cobrança editada/desatualizada no Asaas (ex.: assinatura
 * recorrente com preço antigo) creditaria créditos/mês por menos. Lançar
 * deixa o evento sem processed_at: o Asaas reenvia e ops vê o erro.
 */
export function assertPaidAmount(paidCents: number | null, expectedCents: number): void {
  // Fail-closed: sem valor no payload não confirma nada (antes confirmava).
  if (paidCents == null || paidCents < expectedCents) {
    throw new ApiError(422, 'payment_amount_mismatch',
      `Valor pago (${paidCents}) menor que o esperado (${expectedCents}).`);
  }
}

/**
 * Pagamento de mensalidade do entregador (externalReference
 * subscription:<id> ou cobrança de assinatura recorrente do Asaas).
 * Retorna true quando o evento era de assinatura. Idempotente: a
 * confirmação estende o período uma única vez.
 */
async function applySubscriptionEvent(db: Db, payload: AsaasPayload): Promise<boolean> {
  const p = payload.payment;
  if (!p?.id) return false;
  let pay = await one<{ id: string; amount_cents: number }>(db,
    'select id, amount_cents from public.subscription_payments where provider_payment_id = $1', [p.id]);
  if (!pay && p.externalReference?.startsWith('subscription:')) {
    pay = await one<{ id: string; amount_cents: number }>(db,
      'select id, amount_cents from public.subscription_payments where id = $1',
      [p.externalReference.slice('subscription:'.length)]);
    if (pay) {
      await query(db,
        'update public.subscription_payments set provider_payment_id = $2 where id = $1 and provider_payment_id is null',
        [pay.id, p.id]);
    }
  }
  if (!pay && p.subscription) {
    // Cobrança recorrente gerada pelo Asaas: cria o registro e confirma.
    const sub = await one<{ courier_id: string; price_cents: number; discount_bps: number }>(db,
      `select courier_id, price_cents, discount_bps from public.courier_subscriptions
        where provider_subscription_id = $1`, [p.subscription]);
    if (sub) {
      // Esperado = preço/desconto vigentes (não o valor que veio: cobrança
      // recorrente desatualizada não renova por menos).
      const expected = Math.round((Number(sub.price_cents) * (10000 - Number(sub.discount_bps))) / 10000);
      if (PAYMENT_OK.has(payload.event)) assertPaidAmount(cents(p.value), expected);
      const amount = cents(p.value) ?? expected;
      pay = await one<{ id: string; amount_cents: number }>(db,
        `insert into public.subscription_payments(
           courier_id, amount_cents, method, status, provider, environment,
           provider_payment_id, auto_renew, idempotency_key)
         values ($1, $2, 'credit_card', 'pending', 'asaas', $3, $4, true, $5)
         on conflict (provider_payment_id) do update set updated_at = now()
         returning id, amount_cents`,
        [sub.courier_id, amount,
         process.env.ASAAS_ENVIRONMENT === 'production' ? 'production' : 'sandbox',
         p.id, `sub-asaas:${p.id}`]);
    }
  }
  if (!pay) return false;
  const ev = payload.event;
  const gatewayFee = cents(p.value) != null && cents(p.netValue) != null
    ? Math.max(0, cents(p.value)! - cents(p.netValue)!) : null;
  if (PAYMENT_OK.has(ev)) {
    assertPaidAmount(cents(p.value), Number(pay.amount_cents));
    await confirmSubscriptionPayment(db, pay.id, {
      receiptUrl: p.transactionReceiptUrl ?? null,
      txid: p.pixTransaction ?? p.txid ?? null,
      gatewayFeeCents: gatewayFee,
    });
  } else if (ev === 'PAYMENT_OVERDUE') {
    await failSubscriptionPayment(db, pay.id, 'expired', ev);
  } else if (PAYMENT_FAIL.has(ev)) {
    await failSubscriptionPayment(db, pay.id, 'failed', ev);
  } else if (PAYMENT_REFUND.has(ev)) {
    await refundSubscriptionPayment(db, pay.id, 'refunded');
  } else if (PAYMENT_CHARGEBACK.has(ev)) {
    await refundSubscriptionPayment(db, pay.id, 'chargeback');
  }
  return true;
}

/**
 * Recarga de créditos do lojista (externalReference recharge:<id>).
 * Crédito só após confirmação; duplicado não credita duas vezes.
 */
async function applyRechargeEvent(db: Db, payload: AsaasPayload): Promise<boolean> {
  const p = payload.payment;
  if (!p?.id) return false;
  let rec = await one<{ id: string; total_cents: number }>(db,
    'select id, total_cents from public.merchant_recharges where provider_payment_id = $1', [p.id]);
  if (!rec && p.externalReference?.startsWith('recharge:')) {
    rec = await one<{ id: string; total_cents: number }>(db,
      'select id, total_cents from public.merchant_recharges where id = $1',
      [p.externalReference.slice('recharge:'.length)]);
    if (rec) {
      await query(db,
        'update public.merchant_recharges set provider_payment_id = $2 where id = $1 and provider_payment_id is null',
        [rec.id, p.id]);
    }
  }
  if (!rec) return false;
  const ev = payload.event;
  const gatewayFee = cents(p.value) != null && cents(p.netValue) != null
    ? Math.max(0, cents(p.value)! - cents(p.netValue)!) : null;
  if (PAYMENT_OK.has(ev)) {
    assertPaidAmount(cents(p.value), Number(rec.total_cents));
    await confirmRecharge(db, rec.id, {
      receiptUrl: p.transactionReceiptUrl ?? null,
      txid: p.pixTransaction ?? p.txid ?? null,
      gatewayFeeCents: gatewayFee,
    });
  } else if (ev === 'PAYMENT_OVERDUE') {
    await failRecharge(db, rec.id, 'expired', ev);
  } else if (PAYMENT_FAIL.has(ev)) {
    await failRecharge(db, rec.id, 'failed', ev);
  } else if (PAYMENT_REFUND.has(ev)) {
    await refundRecharge(db, rec.id, 'refunded');
  } else if (PAYMENT_CHARGEBACK.has(ev)) {
    await refundRecharge(db, rec.id, 'chargeback');
  }
  return true;
}

export function webhookRoutes(app: FastifyInstance): void {
  // Webhook do Asaas: header asaas-access-token, idempotente por id do evento
  // (portado da Edge Function asaas-webhook).
  app.post('/webhooks/asaas', async (req) => {
    const expected = env('ASAAS_WEBHOOK_TOKEN');
    const received = (req.headers['asaas-access-token'] as string) ?? '';
    if (!expected || !safeEqual(received, expected)) {
      throw new ApiError(401, 'invalid_webhook_token', 'Token de webhook inválido.');
    }
    const within = await tx(null, (db) => hitRateLimit(db, `webhook-asaas:${req.ip}`, 300));
    if (!within) throw new ApiError(429, 'too_many_requests', 'Muitas requisições.');
    const payload = (req.body ?? {}) as AsaasPayload;
    if (!payload.event) throw new ApiError(400, 'invalid_body', 'Evento ausente.');
    const eventId = payload.id ?? `${payload.event}:${payload.payment?.id ?? payload.transfer?.id}:${payload.dateCreated ?? ''}`;

    const alreadyProcessed = await tx(null, async (db) => {
      const inserted = await one(db,
        `insert into public.webhook_events(provider, event_id, event_type, payload)
         values ('asaas', $1, $2, $3::jsonb) on conflict (provider, event_id) do nothing returning id`,
        [eventId, payload.event, JSON.stringify(payload)]);
      if (inserted) return false;
      const prev = await one<{ processed_at: Date | null }>(db,
        `select processed_at from public.webhook_events where provider = 'asaas' and event_id = $1`, [eventId]);
      return !!prev?.processed_at;
    });
    if (alreadyProcessed) return { duplicate: true };

    try {
      await tx(null, async (db) => {
        const ev = payload.event;
        if (payload.payment?.id && await applySubscriptionEvent(db, payload)) {
          // mensalidade tratada acima; não é pagamento de entrega
        } else if (payload.payment?.id && await applyRechargeEvent(db, payload)) {
          // recarga tratada acima; não é pagamento de entrega
        } else if (payload.payment?.id) {
          const pid = payload.payment.id;
          if (PAYMENT_OK.has(ev)) {
            const payRow = await one<{ amount_cents: number }>(db,
              'select amount_cents from public.payments where provider_payment_id = $1', [pid]);
            if (payRow) assertPaidAmount(cents(payload.payment.value), Number(payRow.amount_cents));
            await query(db, 'select public.apply_payment_event($1, $2, $3)',
              [pid, 'confirmed', payload.payment.transactionReceiptUrl ?? null]);
          } else if (PAYMENT_FAIL.has(ev)) {
            await query(db, 'select public.apply_payment_event($1, $2, null, $3)', [pid, 'failed', ev]);
          } else if (PAYMENT_REFUND.has(ev)) {
            await query(db, 'select public.apply_payment_event($1, $2)', [pid, 'refunded']);
          }
        } else if (payload.transfer?.id) {
          const t = payload.transfer;
          const payout = await one<{ id: string; courier_id: string; amount_cents: number; status: string }>(db,
            'select id, courier_id, amount_cents, status from public.payouts where provider_transfer_id = $1 for update', [t.id]);
          if (payout) {
            // DONE só a partir de processing/scheduled: se já falhou, o saldo
            // foi devolvido (fail_payout) — marcar done depois pagaria duas
            // vezes (Pix + saldo de volta).
            if (ev === 'TRANSFER_DONE' && ['processing', 'scheduled'].includes(payout.status)) {
              await query(db, `update public.payouts set status = 'done' where id = $1`, [payout.id]);
              await query(db,
                `insert into public.notifications(user_id, type, title, body, data) values ($1, 'payout_done', $2, $3, $4::jsonb)`,
                [payout.courier_id, 'Repasse realizado',
                 `Seu repasse de R$ ${(payout.amount_cents / 100).toFixed(2).replace('.', ',')} foi enviado via Pix.`,
                 JSON.stringify({ payout_id: payout.id })]);
            } else if (ev === 'TRANSFER_FAILED' || ev === 'TRANSFER_CANCELLED') {
              await query(db, 'select public.fail_payout($1, $2)', [payout.id, t.failReason ?? ev]);
            }
          }
        }
        await query(db,
          `update public.webhook_events set processed_at = now(), error = null
           where provider = 'asaas' and event_id = $1`, [eventId]);
      });
    } catch (e) {
      await tx(null, (db) =>
        query(db, `update public.webhook_events set error = $2 where provider = 'asaas' and event_id = $1`,
          [eventId, e instanceof ApiError ? e.code : 'processing_error'])).catch(() => undefined);
      throw e; // 5xx faz o Asaas reenviar
    }
    return { ok: true };
  });

  // Webhook da InfinitePay (sem assinatura): o payload é só gatilho — a
  // confirmação exige payment_check paid=true com amount conferindo
  // (confirmInfinitePayPayment). Idempotente; order_nsu desconhecido é
  // registrado e ignorado com 200 (sem vazar existência); 400 só para
  // payload inválido. Erro transitório do provedor vira 502 p/ retry.
  app.post('/webhooks/infinitepay', async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown): string | null =>
      (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200)
        : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
    const orderNsu = str(body.order_nsu);
    const transactionNsu = str(body.transaction_nsu);
    const slug = str(body.invoice_slug) ?? str(body.slug);
    if (!orderNsu || !transactionNsu || !slug) {
      throw new ApiError(400, 'invalid_body',
        'Payload inválido: order_nsu, transaction_nsu e invoice_slug são obrigatórios.');
    }
    const withinLimit = await tx(null, (db) =>
      hitRateLimit(db, `webhook-infinitepay:${req.ip}`, 300));
    if (!withinLimit) {
      throw new ApiError(429, 'too_many_requests', 'Muitas requisições. Tente novamente em instantes.');
    }
    const result = await confirmInfinitePayPayment({
      order_nsu: orderNsu,
      transaction_nsu: transactionNsu,
      slug,
      capture_method: str(body.capture_method),
      receipt_url: str(body.receipt_url),
      source: 'webhook',
    });
    return { ok: true, status: result.status, kind: result.kind };
  });

  // Callback do provedor de verificação de identidade, assinado em
  // x-signature (HMAC-SHA256 hex do corpo cru) — ver docs/API.md.
  app.post('/webhooks/verification', {
    config: { rawBody: true },
  }, async (req) => {
    const secret = env('VERIFICATION_WEBHOOK_SECRET');
    if (!secret) throw new ApiError(501, 'integration_not_configured', 'Verificação de identidade ainda não configurada.');
    const raw = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body ?? {});
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    if (!safeEqual((req.headers['x-signature'] as string) ?? '', expected)) {
      throw new ApiError(401, 'invalid_signature', 'Assinatura inválida.');
    }
    const within = await tx(null, (db) => hitRateLimit(db, `webhook-verification:${req.ip}`, 120));
    if (!within) throw new ApiError(429, 'too_many_requests', 'Muitas requisições.');
    const r = (req.body ?? {}) as { reference: string; courier_id: string; result: string; reason?: string };
    if (!['approved', 'rejected', 'in_review'].includes(r.result)) {
      throw new ApiError(400, 'invalid_result', 'Resultado inválido.');
    }
    await tx(null, async db => {
      if (!r.reference || !await one(db,"select id from public.couriers where id=$1 and verification_reference=$2 and approval_status='in_review' for update",[r.courier_id,r.reference])) return;
      await query(db, 'select public.set_courier_approval($1, $2::public.approval_status, $3, $4, $5)',
        [r.courier_id, r.result, r.reason ?? null, 'external', r.reference]);
    });
    return { ok: true };
  });

  // Webhook da Woovi (recarga do lojista + falha de saque). Assinatura
  // RSA-SHA256 em x-webhook-signature sobre o corpo cru, validada antes
  // de confiar no conteúdo. Idempotente por evento+correlationID:
  // duplicado não credita de novo. Sem chave pública configurada no
  // servidor, responde 501 e nada é processado.
  app.post('/webhooks/woovi', { config: { rawBody: true } }, async (req) => {
    if (!wooviWebhookConfigured()) {
      throw new ApiError(501, 'integration_not_configured',
        'Webhook Woovi ainda não configurado no servidor.');
    }
    const raw = (req as unknown as { rawBody?: string }).rawBody
      ?? JSON.stringify(req.body ?? {});
    const signature = req.headers['x-webhook-signature'] as string | undefined;
    if (!verifyWooviWebhookSignature(raw, signature)) {
      throw new ApiError(401, 'invalid_signature', 'Assinatura inválida.');
    }
    const within = await tx(null, (db) => hitRateLimit(db, `webhook-woovi:${req.ip}`, 300));
    if (!within) throw new ApiError(429, 'too_many_requests', 'Muitas requisições.');
    const payload = (req.body ?? {}) as {
      event?: string;
      charge?: {
        correlationID?: string; value?: number; status?: string;
        paidAt?: string; fee?: number;
      };
      pix?: { endToEndId?: string; value?: number };
      payment?: { correlationID?: string; value?: number; status?: string };
      error?: { code?: string; description?: string };
    };
    const event = payload.event ?? '';
    if (!event) throw new ApiError(400, 'invalid_body', 'Evento ausente.');
    const correlationId = payload.charge?.correlationID
      ?? payload.payment?.correlationID ?? '';
    const eventId = `${event}:${correlationId || payload.pix?.endToEndId || ''}`;

    const alreadyProcessed = await tx(null, async (db) => {
      const inserted = await one(db,
        `insert into public.webhook_events(provider, event_id, event_type, payload)
         values ('woovi', $1, $2, $3::jsonb) on conflict (provider, event_id) do nothing returning id`,
        [eventId, event, JSON.stringify(payload)]);
      if (inserted) return false;
      const prev = await one<{ processed_at: Date | null }>(db,
        `select processed_at from public.webhook_events where provider = 'woovi' and event_id = $1`,
        [eventId]);
      return !!prev?.processed_at;
    });
    if (alreadyProcessed) return { duplicate: true };

    try {
      await tx(null, async (db) => {
        if (event === 'OPENPIX:CHARGE_COMPLETED' && correlationId) {
          const rec = await one<{ id: string; total_cents: number; provider: string }>(db,
            'select id, total_cents, provider from public.merchant_recharges where id = $1',
            [correlationId]);
          if (rec && rec.provider === 'woovi') {
            const paid = payload.charge?.value ?? payload.pix?.value ?? null;
            assertPaidAmount(
              typeof paid === 'number' ? Math.round(paid) : null,
              Number(rec.total_cents));
            await confirmRecharge(db, rec.id, {
              txid: payload.pix?.endToEndId ?? null,
              gatewayFeeCents: typeof payload.charge?.fee === 'number'
                ? Math.round(payload.charge.fee) : null,
              captureMethod: 'pix',
              paidAmountCents: typeof paid === 'number' ? Math.round(paid) : null,
            });
          }
        } else if (event === 'OPENPIX:CHARGE_EXPIRED' && correlationId) {
          const rec = await one<{ id: string; provider: string }>(db,
            'select id, provider from public.merchant_recharges where id = $1',
            [correlationId]);
          if (rec?.provider === 'woovi') {
            await failRecharge(db, rec.id, 'expired', event);
          }
        } else if (/REFUND|CHARGEBACK/.test(event) && correlationId) {
          // Nome exato do evento de estorno a confirmar no teste real;
          // o tratamento é o mesmo: retira créditos e debita subcontas.
          const rec = await one<{ id: string; provider: string; credits_cents: number }>(db,
            'select id, provider, credits_cents from public.merchant_recharges where id = $1',
            [correlationId]);
          if (rec?.provider === 'woovi') {
            await refundRecharge(db, rec.id,
              event.includes('CHARGEBACK') ? 'chargeback' : 'refunded');
            await handleWooviRechargeRefund(db, Number(rec.credits_cents));
          }
        } else if (event === 'OPENPIX:MOVEMENT_FAILED' && correlationId) {
          await handleWooviMovementFailed(db, correlationId,
            payload.error?.description ?? payload.error?.code ?? event);
        }
        await query(db,
          `update public.webhook_events set processed_at = now(), error = null
            where provider = 'woovi' and event_id = $1`, [eventId]);
      });
      if (/REFUND|CHARGEBACK/.test(event)) {
        void processWooviDebits({ force: true }).catch(() => undefined);
      }
    } catch (e) {
      await tx(null, (db) => query(db,
        `update public.webhook_events set error = $2 where provider = 'woovi' and event_id = $1`,
        [eventId, e instanceof ApiError ? e.code : 'processing_error']))
        .catch(() => undefined);
      throw e;
    }
    return { ok: true };
  });
}
