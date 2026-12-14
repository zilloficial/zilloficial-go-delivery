// Cancelamento pelo lojista: regra no banco (merchant_cancel_delivery) + estorno no Asaas quando já pago
import { handler, HttpError, json, pgError, requireUser, serviceClient, userClient } from '../_shared/http.ts';
import { asaasConfigured } from '../_shared/asaas.ts';
import { processRefunds } from '../_shared/refunds.ts';

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  await requireUser(req, 'merchant');
  const { delivery_id, reason } = await req.json().catch(() => ({}));
  if (typeof delivery_id !== 'string' || typeof reason !== 'string') throw new HttpError(400, 'invalid_body');

  const { data, error } = await userClient(req).rpc('merchant_cancel_delivery', { p_delivery: delivery_id, p_reason: reason.slice(0, 300) });
  pgError(error);

  let refund = 'none';
  if (data?.refund_id) {
    refund = 'requested';
    if (asaasConfigured()) {
      const n = await processRefunds(serviceClient(), delivery_id);
      refund = n > 0 ? 'sent' : 'requested';
    }
  }
  return json(req, { cancelled: true, refund });
}));
