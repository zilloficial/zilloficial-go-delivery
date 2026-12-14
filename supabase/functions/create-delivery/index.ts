// Cria a entrega a partir de uma cotação válida e gera a cobrança no Asaas.
// A busca por motoboy só começa quando o webhook do Asaas confirmar o pagamento.
import { z } from 'npm:zod@3.23.8';
import { handler, HttpError, json, pgError, rateLimit, requireUser, serviceClient } from '../_shared/http.ts';
import { asaas, asaasEnvironment, centsToValue, todayInBrazil } from '../_shared/asaas.ts';

const digits = (s: string) => s.replace(/\D/g, '');
const Body = z.object({
  quote_id: z.string().uuid(),
  pickup: z.object({
    name: z.string().min(2).max(120),
    phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).optional(),
    address: z.string().min(5).max(300),
    notes: z.string().max(500).optional(),
  }),
  recipient: z.object({
    name: z.string().min(2).max(120),
    phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)),
  }),
  dropoff: z.object({
    address: z.string().min(3).max(300),
    number: z.string().min(1).max(20),
    complement: z.string().max(120).optional(),
    district: z.string().min(2).max(120),
    city: z.string().max(120).optional(),
    state: z.string().max(2).optional(),
    reference: z.string().max(200).optional(),
  }),
  package: z.object({
    category: z.enum(['food', 'documents', 'medicine', 'small_parcel', 'other']),
    size: z.enum(['small', 'medium', 'large']),
    notes: z.string().max(500).optional(),
    order_number: z.string().max(60).optional(),
  }),
  proof_method: z.enum(['code', 'photo']),
  payment_method: z.enum(['pix', 'credit_card']),
});

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const user = await requireUser(req, 'merchant');
  await rateLimit(`create-delivery:${user.id}`, 10);
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new HttpError(400, 'invalid_body', parsed.error.issues.map((i) => i.path.join('.')).join(', '));
  const b = parsed.data;
  const db = serviceClient();

  // Proteção contra duplo clique: mesma cotação → mesma entrega
  const { data: existing } = await db.from('deliveries').select('id').eq('quote_id', b.quote_id).maybeSingle();
  if (existing) {
    const { data: pay } = await db.from('payments').select('*').eq('delivery_id', existing.id).order('created_at', { ascending: false }).limit(1).maybeSingle();
    return json(req, { delivery_id: existing.id, payment: publicPayment(pay) });
  }

  const { data: quote, error: qErr } = await db.from('delivery_quotes').select('*').eq('id', b.quote_id).eq('merchant_id', user.id).single();
  if (qErr || !quote) throw new HttpError(404, 'quote_not_found');
  if (new Date(quote.expires_at) < new Date()) throw new HttpError(410, 'quote_expired', 'Cotação expirada, calcule novamente');

  // Código de confirmação exige o serviço de mensagens configurado
  if (b.proof_method === 'code' && !(Deno.env.get('WHATSAPP_TOKEN') && Deno.env.get('WHATSAPP_PHONE_NUMBER_ID'))) {
    throw new HttpError(503, 'integration_not_configured', 'Envio de código indisponível: use comprovante fotográfico');
  }

  // Asaas: cliente do lojista
  const { data: profile } = await db.from('profiles').select('full_name, cpf, phone, email').eq('id', user.id).single();
  const { data: merchant } = await db.from('merchants').select('trade_name, cnpj, asaas_customer_id').eq('id', user.id).single();
  let customerId = merchant?.asaas_customer_id as string | null;
  if (!customerId) {
    const created = await asaas<{ id: string }>('/customers', {
      method: 'POST',
      body: {
        name: merchant?.trade_name ?? profile?.full_name,
        cpfCnpj: merchant?.cnpj ?? profile?.cpf,
        email: profile?.email,
        mobilePhone: profile?.phone,
        externalReference: user.id,
        notificationDisabled: true,
      },
    });
    customerId = created.id;
    await db.from('merchants').update({ asaas_customer_id: customerId }).eq('id', user.id);
  }

  const { data: delivery, error: dErr } = await db.from('deliveries').insert({
    merchant_id: user.id,
    quote_id: quote.id,
    pickup_name: b.pickup.name,
    pickup_phone: b.pickup.phone ?? null,
    pickup_address: b.pickup.address,
    pickup_location: quote.pickup_location,
    pickup_notes: b.pickup.notes ?? null,
    recipient_name: b.recipient.name,
    recipient_phone: b.recipient.phone,
    dropoff_address: b.dropoff.address,
    dropoff_number: b.dropoff.number,
    dropoff_complement: b.dropoff.complement ?? null,
    dropoff_district: b.dropoff.district,
    dropoff_city: b.dropoff.city ?? null,
    dropoff_state: b.dropoff.state?.toUpperCase() ?? null,
    dropoff_reference: b.dropoff.reference ?? null,
    dropoff_location: quote.dropoff_location,
    package_category: b.package.category,
    package_size: b.package.size,
    package_notes: b.package.notes ?? null,
    merchant_order_number: b.package.order_number ?? null,
    proof_method: b.proof_method,
    distance_m: quote.distance_m,
    duration_s: quote.duration_s,
    route_polyline: quote.route_polyline,
    price_total_cents: quote.total_cents,
    platform_fee_cents: quote.platform_fee_cents,
    courier_payout_cents: quote.courier_payout_cents,
    pricing_snapshot: quote.pricing_snapshot,
    payment_method: b.payment_method,
  }).select('id, code').single();
  if (dErr) {
    if (dErr.code === '23505') throw new HttpError(409, 'duplicate_request', 'Solicitação já registrada');
    pgError(dErr);
  }
  await db.from('delivery_quotes').update({ used_at: new Date().toISOString() }).eq('id', quote.id);
  await db.from('delivery_status_history').insert({ delivery_id: delivery!.id, event: 'created', actor_id: user.id, actor_role: 'merchant' });

  // Cobrança no Asaas (cartão é pago na página segura do Asaas: o app nunca toca no número do cartão)
  let charge: { id: string; invoiceUrl?: string };
  try {
    charge = await asaas('/payments', {
      method: 'POST',
      body: {
        customer: customerId,
        billingType: b.payment_method === 'pix' ? 'PIX' : 'CREDIT_CARD',
        value: centsToValue(quote.total_cents),
        dueDate: todayInBrazil(),
        description: `GO Delivery — entrega ${delivery!.code}`,
        externalReference: delivery!.id,
      },
    });
  } catch (e) {
    await db.from('deliveries').update({ status: 'payment_failed' }).eq('id', delivery!.id);
    await db.from('delivery_status_history').insert({ delivery_id: delivery!.id, event: 'payment_failed', actor_role: 'system', reason: (e as Error).message });
    throw e;
  }

  let pix: { encodedImage?: string; payload?: string } = {};
  if (b.payment_method === 'pix') pix = await asaas(`/payments/${charge.id}/pixQrCode`);

  const { data: payment, error: pErr } = await db.from('payments').insert({
    delivery_id: delivery!.id,
    merchant_id: user.id,
    environment: asaasEnvironment(),
    provider_payment_id: charge.id,
    method: b.payment_method,
    amount_cents: quote.total_cents,
    pix_qr_code_base64: pix.encodedImage ?? null,
    pix_copy_paste: pix.payload ?? null,
    invoice_url: charge.invoiceUrl ?? null,
    idempotency_key: `create:${delivery!.id}`,
  }).select('*').single();
  pgError(pErr);

  await db.from('audit_logs').insert({ actor_id: user.id, action: 'delivery.create', entity: 'deliveries', entity_id: delivery!.id, data: { total_cents: quote.total_cents } });
  return json(req, { delivery_id: delivery!.id, payment: publicPayment(payment) }, 201);
}));

function publicPayment(p: Record<string, unknown> | null) {
  if (!p) return null;
  return {
    id: p.id, status: p.status, method: p.method, amount_cents: p.amount_cents,
    pix_qr_code_base64: p.pix_qr_code_base64, pix_copy_paste: p.pix_copy_paste, invoice_url: p.invoice_url,
  };
}
