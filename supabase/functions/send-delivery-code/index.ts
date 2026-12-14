// Gera o código de 4 dígitos e envia ao destinatário pelo WhatsApp Cloud API (template aprovado pela Meta).
// O código nunca é devolvido ao app do motoboy.
import { env, handler, HttpError, json, pgError, rateLimit, requireEnv, requireUser, serviceClient } from '../_shared/http.ts';

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  requireEnv(['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_CODE_TEMPLATE'], 'Envio de código (WhatsApp)');
  const user = await requireUser(req, 'courier');
  await rateLimit(`code:${user.id}`, 3);
  const { delivery_id } = await req.json().catch(() => ({}));
  const db = serviceClient();
  const { data: d } = await db.from('deliveries').select('id, code, status, courier_id, proof_method, recipient_phone, pickup_name')
    .eq('id', delivery_id).single();
  if (!d || d.courier_id !== user.id) throw new HttpError(404, 'delivery_not_found');
  if (d.proof_method !== 'code') throw new HttpError(400, 'proof_method_mismatch');
  if (!['picked_up', 'arrived_dropoff'].includes(d.status)) throw new HttpError(400, 'invalid_status');

  const { data: code, error } = await db.rpc('issue_delivery_code', { p_delivery: d.id });
  pgError(error);

  const to = d.recipient_phone.length <= 11 ? '55' + d.recipient_phone : d.recipient_phone;
  const res = await fetch(`https://graph.facebook.com/v21.0/${env('WHATSAPP_PHONE_NUMBER_ID')}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('WHATSAPP_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: env('WHATSAPP_CODE_TEMPLATE'),
        language: { code: env('WHATSAPP_TEMPLATE_LANG') ?? 'pt_BR' },
        // Template de autenticação: {{1}} = código; botão "copiar código" usa o mesmo valor
        components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
        ],
      },
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new HttpError(502, 'message_provider_error', err?.error?.message ?? 'Falha ao enviar código');
  }
  await db.from('delivery_verification_codes').update({ sent_via: 'whatsapp' }).eq('delivery_id', d.id);
  return json(req, { sent: true, to_masked: to.replace(/\d(?=\d{4})/g, '•') });
}));
