import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { asaas, centsToValue, todayInBrazil } from '../asaas';
import { asaasConfigured, asaasEnvironment, env, whatsappConfigured } from '../config';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import { computeRouteMulti, validLatLng } from '../geo';
import { calculatePrice, type PricingSettings } from '../pricing';
import { processRefunds } from '../refunds';
import { fileUrl } from '../uploads';
import { digits, pagination, parseBody, uuidParam } from './helpers';

const CreateBody = z.object({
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
  // Sem código: confirmação é só botão do motoboy. 'code'/'photo' seguem
  // aceitos por compatibilidade, mas nada é exigido dele.
  proof_method: z.enum(['code', 'photo', 'none']).optional().default('none'),
  stops: z.array(z.object({
    recipient_name: z.string().min(2).max(120),
    recipient_phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).optional(),
    address: z.string().min(3).max(300),
    number: z.string().max(20).optional(),
    complement: z.string().max(120).optional(),
    district: z.string().max(120).optional(),
    city: z.string().max(120).optional(),
    state: z.string().max(2).optional(),
    reference: z.string().max(200).optional(),
    lat: z.number(), lng: z.number(),
    order_number: z.string().max(60).optional(),
    notes: z.string().max(500).optional(),
  })).max(20).optional(),
  payment_method: z.enum(['pix', 'credit_card']),
  preferred_courier_id: z.string().uuid().optional(),
});

interface PaymentRow {
  id: string; status: string; method: string; amount_cents: number;
  pix_qr_code_base64: string | null; pix_copy_paste: string | null; invoice_url: string | null;
  [k: string]: unknown;
}

function publicPayment(p: PaymentRow | null) {
  if (!p) return null;
  return {
    id: p.id, status: p.status, method: p.method, amount_cents: p.amount_cents,
    pix_qr_code_base64: p.pix_qr_code_base64, pix_copy_paste: p.pix_copy_paste, invoice_url: p.invoice_url,
  };
}

export function deliveryRoutes(app: FastifyInstance): void {
  // Cotação: rota (Google ou estimativa haversine ×1,3) + tarifa do banco.
  app.post('/deliveries/quote', { preHandler: requireAuth('merchant') }, async (req) => {
    const uid = req.user!.id;
    const b = parseBody(z.object({
      pickup: z.object({ lat: z.number(), lng: z.number() }),
      dropoff: z.object({ lat: z.number(), lng: z.number() }),
      // Paradas extras (02, 03...) depois do destino principal (01), na ordem.
      stops: z.array(z.object({ lat: z.number(), lng: z.number() })).max(19).optional(),
    }), req);
    if (!validLatLng(b.pickup) || !validLatLng(b.dropoff) || (b.stops ?? []).some((x) => !validLatLng(x))) {
      throw new ApiError(400, 'invalid_points', 'Pontos de coleta/entrega inválidos.');
    }
    const prepared = await tx(uid, async (db) => {
      if (!await one(db,"select 1 from public.merchants where id=$1 and document_status in ('legacy','approved')",[uid]))
        throw new ApiError(403,'merchant_documents','Aguarde a aprovação dos documentos da loja.');
      await query(db, `select public.require_role('merchant')`); // conta bloqueada não opera
      if (!(await hitRateLimit(db, `quote:${uid}`, 30))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const s = await one<PricingSettings & { id: string }>(
        db, 'select * from public.pricing_settings where active');
      if (!s) throw new ApiError(503, 'integration_not_configured', 'Tarifa não configurada.');
      const dyn = await one<{ max_route: number; max_stops: number }>(db,
        `select public.setting_int('max_route_distance_m', 60000) as max_route,
                public.setting_int('max_stops_per_route', 10) as max_stops`);
      return { settings: s, maxRoute: dyn?.max_route ?? 60000, maxStops: dyn?.max_stops ?? 10 };
    });
    const { settings, maxRoute, maxStops } = prepared;
    const stopPoints = [b.dropoff, ...(b.stops ?? [])];
    if (stopPoints.length > maxStops) {
      throw new ApiError(422, 'too_many_stops', `A rota aceita no máximo ${maxStops} paradas.`);
    }
    const route = await computeRouteMulti([b.pickup, ...stopPoints]);
    if (route.distance_m > maxRoute) {
      throw new ApiError(422, 'distance_too_long', `A distância passa do limite de ${Math.round(maxRoute / 1000)} km.`);
    }
    const price = calculatePrice(route.distance_m, settings);
    const inserted = await tx(uid, (db) =>
      one<{ id: string }>(db,
        `insert into public.delivery_quotes(
           merchant_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, distance_m, duration_s,
           route_polyline, pricing_settings_id, pricing_snapshot, total_cents, platform_fee_cents, courier_payout_cents, stops)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14::jsonb)
         returning id`,
        [uid, b.pickup.lat, b.pickup.lng, b.dropoff.lat, b.dropoff.lng, price.distance_m, route.duration_s,
         route.polyline, settings.id,
         JSON.stringify({ ...settings, breakdown: price, route_source: route.source, legs: route.legs ?? [], stops_count: stopPoints.length }),
         price.total_cents, price.platform_fee_cents, price.courier_payout_cents,
         JSON.stringify(stopPoints)]));
    const quote = await tx(uid, (db) =>
      one(db,
        `select id, distance_m, duration_s, route_polyline, total_cents, expires_at
         from public.delivery_quotes where id = $1`, [inserted!.id]));
    return { quote: { ...quote, route_source: route.source, legs: route.legs ?? [], stops_count: stopPoints.length } };
  });

  // Cria a entrega a partir da cotação. Com Asaas: gera a cobrança (busca só
  // começa no webhook de confirmação). Sem Asaas: payment fica 'pending' e
  // capabilities.payments=false — a entrega aguarda pagamento.
  app.post('/deliveries', { preHandler: requireAuth('merchant') }, async (req, reply) => {
    const uid = req.user!.id;
    const b = parseBody(CreateBody, req);

    const prepared = await tx(uid, async (db) => {
      if (!await one(db,"select 1 from public.merchants where id=$1 and document_status in ('legacy','approved') for update",[uid]))
        throw new ApiError(403,'merchant_documents','Aguarde a aprovação dos documentos da loja.');
      if (!(await hitRateLimit(db, `create-delivery:${uid}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      // Proteção contra duplo clique: mesma cotação → mesma entrega
      const existing = await one<{ id: string }>(db, 'select id from public.deliveries where quote_id = $1', [b.quote_id]);
      if (existing) {
        const pay = await one<PaymentRow>(db,
          'select * from public.payments where delivery_id = $1 order by created_at desc limit 1', [existing.id]);
        return { existing: { delivery_id: existing.id, payment: publicPayment(pay) } };
      }
      const quote = await one<Record<string, unknown> & { expires_at: Date; total_cents: number }>(
        db, 'select * from public.delivery_quotes where id = $1 and merchant_id = $2', [b.quote_id, uid]);
      if (!quote) throw new ApiError(404, 'quote_not_found', 'Cotação não encontrada.');
      if (new Date(quote.expires_at).getTime() < Date.now()) {
        throw new ApiError(410, 'quote_expired', 'A cotação expirou. Calcule novamente.');
      }
      if (b.preferred_courier_id && !await one(db,
        `select 1 from public.couriers where id = $1 and approval_status = 'approved'`, [b.preferred_courier_id])) {
        throw new ApiError(404, 'courier_not_found', 'Entregador escolhido não encontrado.');
      }
      const quoteStops = Array.isArray(quote.stops) ? quote.stops as unknown[] : [];
      const expectedStops = Math.max(quoteStops.length, 1);
      if ((b.stops?.length ?? 0) > 0 && (b.stops!.length) !== expectedStops) {
        throw new ApiError(422, 'stops_mismatch', 'As paradas não batem com a cotação. Calcule novamente.');
      }
      const profile = await one<{ full_name: string; cpf: string | null; phone: string | null; email: string | null }>(
        db, 'select full_name, cpf, phone, email from public.profiles where id = $1', [uid]);
      const merchant = await one<{ trade_name: string; cnpj: string | null; asaas_customer_id: string | null }>(
        db, 'select trade_name, cnpj, asaas_customer_id from public.merchants where id = $1', [uid]);
      return { quote, profile, merchant };
    });
    if ('existing' in prepared && prepared.existing) return prepared.existing;
    const { quote, profile, merchant } = prepared as Exclude<typeof prepared, { existing: unknown }>;
    // Sem promoções: uma cotação antiga que tenha desconto guardado é
    // neutralizada — a entrega nasce pelo valor cheio (total original e
    // comissão integral), sem promotion_id e com desconto zero.
    const legacyDiscount = Number(quote.discount_cents ?? 0);
    const totalCents = legacyDiscount > 0 && quote.original_total_cents != null
      ? Number(quote.original_total_cents) : Number(quote.total_cents);
    const platformFeeCents = Number(quote.platform_fee_cents) + legacyDiscount;

    // Asaas: cliente do lojista (criado uma vez)
    let customerId: string | null = merchant?.asaas_customer_id ?? null;
    if (asaasConfigured() && !customerId) {
      const created = await asaas<{ id: string }>('/customers', {
        method: 'POST',
        body: {
          name: merchant?.trade_name ?? profile?.full_name,
          cpfCnpj: merchant?.cnpj ?? profile?.cpf,
          email: profile?.email,
          mobilePhone: profile?.phone,
          externalReference: uid,
          notificationDisabled: true,
        },
      });
      customerId = created.id;
      await tx(uid, (db) => query(db, 'update public.merchants set asaas_customer_id = $2 where id = $1', [uid, customerId]));
    }

    const delivery = await tx(uid, async (db) => {
      const d = await one<{ id: string; code: string }>(db,
        `insert into public.deliveries(
           merchant_id, quote_id, pickup_name, pickup_phone, pickup_address, pickup_lat, pickup_lng, pickup_notes,
           recipient_name, recipient_phone, dropoff_address, dropoff_number, dropoff_complement, dropoff_district,
           dropoff_city, dropoff_state, dropoff_reference, dropoff_lat, dropoff_lng,
           package_category, package_size, package_notes, merchant_order_number, proof_method,
           distance_m, duration_s, route_polyline, price_total_cents, platform_fee_cents, courier_payout_cents,
           pricing_snapshot, payment_method, promotion_id, discount_cents, preferred_courier_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31::jsonb,$32,$33,$34,$35)
         returning id, code`,
        [uid, quote.id, b.pickup.name, b.pickup.phone ?? null, b.pickup.address, quote.pickup_lat, quote.pickup_lng,
         b.pickup.notes ?? null, b.recipient.name, b.recipient.phone, b.dropoff.address, b.dropoff.number,
         b.dropoff.complement ?? null, b.dropoff.district, b.dropoff.city ?? null,
         b.dropoff.state?.toUpperCase() ?? null, b.dropoff.reference ?? null, quote.dropoff_lat, quote.dropoff_lng,
         b.package.category, b.package.size, b.package.notes ?? null, b.package.order_number ?? null, b.proof_method,
         quote.distance_m, quote.duration_s, quote.route_polyline, totalCents, platformFeeCents,
         quote.courier_payout_cents, JSON.stringify(quote.pricing_snapshot), b.payment_method,
         null, 0, b.preferred_courier_id ?? null]);
      await query(db, 'update public.delivery_quotes set used_at = now() where id = $1', [quote.id]);
      // Paradas ordenadas: 01 = destino principal, depois as extras na ordem.
      const allStops = [
        { recipient_name: b.recipient.name, recipient_phone: b.recipient.phone, address: b.dropoff.address,
          number: b.dropoff.number, complement: b.dropoff.complement ?? null, district: b.dropoff.district,
          city: b.dropoff.city ?? null, state: b.dropoff.state?.toUpperCase() ?? null,
          reference: b.dropoff.reference ?? null, lat: Number(quote.dropoff_lat), lng: Number(quote.dropoff_lng),
          order_number: b.package.order_number ?? null, notes: null as string | null },
        ...(b.stops ?? []).slice(1).map((x) => ({
          recipient_name: x.recipient_name, recipient_phone: x.recipient_phone ?? null, address: x.address,
          number: x.number ?? null, complement: x.complement ?? null, district: x.district ?? null,
          city: x.city ?? null, state: x.state?.toUpperCase() ?? null, reference: x.reference ?? null,
          lat: x.lat, lng: x.lng, order_number: x.order_number ?? null, notes: x.notes ?? null,
        })),
      ];
      if (allStops.length > 1) {
        for (const [i, st] of allStops.entries()) {
          await query(db,
            `insert into public.delivery_stops(delivery_id, seq, recipient_name, recipient_phone, address, number,
               complement, district, city, state, reference, lat, lng, order_number, notes)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [d!.id, i + 1, st.recipient_name, st.recipient_phone, st.address, st.number, st.complement,
             st.district, st.city, st.state, st.reference, st.lat, st.lng, st.order_number, st.notes]);
        }
      }
      await query(db,
        `insert into public.delivery_status_history(delivery_id, event, actor_id, actor_role) values ($1, 'created', $2, 'merchant')`,
        [d!.id, uid]);
      return d!;
    });

    if (!asaasConfigured()) {
      const payment = await tx(uid, async (db) => {
        const p = await one<PaymentRow>(db,
          `insert into public.payments(delivery_id, merchant_id, environment, method, amount_cents, idempotency_key)
           values ($1, $2, $3, $4, $5, $6) returning *`,
          [delivery.id, uid, asaasEnvironment(), b.payment_method, totalCents, `create:${delivery.id}`]);
        await query(db,
          `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
           values ($1, 'delivery.create', 'deliveries', $2, $3::jsonb)`,
          [uid, delivery.id, JSON.stringify({ total_cents: totalCents, payments_configured: false })]);
        return p;
      });
      return reply.code(201).send({ delivery_id: delivery.id, payment: publicPayment(payment) });
    }

    // Cobrança no Asaas (cartão é pago na página segura do Asaas)
    let charge: { id: string; invoiceUrl?: string };
    try {
      charge = await asaas('/payments', {
        method: 'POST',
        body: {
          customer: customerId,
          billingType: b.payment_method === 'pix' ? 'PIX' : 'CREDIT_CARD',
          value: centsToValue(totalCents),
          dueDate: todayInBrazil(),
          description: `GO Delivery — entrega ${delivery.code}`,
          externalReference: delivery.id,
        },
      });
    } catch (e) {
      await tx(uid, async (db) => {
        await query(db, `update public.deliveries set status = 'payment_failed' where id = $1`, [delivery.id]);
        await query(db,
          `insert into public.delivery_status_history(delivery_id, event, actor_role, reason)
           values ($1, 'payment_failed', 'system', $2)`, [delivery.id, (e as Error).message]);
      });
      throw e;
    }
    let pix: { encodedImage?: string; payload?: string } = {};
    if (b.payment_method === 'pix') pix = await asaas(`/payments/${charge.id}/pixQrCode`);

    const payment = await tx(uid, async (db) => {
      const p = await one<PaymentRow>(db,
        `insert into public.payments(delivery_id, merchant_id, environment, provider_payment_id, method,
           amount_cents, pix_qr_code_base64, pix_copy_paste, invoice_url, idempotency_key)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
        [delivery.id, uid, asaasEnvironment(), charge.id, b.payment_method, totalCents,
         pix.encodedImage ?? null, pix.payload ?? null, charge.invoiceUrl ?? null, `create:${delivery.id}`]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'delivery.create', 'deliveries', $2, $3::jsonb)`,
        [uid, delivery.id, JSON.stringify({ total_cents: totalCents })]);
      return p;
    });
    return reply.code(201).send({ delivery_id: delivery.id, payment: publicPayment(payment) });
  });

  app.get('/deliveries', { preHandler: requireAuth() }, async (req) => {
    const { limit, offset } = pagination(req, 50);
    const status = (req.query as Record<string, string | undefined>).status;
    const col = req.user!.role === 'merchant' ? 'merchant_id' : 'courier_id';
    const deliveries = await tx(req.user!.id, (db) =>
      query(db,
        `select * from public.deliveries where ${col} = $1 ${status ? 'and status = $4::public.delivery_status' : ''}
         order by created_at desc limit $2 offset $3`,
        status ? [req.user!.id, limit, offset, status] : [req.user!.id, limit, offset]));
    return { deliveries };
  });

  app.get('/deliveries/:id', { preHandler: requireAuth() }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      const delivery = await one<Record<string, unknown> & { merchant_id: string; courier_id: string | null }>(
        db, 'select * from public.deliveries where id = $1 and (merchant_id = $2 or courier_id = $2)', [id, uid]);
      if (!delivery) throw new ApiError(404, 'delivery_not_found', 'Entrega não encontrada.');
      const points = await one(db, 'select * from public.delivery_points($1)', [id]);
      const history = await query(db,
        'select id, event, actor_role, reason, metadata, created_at from public.delivery_status_history where delivery_id = $1 order by created_at',
        [id]);
      const rawPayment = await one<PaymentRow>(db,
        'select * from public.payments where delivery_id = $1 order by created_at desc limit 1', [id]);
      // Motoboy não vê QR/copia-e-cola nem fatura do lojista (RLS original: payments só do lojista)
      const payment = req.user!.role === 'merchant'
        ? rawPayment
        : rawPayment && { id: rawPayment.id, status: rawPayment.status, method: rawPayment.method, amount_cents: rawPayment.amount_cents };
      const courierInfo = req.user!.role === 'merchant'
        ? await one(db, 'select * from public.delivery_courier_info($1)', [id])
        : null;
      const stops = await query(db,
        'select * from public.delivery_stops where delivery_id = $1 order by seq', [id]);
      const proof = await one<{ kind: string; storage_path: string | null; created_at: Date }>(
        db, 'select kind, storage_path, created_at from public.delivery_proofs where delivery_id = $1', [id]);
      return {
        delivery,
        stops,
        points,
        payment,
        history,
        courier_info: courierInfo,
        proof: proof && {
          ...proof,
          proof_path: proof.storage_path,
          proof_url: proof.storage_path ? fileUrl('delivery-proofs', proof.storage_path, true) : null,
        },
      };
    });
  });

  app.post('/deliveries/:id/cancel', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ reason: z.string().min(1).max(300) }), req);
    const row = await tx(req.user!.id, (db) =>
      one<{ result: { refund_id: string | null } }>(db,
        'select public.merchant_cancel_delivery($1, $2) as result', [id, b.reason]));
    let refund = 'none';
    if (row?.result.refund_id) {
      refund = 'requested';
      if (asaasConfigured()) {
        const n = await processRefunds(id);
        refund = n > 0 ? 'sent' : 'requested';
      }
    }
    return { cancelled: true, refund };
  });

  app.post('/deliveries/:id/retry-search', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    await tx(req.user!.id, (db) => query(db, 'select public.merchant_retry_search($1)', [id]));
    return { ok: true };
  });

  app.post('/deliveries/:id/confirm-return', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    await tx(req.user!.id, (db) => query(db, 'select public.merchant_confirm_return($1)', [id]));
    return { ok: true };
  });

  app.post('/deliveries/:id/advance', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ to: z.enum(['arrived_pickup', 'picked_up', 'arrived_dropoff']) }), req);
    const row = await tx(req.user!.id, (db) =>
      one<{ status: string }>(db, 'select public.courier_advance($1, $2::public.delivery_status) as status', [id, b.to]));
    return { status: row?.status };
  });

  // Gera o código de 4 dígitos (hash bcrypt no Node) e envia via WhatsApp
  // Cloud API. O código nunca volta ao app do motoboy.
  app.post('/deliveries/:id/send-code', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    if (!whatsappConfigured()) {
      throw new ApiError(503, 'integration_not_configured', 'Envio de código (WhatsApp) indisponível.');
    }
    const delivery = await tx(uid, async (db) => {
      if (!(await hitRateLimit(db, `code:${uid}`, 3))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      return one<{ id: string; status: string; proof_method: string; recipient_phone: string }>(
        db, 'select id, status, proof_method, recipient_phone from public.deliveries where id = $1 and courier_id = $2',
        [id, uid]);
    });
    if (!delivery) throw new ApiError(404, 'delivery_not_found', 'Entrega não encontrada.');
    if (delivery.proof_method !== 'code') throw new ApiError(400, 'proof_method_mismatch', 'Esta entrega usa comprovante por foto.');
    if (!['picked_up', 'arrived_dropoff'].includes(delivery.status)) {
      throw new ApiError(400, 'invalid_status', 'Ação fora de ordem. Atualize a tela.');
    }
    const code = String(crypto.randomInt(0, 10000)).padStart(4, '0');
    const codeHash = await bcrypt.hash(code, 8);
    await tx(uid, (db) => query(db, 'select public.issue_delivery_code($1, $2)', [id, codeHash]));

    const to = delivery.recipient_phone.length <= 11 ? '55' + delivery.recipient_phone : delivery.recipient_phone;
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
          components: [
            { type: 'body', parameters: [{ type: 'text', text: code }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
          ],
        },
      }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new ApiError(502, 'message_provider_error', err?.error?.message ?? 'Falha ao enviar código');
    }
    await tx(uid, (db) =>
      query(db, `update public.delivery_verification_codes set sent_via = 'whatsapp' where delivery_id = $1`, [id]));
    return { sent: true, to_masked: to.replace(/\d(?=\d{4})/g, '•') };
  });

  app.post('/deliveries/:id/confirm-code', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ code: z.string().regex(/^\d{4}$/) }), req);
    const uid = req.user!.id;
    // Comparação bcrypt no Node (sem pgcrypto); regras de estado/limite na função SQL.
    const stored = await tx(uid, (db) =>
      one<{ code_hash: string }>(db,
        `select c.code_hash from public.delivery_verification_codes c
         join public.deliveries d on d.id = c.delivery_id
         where c.delivery_id = $1 and d.courier_id = $2`, [id, uid]));
    const matches = stored ? await bcrypt.compare(b.code, stored.code_hash) : false;
    const row = await tx(uid, (db) =>
      one<{ confirmed: boolean }>(db, 'select public.confirm_delivery_with_code($1, $2) as confirmed', [id, matches]));
    return { confirmed: row?.confirmed === true };
  });

  app.post('/deliveries/:id/confirm-photo', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({
      path: z.string().max(300).optional(),
      storage_path: z.string().max(300).optional(),
    }), req);
    const path = b.path ?? b.storage_path;
    if (!path) throw new ApiError(400, 'invalid_body', 'Informe o caminho da foto.');
    await tx(req.user!.id, (db) => query(db, 'select public.confirm_delivery_with_photo($1, $2)', [id, path]));
    return { ok: true };
  });

  // Confirmação simples, sem código: só o botão do motoboy.
  app.post('/deliveries/:id/confirm', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const row = await tx(req.user!.id, (db) =>
      one<{ confirmed: boolean }>(db, 'select public.confirm_delivery_simple($1) as confirmed', [id]));
    return { confirmed: row?.confirmed === true };
  });

  // Confirma a próxima parada da rota (na ordem 01, 02, 03...).
  app.post('/deliveries/:id/stops/:seq/confirm', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const seq = Number((req.params as { seq: string }).seq);
    if (!Number.isInteger(seq) || seq < 1) throw new ApiError(400, 'invalid_stop', 'Parada inválida.');
    const row = await tx(req.user!.id, (db) =>
      one<{ result: { seq: number; remaining: number; finished: boolean } }>(
        db, 'select public.confirm_delivery_stop($1, $2) as result', [id, seq]));
    return row?.result;
  });

  app.post('/deliveries/:id/release', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ reason: z.string().min(1).max(300) }), req);
    await tx(req.user!.id, (db) => query(db, 'select public.courier_release_delivery($1, $2)', [id, b.reason]));
    return { ok: true };
  });

  app.post('/deliveries/:id/incident', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({
      type: z.enum(['recipient_absent', 'wrong_address', 'vehicle_problem', 'location_failure', 'other']),
      notes: z.string().max(500).optional(),
    }), req);
    const row = await tx(req.user!.id, (db) =>
      one<{ status: string }>(db, 'select public.courier_report_incident($1, $2, $3) as status',
        [id, b.type, b.notes ?? null]));
    return { status: row?.status };
  });
}
