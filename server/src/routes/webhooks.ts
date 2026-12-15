import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { safeEqual } from '../auth';
import { env } from '../config';
import { one, query, tx } from '../db';
import { ApiError } from '../errors';

const PAYMENT_OK = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED']);
const PAYMENT_FAIL = new Set(['PAYMENT_OVERDUE', 'PAYMENT_DELETED', 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', 'PAYMENT_REPROVED_BY_RISK_ANALYSIS']);
const PAYMENT_REFUND = new Set(['PAYMENT_REFUNDED']);

interface AsaasPayload {
  id?: string;
  event: string;
  dateCreated?: string;
  payment?: { id: string; transactionReceiptUrl?: string };
  transfer?: { id: string; failReason?: string };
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
        if (payload.payment?.id) {
          const pid = payload.payment.id;
          if (PAYMENT_OK.has(ev)) {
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
            'select id, courier_id, amount_cents, status from public.payouts where provider_transfer_id = $1', [t.id]);
          if (payout) {
            if (ev === 'TRANSFER_DONE' && payout.status !== 'done') {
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
          [eventId, (e as Error).message])).catch(() => undefined);
      throw e; // 5xx faz o Asaas reenviar
    }
    return { ok: true };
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
}
