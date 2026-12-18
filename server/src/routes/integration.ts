import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { hitRateLimit, one, query, tx, type Db } from '../db';
import { ApiError } from '../errors';
import { computeRouteMulti, validLatLng } from '../geo';
import {
  generateIntegrationKey, generateWebhookSecret, hashIntegrationKey,
  integrationKeyMatches, keyPrefix, parseAccessKey, parseInvoiceXml,
  signWebhook, validAccessKey, webhookEventForStatus,
} from '../integration';
import { effectiveCommissionBps, getMonetizationConfig, modelName } from '../monetization';
import type { PricingSettings } from '../pricing';
import { pickZone, priceWithZone, type DynamicsZone } from '../zones';
import { digits, parseBody, uuidParam } from './helpers';
import { assertPublicHttpsUrl, isPublicHttpsUrl } from '../ssrf';

/**
 * Integração com sistemas de pedidos: o sistema do lojista envia o
 * pedido finalizado com a chave dele, a GOLEVA deixa a entrega
 * pré-preenchida e o lojista só toca "Chamar entregador" (ou a
 * chamada é automática, se ele ativar). Status volta por webhook
 * assinado. Nota fiscal: XML/chave que o lojista já tem — sem SEFAZ.
 */

interface OrderRow {
  id: string; merchant_id: string; external_order_id: string; source: string;
  status: string; customer_name: string | null; customer_phone: string | null;
  dropoff_address: string | null; dropoff_number: string | null;
  dropoff_complement: string | null; dropoff_district: string | null;
  dropoff_city: string | null; dropoff_state: string | null;
  dropoff_reference: string | null; dropoff_zip_code: string | null;
  dropoff_lat: number | null; dropoff_lng: number | null;
  total_cents: number | null; items: unknown; items_summary: string | null;
  invoice_number: string | null; invoice_key: string | null;
  category: string; notes: string | null; delivery_id: string | null;
  call_error: string | null; created_at: string; updated_at: string;
  [k: string]: unknown;
}

function publicOrder(o: OrderRow) {
  const { raw, ...rest } = o as OrderRow & { raw?: unknown };
  void raw;
  return rest;
}

async function audit(db: Db, actorId: string, action: string, entityId: string, data: unknown) {
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, $2, 'integrated_orders', $3, $4::jsonb)`,
    [actorId, action, entityId, JSON.stringify(data ?? {})]);
}

/** Cria a entrega de um pedido integrado: mesma cotação por distância
 *  e mesma reserva de créditos da chamada manual. */
export async function callIntegratedOrder(
  merchantId: string, orderId: string, coords?: { lat: number; lng: number },
): Promise<{ delivery_id: string; price_total_cents: number }> {
  const prepared = await tx(merchantId, async (db) => {
    await query(db, `select public.require_role('merchant')`);
    if (!await one(db, "select 1 from public.merchants where id=$1 and public.merchant_approved_or_test(id) for update", [merchantId]))
      throw new ApiError(403, 'merchant_documents', 'Aguarde a aprovação dos documentos da loja.');
    const order = await one<OrderRow>(db,
      'select * from public.integrated_orders where id = $1 and merchant_id = $2 for update', [orderId, merchantId]);
    if (!order) throw new ApiError(404, 'order_not_found', 'Pedido integrado não encontrado.');
    if (order.status === 'called' && order.delivery_id) {
      return { already: order.delivery_id };
    }
    if (order.status !== 'waiting') {
      throw new ApiError(409, 'order_not_waiting', 'Este pedido não está aguardando chamada.');
    }
    const lat = coords?.lat ?? order.dropoff_lat;
    const lng = coords?.lng ?? order.dropoff_lng;
    if (lat == null || lng == null || !validLatLng({ lat, lng })) {
      throw new ApiError(422, 'missing_coordinates',
        'Falta a localização da entrega. Confirme o endereço no mapa para chamar.');
    }
    if (!order.customer_name || !order.customer_phone || !order.dropoff_address || !order.dropoff_district) {
      throw new ApiError(422, 'incomplete_order',
        'Pedido incompleto: confira cliente, telefone e endereço antes de chamar.');
    }
    const merchant = await one<{ trade_name: string; business_phone: string | null }>(db,
      'select trade_name, business_phone from public.merchants where id = $1', [merchantId]);
    const pickup = await one<{ street: string; number: string; district: string; city: string; state: string; lat: number; lng: number }>(db,
      `select street, number, district, city, state, lat, lng
       from public.merchant_addresses where merchant_id = $1 and is_default`, [merchantId]);
    if (!pickup) throw new ApiError(422, 'missing_pickup', 'Cadastre o endereço de coleta da loja.');
    const s = await one<PricingSettings & { id: string }>(db,
      'select * from public.pricing_settings where active');
    if (!s) throw new ApiError(503, 'integration_not_configured', 'Tarifa não configurada.');
    const zones = await query<DynamicsZone>(db,
      `select id, name, kind, center_lat, center_lng, radius_m, polygon,
              multiplier_bps, base_fare_cents, per_km_cents,
              dispatch_radius_initial_m, color, active
       from public.dynamics_zones where active`);
    const cfg = await getMonetizationConfig(db);
    return {
      order, merchant: merchant!, pickup,
      dropoff: { lat: Number(lat), lng: Number(lng) },
      settings: { ...s, platform_fee_bps: effectiveCommissionBps(cfg) }, zones, cfg,
    };
  });
  if ('already' in prepared && prepared.already) {
    return { delivery_id: prepared.already, price_total_cents: 0 };
  }
  const { order, merchant, pickup, dropoff, settings, zones, cfg } =
    prepared as Exclude<typeof prepared, { already: string }>;
  const route = await computeRouteMulti([{ lat: Number(pickup.lat), lng: Number(pickup.lng) }, dropoff]);
  if (route.source === 'estimate') {
    throw new ApiError(503, 'route_unavailable',
      'Não foi possível calcular a rota real agora. Tente novamente em instantes.');
  }
  const zone = pickZone({ lat: Number(pickup.lat), lng: Number(pickup.lng) }, zones);
  const price = priceWithZone(route.distance_m, settings, zone);

  return tx(merchantId, async (db) => {
    // Reconfere sob lock: dois toques/chamada automática não duplicam.
    const fresh = await one<OrderRow>(db,
      'select * from public.integrated_orders where id = $1 and merchant_id = $2 for update', [orderId, merchantId]);
    if (fresh?.status === 'called' && fresh.delivery_id) {
      return { delivery_id: fresh.delivery_id, price_total_cents: price.total_cents };
    }
    // Descartado (ou qualquer estado != waiting) durante o cálculo da rota
    // não é chamado: sem reserva, sem dispatch, sem sobrescrever o descarte.
    if (!fresh || fresh.status !== 'waiting') {
      throw new ApiError(409, 'order_not_waiting', 'Este pedido não está aguardando chamada.');
    }
    const quote = await one<{ id: string }>(db,
      `insert into public.delivery_quotes(
         merchant_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, distance_m, duration_s,
         route_polyline, pricing_settings_id, pricing_snapshot, total_cents, platform_fee_cents, courier_payout_cents, stops)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14::jsonb) returning id`,
      [merchantId, pickup.lat, pickup.lng, dropoff.lat, dropoff.lng, price.distance_m, route.duration_s,
       route.polyline, settings.id,
       JSON.stringify({ ...settings, breakdown: price, monetization_model: modelName(cfg.model), route_source: route.source, integration_order_id: orderId }),
       price.total_cents, price.platform_fee_cents, price.courier_payout_cents,
       JSON.stringify([dropoff])]);
    const notes = [order.items_summary, order.notes].filter(Boolean).join(' · ').slice(0, 500) || null;
    const d = await one<{ id: string; code: string }>(db,
      `insert into public.deliveries(
         merchant_id, quote_id, pickup_name, pickup_phone, pickup_address, pickup_lat, pickup_lng,
         recipient_name, recipient_phone, dropoff_address, dropoff_number, dropoff_complement,
         dropoff_district, dropoff_city, dropoff_state, dropoff_reference, dropoff_zip_code,
         dropoff_lat, dropoff_lng,
         package_category, package_size, package_notes, merchant_order_number, proof_method,
         distance_m, duration_s, route_polyline, price_total_cents, platform_fee_cents, courier_payout_cents,
         pricing_snapshot, payment_method)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'small',$21,$22,'none',
               $23,$24,$25,$26,$27,$28,$29::jsonb,'app_credits')
       returning id, code`,
      [merchantId, quote!.id, merchant.trade_name, merchant.business_phone,
       `${pickup.street}, ${pickup.number} - ${pickup.district}, ${pickup.city}/${pickup.state}`,
       pickup.lat, pickup.lng, order.customer_name, order.customer_phone,
       order.dropoff_address, order.dropoff_number ?? 'S/N', order.dropoff_complement,
       order.dropoff_district, order.dropoff_city, order.dropoff_state?.toUpperCase() ?? null,
       order.dropoff_reference, order.dropoff_zip_code, dropoff.lat, dropoff.lng, order.category, notes,
       order.invoice_number ?? order.external_order_id,
       price.distance_m, route.duration_s, route.polyline, price.total_cents,
       price.platform_fee_cents, price.courier_payout_cents,
       JSON.stringify({ integration_order_id: orderId, external_order_id: order.external_order_id })]);
    await query(db, 'update public.delivery_quotes set used_at = now() where id = $1', [quote!.id]);
    await query(db,
      `insert into public.delivery_status_history(delivery_id, event, actor_id, actor_role)
       values ($1, 'created', $2, 'merchant')`, [d!.id, merchantId]);
    // Reserva de créditos igual à chamada manual (lock na carteira).
    await query(db,
      'insert into public.merchant_credit_wallets(merchant_id) values ($1) on conflict (merchant_id) do nothing', [merchantId]);
    const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
      'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1 for update', [merchantId]);
    const balance = Number(wallet?.balance_cents ?? 0);
    const reservedBefore = Number(wallet?.reserved_cents ?? 0);
    if (balance - reservedBefore < price.total_cents) {
      const fmt = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      throw new ApiError(422, 'insufficient_credits',
        `Saldo insuficiente: você tem ${fmt(balance - reservedBefore)} em créditos disponíveis e a corrida custa ${fmt(price.total_cents)}. Faltam ${fmt(price.total_cents - (balance - reservedBefore))} — recarregue sua carteira para voltar a chamar motoboy.`);
    }
    await query(db,
      'update public.merchant_credit_wallets set reserved_cents = $2, updated_at = now() where merchant_id = $1',
      [merchantId, reservedBefore + price.total_cents]);
    await query(db,
      'insert into public.delivery_credit_reservations(delivery_id, merchant_id, amount_cents) values ($1,$2,$3)',
      [d!.id, merchantId, price.total_cents]);
    const pay = await one<{ id: string }>(db,
      `insert into public.payments(delivery_id, merchant_id, provider, environment, method, amount_cents, status, confirmed_at, idempotency_key)
       values ($1,$2,'app_credits','app_credits','app_credits',$3,'confirmed',now(),$4) returning id`,
      [d!.id, merchantId, price.total_cents, `create:${d!.id}`]);
    await query(db,
      `insert into public.merchant_credit_transactions(merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, created_by, idempotency_key)
       values ($1,$2,'delivery_reserve',0,$3,$4,$1,$5)`,
      [merchantId, d!.id, balance, `Reserva da corrida ${d!.code} (pedido integrado ${order.external_order_id})`, `credit-reserve:${d!.id}`]);
    await query(db,
      `insert into public.financial_transactions(merchant_id, delivery_id, payment_id, kind, amount_cents, idempotency_key, description)
       values ($1,$2,$3,'merchant_charge',$4,$5,$6) on conflict (idempotency_key) do nothing`,
      [merchantId, d!.id, pay!.id, price.total_cents, `charge:${pay!.id}`, `Pagamento entrega ${d!.code} (créditos)`]);
    await query(db,
      `update public.integrated_orders
       set status = 'called', delivery_id = $3, dropoff_lat = $4, dropoff_lng = $5,
           call_error = null, updated_at = now()
       where id = $1 and merchant_id = $2`,
      [orderId, merchantId, d!.id, dropoff.lat, dropoff.lng]);
    await audit(db, merchantId, 'integration.order.called', orderId,
      { delivery_id: d!.id, price_total_cents: price.total_cents });
    await query(db, `select public.start_search($1, 'payment_confirmed')`, [d!.id]);
    return { delivery_id: d!.id, price_total_cents: price.total_cents };
  });
}

async function merchantByApiKey(req: FastifyRequest): Promise<string> {
  const header = req.headers['x-go-api-key'];
  const auth = req.headers.authorization;
  const key = (typeof header === 'string' && header)
    || (auth?.startsWith('Bearer ') ? auth.slice(7) : '');
  if (!key) throw new ApiError(401, 'invalid_api_key', 'Chave de integração ausente.');
  const hash = hashIntegrationKey(key);
  const row = await tx(null, async (db) => {
    if (!(await hitRateLimit(db, `integration-ip:${req.ip}`, 180)))
      throw new ApiError(429, 'too_many_requests', 'Muitas chamadas. Aguarde um minuto.');
    return one<{ merchant_id: string; key_hash: string; key_revoked_at: string | null; account_ok: boolean }>(db,
      `select i.merchant_id, i.key_hash, i.key_revoked_at,
              (p.deleted_at is null and p.blocked_at is null and p.banned_at is null
               and (p.suspended_until is null or p.suspended_until <= now())
               and public.merchant_approved_or_test(m.id)) as account_ok
         from public.merchant_integrations i
         join public.profiles p on p.id = i.merchant_id
         join public.merchants m on m.id = i.merchant_id
        where i.key_hash = $1`, [hash]);
  });
  if (!row || row.key_revoked_at || !row.account_ok || !integrationKeyMatches(key, row.key_hash)) {
    throw new ApiError(401, 'invalid_api_key', 'Chave de integração inválida ou revogada.');
  }
  await tx(null, async (db) => {
    if (!(await hitRateLimit(db, `integration:${row.merchant_id}`, 60))) {
      throw new ApiError(429, 'too_many_requests', 'Muitas chamadas. Aguarde um minuto.');
    }
    await query(db, 'update public.merchant_integrations set last_used_at = now() where merchant_id = $1', [row.merchant_id]);
  });
  return row.merchant_id;
}

function missingDeliveryInfo(b: {
  customer?: { name?: string; phone?: string };
  address?: { street?: string; district?: string };
}): string | null {
  const faltam: string[] = [];
  if (!b.customer?.name) faltam.push('nome do cliente');
  if (!b.customer?.phone) faltam.push('telefone do cliente');
  if (!b.address?.street) faltam.push('endereço de entrega');
  if (!b.address?.district) faltam.push('bairro');
  return faltam.length
    ? `Faltam dados de entrega (${faltam.join(', ')}). Complete para chamar o entregador ou descarte se for retirada no balcão.`
    : null;
}

// Todo pedido chega com as informações de entrega do cliente; pedido
// sem endereço (retirada no balcão) também entra e fica aguardando na
// tela do lojista com o motivo, sem inventar endereço e sem travar os
// outros. A chamada continua exigindo cliente/telefone/endereço.
const OrderBody = z.object({
  external_order_id: z.string().trim().min(1).max(120),
  customer: z.object({
    name: z.string().trim().max(120).optional().default(''),
    phone: z.string().transform(digits)
      .pipe(z.string().regex(/^(\d{10,13})?$/)).optional().default(''),
  }).optional().default({ name: '', phone: '' }),
  address: z.object({
    street: z.string().trim().max(300).optional().default(''),
    number: z.string().trim().max(20).optional().default(''),
    complement: z.string().max(120).optional(),
    district: z.string().trim().max(120).optional().default(''),
    city: z.string().max(120).optional(),
    state: z.string().max(2).optional(),
    reference: z.string().max(200).optional(),
    zip_code: z.string().transform(digits).pipe(z.string().regex(/^(\d{8})?$/)).optional(),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  }).optional().default({ street: '', number: '', district: '' }),
  total_cents: z.number().int().min(0).optional(),
  items: z.array(z.object({
    name: z.string().min(1).max(200),
    quantity: z.number().positive().max(999).optional().default(1),
    total_cents: z.number().int().min(0).nullable().optional(),
  })).max(100).optional(),
  items_summary: z.string().max(500).optional(),
  invoice_number: z.string().max(60).optional(),
  invoice_key: z.string().transform(digits).pipe(z.string().regex(/^\d{44}$/)).optional(),
  category: z.enum(['food', 'documents', 'medicine', 'small_parcel', 'other']).optional().default('food'),
  notes: z.string().max(500).optional(),
});

export function integrationRoutes(app: FastifyInstance): void {
  // ------------------------------------------------ lojista (logado)
  app.get('/merchant/integration', { preHandler: requireAuth('merchant') }, async (req) => {
    const row = await tx(req.user!.id, (db) => one(db,
      `select key_prefix, webhook_url, auto_call, key_created_at, key_revoked_at, last_used_at
       from public.merchant_integrations where merchant_id = $1`, [req.user!.id]));
    return {
      integration: row ? { ...row, has_key: !!(row as { key_prefix?: string }).key_prefix && !(row as { key_revoked_at?: string }).key_revoked_at }
        : { has_key: false, key_prefix: null, webhook_url: null, auto_call: false },
    };
  });

  // Gera/rotaciona a chave: mostrada UMA vez, guardada só com hash.
  app.post('/merchant/integration/key', { preHandler: requireAuth('merchant') }, async (req) => {
    const key = generateIntegrationKey();
    const secret = generateWebhookSecret();
    await tx(req.user!.id, async (db) => {
      await query(db,
        `insert into public.merchant_integrations(merchant_id, key_hash, key_prefix, webhook_secret, key_created_at, key_revoked_at)
         values ($1,$2,$3,$4,now(),null)
         on conflict (merchant_id) do update set key_hash = excluded.key_hash,
           key_prefix = excluded.key_prefix, webhook_secret = excluded.webhook_secret,
           key_created_at = now(), key_revoked_at = null, updated_at = now()`,
        [req.user!.id, hashIntegrationKey(key), keyPrefix(key), secret]);
      await audit(db, req.user!.id, 'integration.key.generated', req.user!.id, { key_prefix: keyPrefix(key) });
    });
    return { api_key: key, webhook_secret: secret, warning: 'Guarde agora: a chave não é mostrada de novo.' };
  });

  app.delete('/merchant/integration/key', { preHandler: requireAuth('merchant') }, async (req) => {
    await tx(req.user!.id, async (db) => {
      await query(db,
        `update public.merchant_integrations
         set key_hash = null, key_prefix = null, key_revoked_at = now(), updated_at = now()
         where merchant_id = $1`, [req.user!.id]);
      await audit(db, req.user!.id, 'integration.key.revoked', req.user!.id, {});
    });
    return { ok: true };
  });

  app.patch('/merchant/integration', { preHandler: requireAuth('merchant') }, async (req) => {
    const b = parseBody(z.object({
      auto_call: z.boolean().optional(),
      webhook_url: z.string().url().max(500).nullable().optional()
        .refine((v) => !v || isPublicHttpsUrl(v), 'Webhook precisa ser https público.'),
    }), req);
    const row = await tx(req.user!.id, async (db) => {
      await query(db,
        `insert into public.merchant_integrations(merchant_id) values ($1)
         on conflict (merchant_id) do nothing`, [req.user!.id]);
      return one(db,
        `update public.merchant_integrations set
           auto_call = coalesce($2, auto_call),
           webhook_url = case when $3::boolean then $4 else webhook_url end,
           updated_at = now()
         where merchant_id = $1
         returning key_prefix, webhook_url, auto_call, key_created_at, key_revoked_at, last_used_at`,
        [req.user!.id, b.auto_call ?? null, b.webhook_url !== undefined, b.webhook_url ?? null]);
    });
    return { integration: row };
  });

  app.get('/merchant/integration/orders', { preHandler: requireAuth('merchant') }, async (req) => {
    const status = (req.query as Record<string, string | undefined>).status;
    const orders = await tx(req.user!.id, (db) => query<OrderRow>(db,
      `select o.*, d.code as delivery_code, d.status as delivery_status, d.price_total_cents
       from public.integrated_orders o
       left join public.deliveries d on d.id = o.delivery_id
       where o.merchant_id = $1 ${status ? 'and o.status = $2' : ''}
       order by o.created_at desc limit 100`,
      status ? [req.user!.id, status] : [req.user!.id]));
    return { orders: orders.map(publicOrder) };
  });

  app.patch('/merchant/integration/orders/:id', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({
      customer_name: z.string().trim().min(2).max(120).optional(),
      customer_phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).optional(),
      dropoff_address: z.string().trim().min(3).max(300).optional(),
      dropoff_number: z.string().trim().min(1).max(20).optional(),
      dropoff_complement: z.string().max(120).nullable().optional(),
      dropoff_district: z.string().trim().min(2).max(120).optional(),
      dropoff_city: z.string().max(120).nullable().optional(),
      dropoff_state: z.string().max(2).nullable().optional(),
      dropoff_reference: z.string().max(200).nullable().optional(),
      dropoff_zip_code: z.string().transform(digits).pipe(z.string().regex(/^(\d{8})?$/)).nullable().optional(),
      dropoff_lat: z.number().min(-90).max(90).nullable().optional(),
      dropoff_lng: z.number().min(-180).max(180).nullable().optional(),
    }), req);
    const order = await tx(req.user!.id, (db) => one<OrderRow>(db,
      `update public.integrated_orders set
         customer_name = coalesce($3, customer_name),
         customer_phone = coalesce($4, customer_phone),
         dropoff_address = coalesce($5, dropoff_address),
         dropoff_number = coalesce($6, dropoff_number),
         dropoff_complement = case when $7::boolean then $8 else dropoff_complement end,
         dropoff_district = coalesce($9, dropoff_district),
         dropoff_city = case when $10::boolean then $11 else dropoff_city end,
         dropoff_state = case when $12::boolean then $13 else dropoff_state end,
         dropoff_reference = case when $14::boolean then $15 else dropoff_reference end,
         dropoff_zip_code = case when $16::boolean then $17 else dropoff_zip_code end,
         dropoff_lat = case when $18::boolean then $19 else dropoff_lat end,
         dropoff_lng = case when $20::boolean then $21 else dropoff_lng end,
         updated_at = now()
       where id = $1 and merchant_id = $2 and status = 'waiting' returning *`,
      [id, req.user!.id, b.customer_name ?? null, b.customer_phone ?? null,
       b.dropoff_address ?? null, b.dropoff_number ?? null,
       b.dropoff_complement !== undefined, b.dropoff_complement ?? null,
       b.dropoff_district ?? null,
       b.dropoff_city !== undefined, b.dropoff_city ?? null,
       b.dropoff_state !== undefined, b.dropoff_state?.toUpperCase() ?? null,
       b.dropoff_reference !== undefined, b.dropoff_reference ?? null,
       b.dropoff_zip_code !== undefined, b.dropoff_zip_code || null,
       b.dropoff_lat !== undefined, b.dropoff_lat ?? null,
       b.dropoff_lng !== undefined, b.dropoff_lng ?? null]));
    if (!order) throw new ApiError(404, 'order_not_found', 'Pedido aguardando chamada não encontrado.');
    return { order: publicOrder(order) };
  });

  app.post('/merchant/integration/orders/:id/call', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({
      lat: z.number().min(-90).max(90).optional(),
      lng: z.number().min(-180).max(180).optional(),
    }), req);
    const coords = b.lat != null && b.lng != null ? { lat: b.lat, lng: b.lng } : undefined;
    try {
      const out = await callIntegratedOrder(req.user!.id, id, coords);
      return { ok: true, ...out };
    } catch (e) {
      if (e instanceof ApiError) {
        await tx(req.user!.id, (db) => query(db,
          `update public.integrated_orders set call_error = $3, updated_at = now()
           where id = $1 and merchant_id = $2 and status = 'waiting'`,
          [id, req.user!.id, e.message])).catch(() => undefined);
      }
      throw e;
    }
  });

  app.post('/merchant/integration/orders/:id/discard', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    await tx(req.user!.id, async (db) => {
      // Escopo do dono no próprio update: pedido de outro lojista (ou já
      // chamado/descartado) não existe para quem pediu — 404, sem vazar
      // existência nem gerar auditoria de descarte que não aconteceu.
      const discarded = await one(db,
        `update public.integrated_orders set status = 'discarded', updated_at = now()
         where id = $1 and merchant_id = $2 and status = 'waiting' returning id`, [id, req.user!.id]);
      if (!discarded) throw new ApiError(404, 'order_not_found', 'Pedido aguardando chamada não encontrado.');
      await audit(db, req.user!.id, 'integration.order.discarded', id, {});
    });
    return { ok: true };
  });

  // Importar nota: XML colado ou chave de acesso que o lojista já tem.
  app.post('/merchant/integration/invoice', { preHandler: requireAuth('merchant') }, async (req) => {
    const b = parseBody(z.object({
      xml: z.string().max(2_000_000).optional(),
      access_key: z.string().max(60).optional(),
    }), req);
    let data;
    if (b.xml) {
      data = parseInvoiceXml(b.xml);
      if (!data) throw new ApiError(400, 'invalid_invoice_xml', 'XML não parece ser de NF-e/NFC-e.');
    } else if (b.access_key) {
      if (!validAccessKey(b.access_key)) {
        throw new ApiError(400, 'invalid_access_key', 'Chave de acesso inválida (44 dígitos com dígito verificador).');
      }
      data = parseAccessKey(b.access_key);
    } else {
      throw new ApiError(400, 'invalid_body', 'Envie o XML da nota ou a chave de acesso.');
    }
    const externalId = data.invoice_key
      ? `nota:${data.invoice_key}`
      : `nota:${data.invoice_number ?? Date.now()}`;
    const order = await tx(req.user!.id, async (db) => {
      const inserted = await one<OrderRow>(db,
        `insert into public.integrated_orders(
           merchant_id, external_order_id, source, customer_name, customer_phone,
           dropoff_address, dropoff_number, dropoff_complement, dropoff_district,
           dropoff_city, dropoff_state, total_cents, items, items_summary,
           invoice_number, invoice_key, raw)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17::jsonb)
         on conflict (merchant_id, external_order_id) do nothing returning *`,
        [req.user!.id, externalId, data.source, data.customer_name, data.customer_phone,
         data.address, data.number, data.complement, data.district, data.city, data.state,
         data.total_cents, JSON.stringify(data.items), data.items_summary,
         data.invoice_number, data.invoice_key, JSON.stringify({ invoice: data })]);
      const row = inserted ?? await one<OrderRow>(db,
        'select * from public.integrated_orders where merchant_id = $1 and external_order_id = $2',
        [req.user!.id, externalId]);
      await audit(db, req.user!.id, 'integration.invoice.imported', row!.id,
        { source: data.source, invoice_number: data.invoice_number, duplicate: !inserted });
      return { row: row!, duplicate: !inserted };
    });
    return {
      order: publicOrder(order.row), duplicate: order.duplicate,
      sefaz_note: 'Dados extraídos do XML/chave enviado. A GOLEVA não consulta a SEFAZ (isso exigiria o certificado do lojista).',
    };
  });

  // ------------------------------------------ sistema do lojista (API)
  app.post('/integration/orders', async (req, reply) => {
    const merchantId = await merchantByApiKey(req);
    const parsed = parseBody(OrderBody, req);
    const b = {
      ...parsed,
      customer: { name: '', phone: '', ...parsed.customer },
      address: { street: '', number: '', district: '', ...parsed.address },
    };
    if ((b.address.lat == null) !== (b.address.lng == null)) {
      throw new ApiError(400, 'invalid_coordinates', 'Informe lat e lng juntos, ou nenhum dos dois.');
    }
    const result = await tx(merchantId, async (db) => {
      const inserted = await one<OrderRow>(db,
        `insert into public.integrated_orders(
           merchant_id, external_order_id, source, customer_name, customer_phone,
           dropoff_address, dropoff_number, dropoff_complement, dropoff_district,
           dropoff_city, dropoff_state, dropoff_reference, dropoff_zip_code, dropoff_lat, dropoff_lng,
           total_cents, items, items_summary, invoice_number, invoice_key, category, notes, raw, call_error)
         values ($1,$2,'api',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,$22::jsonb,$23)
         on conflict (merchant_id, external_order_id) do nothing returning *`,
        [merchantId, b.external_order_id, b.customer.name || null, b.customer.phone || null,
         b.address.street || null, b.address.number || null, b.address.complement ?? null,
         b.address.district || null,
         b.address.city ?? null, b.address.state?.toUpperCase() ?? null, b.address.reference ?? null,
         b.address.zip_code || null,
         b.address.lat ?? null, b.address.lng ?? null, b.total_cents ?? null,
         JSON.stringify(b.items ?? []),
         b.items_summary ?? (b.items?.length
           ? b.items.map((i) => `${i.quantity}x ${i.name}`).join('; ').slice(0, 500) : null),
         b.invoice_number ?? null, b.invoice_key ?? null, b.category, b.notes ?? null,
         JSON.stringify(b), missingDeliveryInfo(b)]);
      const row = inserted ?? await one<OrderRow>(db,
        'select * from public.integrated_orders where merchant_id = $1 and external_order_id = $2',
        [merchantId, b.external_order_id]);
      const cfg = await one<{ auto_call: boolean }>(db,
        'select auto_call from public.merchant_integrations where merchant_id = $1', [merchantId]);
      await audit(db, merchantId, 'integration.order.received', row!.id,
        { external_order_id: b.external_order_id, duplicate: !inserted });
      return { row: row!, duplicate: !inserted, autoCall: cfg?.auto_call === true };
    });

    let deliveryId: string | null = result.row.delivery_id;
    let callError: string | null = null;
    if (result.autoCall && result.row.status === 'waiting') {
      try {
        const out = await callIntegratedOrder(merchantId, result.row.id);
        deliveryId = out.delivery_id;
      } catch (e) {
        // Chamada automática falhou (sem coordenadas/saldo): pedido fica
        // aguardando na tela do lojista, com o motivo registrado.
        callError = e instanceof Error ? e.message : 'Falha na chamada automática.';
        await tx(merchantId, (db) => query(db,
          `update public.integrated_orders set call_error = $3, updated_at = now()
           where id = $1 and merchant_id = $2`, [result.row.id, merchantId, callError]))
          .catch(() => undefined);
      }
    }
    return reply.code(result.duplicate ? 200 : 201).send({
      id: result.row.id,
      external_order_id: result.row.external_order_id,
      status: deliveryId ? 'called' : result.row.status,
      duplicate: result.duplicate,
      delivery_id: deliveryId,
      call_error: callError,
    });
  });

  app.get('/integration/orders/:externalId', async (req) => {
    const merchantId = await merchantByApiKey(req);
    const externalId = (req.params as { externalId: string }).externalId;
    const row = await tx(merchantId, (db) => one(db,
      `select o.id, o.external_order_id, o.status, o.delivery_id, o.call_error,
              d.code as delivery_code, d.status as delivery_status
       from public.integrated_orders o
       left join public.deliveries d on d.id = o.delivery_id
       where o.merchant_id = $1 and o.external_order_id = $2`, [merchantId, externalId]));
    if (!row) throw new ApiError(404, 'order_not_found', 'Pedido não encontrado.');
    return { order: row };
  });
}

/**
 * Webhook de status para o sistema do lojista: varre pedidos chamados,
 * enfileira o evento novo (uma vez por evento) e envia assinado com
 * retry e backoff. Chamado pelo worker a cada minuto.
 */
export async function processIntegrationWebhooks(): Promise<void> {
  const changed = await tx(null, (db) => query<{
    id: string; merchant_id: string; external_order_id: string;
    delivery_id: string; delivery_status: string; delivery_code: string;
    last_webhook_event: string | null;
  }>(db,
    `select o.id, o.merchant_id, o.external_order_id, o.delivery_id,
            d.status as delivery_status, d.code as delivery_code, o.last_webhook_event
     from public.integrated_orders o
     join public.deliveries d on d.id = o.delivery_id
     join public.merchant_integrations i on i.merchant_id = o.merchant_id
     where o.delivery_id is not null and i.webhook_url is not null and i.webhook_secret is not null
     order by o.updated_at desc limit 200`));
  for (const o of changed) {
    const event = webhookEventForStatus(o.delivery_status);
    if (!event || event === o.last_webhook_event) continue;
    await tx(null, async (db) => {
      await query(db,
        `insert into public.integration_webhook_deliveries(
           merchant_id, integrated_order_id, delivery_id, event, payload)
         values ($1,$2,$3,$4,$5::jsonb)
         on conflict (integrated_order_id, event) do nothing`,
        [o.merchant_id, o.id, o.delivery_id, event, JSON.stringify({
          event,
          external_order_id: o.external_order_id,
          integrated_order_id: o.id,
          delivery_id: o.delivery_id,
          delivery_code: o.delivery_code,
          delivery_status: o.delivery_status,
          occurred_at: new Date().toISOString(),
        })]);
      await query(db,
        'update public.integrated_orders set last_webhook_event = $2, updated_at = now() where id = $1',
        [o.id, event]);
    });
  }

  const due = await tx(null, (db) => query<{
    id: string; payload: unknown; attempts: number;
    webhook_url: string; webhook_secret: string;
  }>(db,
    `select w.id, w.payload, w.attempts, i.webhook_url, i.webhook_secret
     from public.integration_webhook_deliveries w
     join public.merchant_integrations i on i.merchant_id = w.merchant_id
     where w.status = 'pending' and w.next_attempt_at <= now()
       and i.webhook_url is not null and i.webhook_secret is not null
     order by w.created_at limit 50`));
  for (const w of due) {
    const body = JSON.stringify(w.payload);
    let error: string | null = null;
    try {
      await assertPublicHttpsUrl(w.webhook_url); // anti-SSRF (DNS incluído)
      const res = await fetch(w.webhook_url, {
        redirect: 'error',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-go-event': (w.payload as { event?: string }).event ?? '',
          'x-go-signature': signWebhook(w.webhook_secret, body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : 'falha de rede';
    }
    const attempts = w.attempts + 1;
    await tx(null, (db) => query(db,
      `update public.integration_webhook_deliveries set
         attempts = $2,
         status = case when $3::boolean then 'sent' when $2 >= 8 then 'failed' else 'pending' end,
         sent_at = case when $3::boolean then now() else sent_at end,
         last_error = $4,
         next_attempt_at = now() + make_interval(secs => least(3600, 60 * power(2, $2)::int))
       where id = $1`,
      [w.id, attempts, error === null, error]));
  }
}
