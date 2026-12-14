// Webhook do Asaas: autenticado pelo header `asaas-access-token`, idempotente por id do evento.
import { env, handler, HttpError, json, pgError, safeEqual, serviceClient } from '../_shared/http.ts';

const PAYMENT_OK = new Set(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED']);
const PAYMENT_FAIL = new Set(['PAYMENT_OVERDUE', 'PAYMENT_DELETED', 'PAYMENT_CREDIT_CARD_CAPTURE_REFUSED', 'PAYMENT_REPROVED_BY_RISK_ANALYSIS']);
const PAYMENT_REFUND = new Set(['PAYMENT_REFUNDED']);

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const expected = env('ASAAS_WEBHOOK_TOKEN');
  const received = req.headers.get('asaas-access-token') ?? '';
  if (!expected || !safeEqual(received, expected)) throw new HttpError(401, 'invalid_webhook_token');

  const payload = await req.json();
  const eventId: string = payload.id ?? `${payload.event}:${payload.payment?.id ?? payload.transfer?.id}:${payload.dateCreated ?? ''}`;
  const db = serviceClient();

  // Idempotência: o mesmo evento nunca é processado duas vezes
  const { error: insErr } = await db.from('webhook_events').insert({
    provider: 'asaas', event_id: eventId, event_type: payload.event, payload,
  });
  if (insErr) {
    if (insErr.code === '23505') {
      const { data: prev } = await db.from('webhook_events').select('processed_at').eq('provider', 'asaas').eq('event_id', eventId).single();
      if (prev?.processed_at) return json(req, { duplicate: true });
    } else pgError(insErr);
  }

  try {
    const ev: string = payload.event;
    if (payload.payment?.id) {
      const pid = payload.payment.id;
      if (PAYMENT_OK.has(ev)) {
        const { error } = await db.rpc('apply_payment_event', { p_provider_payment_id: pid, p_status: 'confirmed', p_receipt_url: payload.payment.transactionReceiptUrl ?? null });
        pgError(error);
      } else if (PAYMENT_FAIL.has(ev)) {
        const { error } = await db.rpc('apply_payment_event', { p_provider_payment_id: pid, p_status: 'failed', p_reason: ev });
        pgError(error);
      } else if (PAYMENT_REFUND.has(ev)) {
        const { error } = await db.rpc('apply_payment_event', { p_provider_payment_id: pid, p_status: 'refunded' });
        pgError(error);
      }
    } else if (payload.transfer?.id) {
      const t = payload.transfer;
      const { data: payout } = await db.from('payouts').select('id, courier_id, amount_cents, status').eq('provider_transfer_id', t.id).maybeSingle();
      if (payout) {
        if (ev === 'TRANSFER_DONE' && payout.status !== 'done') {
          await db.from('payouts').update({ status: 'done' }).eq('id', payout.id);
          await db.from('notifications').insert({
            user_id: payout.courier_id, type: 'payout_done', title: 'Repasse realizado',
            body: `Seu repasse de R$ ${(payout.amount_cents / 100).toFixed(2).replace('.', ',')} foi enviado via Pix.`,
            data: { payout_id: payout.id },
          });
        } else if (ev === 'TRANSFER_FAILED' || ev === 'TRANSFER_CANCELLED') {
          const { error } = await db.rpc('fail_payout', { p_payout: payout.id, p_error: t.failReason ?? ev });
          pgError(error);
        }
      }
    }
    await db.from('webhook_events').update({ processed_at: new Date().toISOString(), error: null }).eq('provider', 'asaas').eq('event_id', eventId);
  } catch (e) {
    await db.from('webhook_events').update({ error: (e as Error).message }).eq('provider', 'asaas').eq('event_id', eventId);
    throw e; // 5xx faz o Asaas reenviar
  }
  return json(req, { ok: true });
}));
