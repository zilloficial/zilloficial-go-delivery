import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { asaasConfigured } from '../config';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import { computeRouteMulti, validLatLng } from '../geo';
import { type PricingSettings } from '../pricing';
import { effectiveCommissionBps, getMonetizationConfig, modelName } from '../monetization';
import { pickZone, priceWithZone, type DynamicsZone } from '../zones';
import { processRefunds } from '../refunds';
import { fileUrl } from '../uploads';
import { digits, pagination, parseBody, uuidParam } from './helpers';
import { ensureWooviSubaccountRow, maybeEnqueueWooviCredit, processWooviCredits, wooviFlowActive } from '../woovi';
import { evaluateSameRoute, insertIntoQueue, SAME_ROUTE_DEFAULTS } from '../sameRoute';

/** Crédito Woovi pós-entrega: enfileira na transação, processa depois
 *  sem travar a finalização (falha fica pendente com retry). */
async function enqueueWooviAfterFinish(
  db: Parameters<Parameters<typeof tx>[1]>[0], deliveryId: string,
): Promise<void> {
  // Lote múltiplo: ao acertar na última, enfileira todas as do lote.
  const rows = await query<{ id: string }>(db,
    `select o.id from public.deliveries d
       join public.deliveries o on o.batch_id = d.batch_id
      where d.id = $1 and d.batch_id is not null and o.batch_settled_at is not null
     union select $1`, [deliveryId]).catch(() => [{ id: deliveryId }]);
  for (const r of rows) await maybeEnqueueWooviCredit(db, r.id).catch(() => false);
}
function fireWooviCredit(deliveryId: string): void {
  void processWooviCredits({ deliveryId, force: true }).catch(() => undefined);
}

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
  // Sem código: confirmação é só botão do motoboy.
  proof_method: z.literal('none').optional().default('none'),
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
  // Corrida só com créditos do app (recarga Pix/cartão é no checkout InfinitePay).
  payment_method: z.literal('app_credits').optional().default('app_credits'),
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

const TERMINAL = new Set(['delivered', 'returned', 'cancelled', 'payment_failed', 'no_courier']);

/** Minimização: depois que a entrega encerra, o motoboy não precisa mais
 *  do telefone/número/complemento do destinatário nem do telefone da
 *  coleta. Rua/bairro ficam para o histórico fazer sentido. */
export function stripDeliveryForRole<T extends Record<string, unknown>>(d: T, role: string): T {
  if (role !== 'courier' || !TERMINAL.has(String(d.status))) return d;
  return {
    ...d,
    recipient_phone: null,
    dropoff_number: null,
    dropoff_complement: null,
    dropoff_reference: null,
    pickup_phone: null,
    route_polyline: null,
  };
}

export function deliveryRoutes(app: FastifyInstance): void {
  // Cotação: distância real da rota (OSRM) coleta->entrega + tabela do banco.
  // Sem rota real não há preço fictício: pede nova tentativa.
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
      if (!await one(db,"select 1 from public.merchants where id=$1 and public.merchant_approved_or_test(id)",[uid]))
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
      const zones = await query<DynamicsZone>(db,
        `select id, name, kind, center_lat, center_lng, radius_m, polygon,
                multiplier_bps, base_fare_cents, per_km_cents,
                dispatch_radius_initial_m, color, active
         from public.dynamics_zones where active`);
      const cfg = await getMonetizationConfig(db);
      // Comissão efetiva do modelo vigente (0 no assinatura/GO = 100% do
      // entregador; preservada no modelo atual de comissão).
      const settings = { ...s, platform_fee_bps: effectiveCommissionBps(cfg) };
      return { settings, maxRoute: dyn?.max_route ?? 60000, maxStops: dyn?.max_stops ?? 10, zones, cfg };
    });
    const { settings, maxRoute, maxStops, zones, cfg } = prepared;
    const stopPoints = [b.dropoff, ...(b.stops ?? [])];
    if (stopPoints.length > maxStops) {
      throw new ApiError(422, 'too_many_stops', `A rota aceita no máximo ${maxStops} paradas.`);
    }
    const route = await computeRouteMulti([b.pickup, ...stopPoints]);
    if (route.source === 'estimate') {
      throw new ApiError(503, 'route_unavailable',
        'Não foi possível calcular a rota real agora. Tente novamente em instantes.');
    }
    if (route.distance_m > maxRoute) {
      throw new ApiError(422, 'distance_too_long', `A distância passa do limite de ${Math.round(maxRoute / 1000)} km.`);
    }
    const zone = pickZone(b.pickup, zones);
    const price = priceWithZone(route.distance_m, settings, zone);
    const inserted = await tx(uid, (db) =>
      one<{ id: string }>(db,
        `insert into public.delivery_quotes(
           merchant_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, distance_m, duration_s,
           route_polyline, pricing_settings_id, pricing_snapshot, total_cents, platform_fee_cents, courier_payout_cents, stops)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14::jsonb)
         returning id`,
        [uid, b.pickup.lat, b.pickup.lng, b.dropoff.lat, b.dropoff.lng, price.distance_m, route.duration_s,
         route.polyline, settings.id,
         JSON.stringify({ ...settings, breakdown: price, monetization_model: modelName(cfg.model), route_source: route.source, legs: route.legs ?? [], stops_count: stopPoints.length,
           zone: zone ? { id: zone.id, name: zone.name, multiplier_bps: zone.multiplier_bps,
             dispatch_radius_initial_m: zone.dispatch_radius_initial_m } : null }),
         price.total_cents, price.platform_fee_cents, price.courier_payout_cents,
         JSON.stringify(stopPoints)]));
    const quote = await tx(uid, (db) =>
      one(db,
        `select id, distance_m, duration_s, route_polyline, total_cents, expires_at
         from public.delivery_quotes where id = $1`, [inserted!.id]));
    return { quote: { ...quote, platform_fee_cents: price.platform_fee_cents, courier_payout_cents: price.courier_payout_cents, route_source: route.source, legs: route.legs ?? [], stops_count: stopPoints.length, zone_name: zone?.name ?? null } };
  });

  // Cria a entrega a partir da cotação, pagando com créditos do app:
  // reserva o saldo e a busca começa na hora.
  app.post('/deliveries', { preHandler: requireAuth('merchant') }, async (req, reply) => {
    const uid = req.user!.id;
    const b = parseBody(CreateBody, req);

    const prepared = await tx(uid, async (db) => {
      await query(db, `select public.require_role('merchant')`); // conta bloqueada não opera
      if (!await one(db,"select 1 from public.merchants where id=$1 and public.merchant_approved_or_test(id) for update",[uid]))
        throw new ApiError(403,'merchant_documents','Aguarde a aprovação dos documentos da loja.');
      if (!(await hitRateLimit(db, `create-delivery:${uid}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      // Proteção contra duplo clique: mesma cotação → mesma entrega
      const existing = await one<{ id: string }>(db, 'select id from public.deliveries where quote_id = $1 and merchant_id = $2', [b.quote_id, uid]);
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
        `select 1 from public.couriers where id = $1 and public.courier_approved_or_test(id)`, [b.preferred_courier_id])) {
        throw new ApiError(404, 'courier_not_found', 'Entregador escolhido não encontrado.');
      }
      const quoteStops = (Array.isArray(quote.stops) ? quote.stops : []) as Array<{ lat: number; lng: number }>;
      const expectedStops = Math.max(quoteStops.length, 1);
      // As coordenadas das paradas precisam ser as da cotação: sem isso,
      // cotava-se uma rota curta e criava-se a entrega com paradas longe,
      // pelo preço da curta.
      const stopsMismatch = () => new ApiError(422, 'stops_mismatch',
        'As paradas não batem com a cotação. Calcule novamente.');
      if (expectedStops > 1 && (b.stops?.length ?? 0) !== expectedStops) throw stopsMismatch();
      if ((b.stops?.length ?? 0) > 0 && b.stops!.length !== expectedStops) throw stopsMismatch();
      if (b.stops?.length) {
        for (const [i, s] of b.stops.entries()) {
          const q = quoteStops[i];
          if (!validLatLng(s) || !q
            || Math.abs(s.lat - Number(q.lat)) > 1e-5
            || Math.abs(s.lng - Number(q.lng)) > 1e-5) throw stopsMismatch();
        }
      }
      return { quote };
    });
    if ('existing' in prepared && prepared.existing) return prepared.existing;
    const { quote } = prepared as Exclude<typeof prepared, { existing: unknown }>;
    // Sem promoções: a entrega nasce pelo valor cheio da cotação, com a
    // comissão que valia na cotação (modelo vigente naquele momento;
    // 0 no assinatura/GO). Desconto legado volta para a comissão.
    const legacyDiscount = Number(quote.discount_cents ?? 0);
    const totalCents = legacyDiscount > 0 && quote.original_total_cents != null
      ? Number(quote.original_total_cents) : Number(quote.total_cents);
    const platformFeeCents = Math.min(totalCents, Number(quote.platform_fee_cents ?? 0) + legacyDiscount);
    const courierPayoutCents = totalCents - platformFeeCents;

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
         courierPayoutCents, JSON.stringify(quote.pricing_snapshot), 'app_credits',
         null, 0, b.preferred_courier_id ?? null]);
      await query(db, 'update public.delivery_quotes set used_at = now() where id = $1', [quote.id]);
      // Paradas ordenadas: 01 = destino principal, depois as extras na ordem.
      const allStops = [
        { recipient_name: b.recipient.name, recipient_phone: b.recipient.phone, address: b.dropoff.address,
          number: b.dropoff.number, complement: b.dropoff.complement ?? null, district: b.dropoff.district,
          city: b.dropoff.city ?? null, state: b.dropoff.state?.toUpperCase() ?? null,
          reference: b.dropoff.reference ?? null, lat: Number(quote.dropoff_lat), lng: Number(quote.dropoff_lng),
          order_number: b.package.order_number ?? null, notes: null as string | null },
        // Coordenadas vêm da cotação (validadas acima), não do cliente.
        ...(b.stops ?? []).slice(1).map((x, i) => {
          const q = (Array.isArray(quote.stops) ? quote.stops : [])[i + 1] as
            { lat: number; lng: number } | undefined;
          return {
            recipient_name: x.recipient_name, recipient_phone: x.recipient_phone ?? null, address: x.address,
            number: x.number ?? null, complement: x.complement ?? null, district: x.district ?? null,
            city: x.city ?? null, state: x.state?.toUpperCase() ?? null, reference: x.reference ?? null,
            lat: Number(q?.lat ?? x.lat), lng: Number(q?.lng ?? x.lng),
            order_number: x.order_number ?? null, notes: x.notes ?? null,
          };
        }),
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
      {
        // Reserva atômica (lock na carteira): verifica o saldo DISPONÍVEL
        // (total − reservado) e reserva o valor; débito definitivo só na
        // conclusão, cancelamento libera. Sem uso simultâneo do mesmo saldo.
        await query(db,
          `insert into public.merchant_credit_wallets(merchant_id) values ($1) on conflict (merchant_id) do nothing`, [uid]);
        const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
          'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1 for update', [uid]);
        const balance = Number(wallet?.balance_cents ?? 0);
        const reservedBefore = Number(wallet?.reserved_cents ?? 0);
        const available = balance - reservedBefore;
        if (available < totalCents) {
          const fmt = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
          throw new ApiError(422, 'insufficient_credits',
            `Saldo insuficiente: você tem ${fmt(available)} em créditos disponíveis e a corrida custa ${fmt(totalCents)}. Faltam ${fmt(totalCents - available)} — recarregue sua carteira para voltar a chamar motoboy.`);
        }
        const reservedAfter = reservedBefore + totalCents;
        await query(db,
          'update public.merchant_credit_wallets set reserved_cents = $2, updated_at = now() where merchant_id = $1',
          [uid, reservedAfter]);
        await query(db,
          `insert into public.delivery_credit_reservations(delivery_id, merchant_id, amount_cents)
           values ($1, $2, $3)`, [d!.id, uid, totalCents]);
        const pay = await one<PaymentRow>(db,
          `insert into public.payments(delivery_id, merchant_id, provider, environment, method, amount_cents, status, confirmed_at, idempotency_key)
           values ($1, $2, 'app_credits', 'app_credits', 'app_credits', $3, 'confirmed', now(), $4) returning *`,
          [d!.id, uid, totalCents, `create:${d!.id}`]);
        await query(db,
          `insert into public.merchant_credit_transactions(merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, created_by, idempotency_key)
           values ($1, $2, 'delivery_reserve', 0, $3, $4, $1, $5)`,
          [uid, d!.id, balance, `Reserva da corrida ${d!.code} (débito na conclusão)`, `credit-reserve:${d!.id}`]);
        await query(db,
          `insert into public.financial_transactions(merchant_id, delivery_id, payment_id, kind, amount_cents, idempotency_key, description)
           values ($1, $2, $3, 'merchant_charge', $4, $5, $6) on conflict (idempotency_key) do nothing`,
          [uid, d!.id, pay!.id, totalCents, `charge:${pay!.id}`, `Pagamento entrega ${d!.code} (créditos)`]);
        await query(db,
          `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
           values ($1, 'delivery.create', 'deliveries', $2, $3::jsonb)`,
          [uid, d!.id, JSON.stringify({ total_cents: totalCents, payment_method: 'app_credits', credit_balance_cents: balance, credit_reserved_cents: reservedAfter })]);
        await query(db, `select public.start_search($1, 'payment_confirmed')`, [d!.id]);
        return { ...d!, creditPayment: pay, creditBalanceAfter: balance - reservedAfter, creditReserved: reservedAfter, creditTotal: balance };
      }
    });

    const d = delivery as typeof delivery & {
      creditPayment: PaymentRow; creditBalanceAfter: number; creditReserved: number; creditTotal: number;
    };
    return reply.code(201).send({
      delivery_id: delivery.id, payment: publicPayment(d.creditPayment),
      credit_balance_cents: d.creditBalanceAfter,
      available_cents: d.creditBalanceAfter,
      reserved_cents: d.creditReserved,
      total_balance_cents: d.creditTotal,
    });
  });

  // -------------------------------------------------------------------
  // Adicionar entrega na mesma rota (regra do Zill, 2026-12-17): com uma
  // entrega aceita/carregando, o lojista acrescenta outra para o MESMO
  // entregador se o destino novo ficar na mesma rota (trecho adicional
  // até 1 km ou 20% da rota, configurável). Preço pelo trecho adicional
  // com o mínimo da tabela; entra na fila ordenada sem quebrar o relógio
  // da entrega da vez; o entregador pode recusar só a adicionada antes
  // da coleta (release → busca normal, sem nova cobrança).
  const ANCHOR_STATUSES = ['courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff'];

  async function loadAnchor(db: Parameters<Parameters<typeof tx>[1]>[0], anchorId: string, uid: string) {
    const anchor = await one<Record<string, unknown> & {
      id: string; code: string; status: string; courier_id: string | null;
      pickup_name: string; pickup_phone: string | null; pickup_address: string;
      pickup_lat: number; pickup_lng: number; pickup_notes: string | null;
      dropoff_lat: number; dropoff_lng: number; distance_m: number;
    }>(db, 'select * from public.deliveries where id = $1 and merchant_id = $2 for update', [anchorId, uid]);
    if (!anchor) throw new ApiError(404, 'delivery_not_found', 'Entrega não encontrada.');
    if (!anchor.courier_id || !ANCHOR_STATUSES.includes(anchor.status)) {
      throw new ApiError(409, 'invalid_status',
        'Só dá para adicionar na mesma rota com o entregador já aceito e a entrega em andamento.');
    }
    const active = await query<{ id: string; queue_position: number | null }>(db,
      `select id, queue_position from public.deliveries
        where courier_id = $1 and public.is_active_status(status)
        order by queue_position asc nulls last, created_at asc`, [anchor.courier_id]);
    const maxRow = await one<{ max: number }>(db, 'select public.max_active_deliveries() as max');
    if (active.length >= (maxRow?.max ?? 3)) {
      throw new ApiError(409, 'courier_busy',
        'O entregador já está com o limite de entregas em andamento. Chame outro motoboy para esta.');
    }
    // Destino final da rota atual (última parada, se for rota com paradas).
    const lastStop = await one<{ lat: number; lng: number }>(db,
      'select lat, lng from public.delivery_stops where delivery_id = $1 order by seq desc limit 1',
      [anchorId]);
    return {
      anchor, active,
      pickup: { lat: Number(anchor.pickup_lat), lng: Number(anchor.pickup_lng) },
      finalDest: lastStop
        ? { lat: Number(lastStop.lat), lng: Number(lastStop.lng) }
        : { lat: Number(anchor.dropoff_lat), lng: Number(anchor.dropoff_lng) },
    };
  }

  app.post('/deliveries/:id/add-to-route/quote', { preHandler: requireAuth('merchant') }, async (req) => {
    const anchorId = uuidParam(req);
    const uid = req.user!.id;
    const b = parseBody(z.object({
      dropoff: z.object({ lat: z.number(), lng: z.number() }),
    }), req);
    if (!validLatLng(b.dropoff)) throw new ApiError(400, 'invalid_points', 'Destino inválido.');
    const prepared = await tx(uid, async (db) => {
      await query(db, `select public.require_role('merchant')`);
      if (!await one(db, "select 1 from public.merchants where id=$1 and public.merchant_approved_or_test(id)", [uid]))
        throw new ApiError(403, 'merchant_documents', 'Aguarde a aprovação dos documentos da loja.');
      if (!(await hitRateLimit(db, `add-route-quote:${uid}`, 30))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const ctx = await loadAnchor(db, anchorId, uid);
      const s = await one<PricingSettings & { id: string }>(
        db, 'select * from public.pricing_settings where active');
      if (!s) throw new ApiError(503, 'integration_not_configured', 'Tarifa não configurada.');
      const tol = await one<{ max_extra_m: number; max_extra_pct: number }>(db,
        `select public.setting_int('same_route_max_extra_m', ${SAME_ROUTE_DEFAULTS.maxExtraM}) as max_extra_m,
                public.setting_int('same_route_max_extra_pct', ${SAME_ROUTE_DEFAULTS.maxExtraPct}) as max_extra_pct`);
      const zones = await query<DynamicsZone>(db,
        `select id, name, kind, center_lat, center_lng, radius_m, polygon,
                multiplier_bps, base_fare_cents, per_km_cents,
                dispatch_radius_initial_m, color, active
         from public.dynamics_zones where active`);
      const cfg = await getMonetizationConfig(db);
      const settings = { ...s, platform_fee_bps: effectiveCommissionBps(cfg) };
      return { ...ctx, settings, zones, cfg, tol };
    });
    const { anchor, pickup, finalDest, settings, zones, cfg, tol } = prepared;
    const [own, viaNewFirst, viaAnchorFirst] = await Promise.all([
      computeRouteMulti([pickup, b.dropoff]),
      computeRouteMulti([pickup, b.dropoff, finalDest]),
      computeRouteMulti([pickup, finalDest, b.dropoff]),
    ]);
    if ([own, viaNewFirst, viaAnchorFirst].some((r) => r.source === 'estimate')) {
      throw new ApiError(503, 'route_unavailable',
        'Não foi possível calcular a rota real agora. Tente novamente em instantes.');
    }
    const result = evaluateSameRoute({
      baseDistanceM: Number(anchor.distance_m),
      viaNewFirstM: viaNewFirst.distance_m,
      viaAnchorFirstM: viaAnchorFirst.distance_m,
      maxExtraM: tol?.max_extra_m ?? SAME_ROUTE_DEFAULTS.maxExtraM,
      maxExtraPct: tol?.max_extra_pct ?? SAME_ROUTE_DEFAULTS.maxExtraPct,
    });
    if (!result.sameRoute) {
      return {
        same_route: false,
        extra_m: result.extraM,
        allowed_extra_m: result.allowedExtraM,
        combined_distance_m: result.combinedDistanceM,
        message: 'Este destino sai da rota atual do entregador. Chame outro motoboy para esta entrega.',
      };
    }
    // Preço pelo trecho adicional (mínimo da tabela): não cobra duas
    // vezes o trecho já pago e o entregador recebe pelo desvio real.
    const zone = pickZone(pickup, zones);
    const price = priceWithZone(result.extraM, settings, zone);
    const inserted = await tx(uid, (db) =>
      one<{ id: string }>(db,
        `insert into public.delivery_quotes(
           merchant_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, distance_m, duration_s,
           route_polyline, pricing_settings_id, pricing_snapshot, total_cents, platform_fee_cents, courier_payout_cents, stops)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14::jsonb)
         returning id`,
        [uid, pickup.lat, pickup.lng, b.dropoff.lat, b.dropoff.lng, own.distance_m, own.duration_s,
         own.polyline, settings.id,
         JSON.stringify({ ...settings, breakdown: price, monetization_model: modelName(cfg.model),
           route_source: own.source, stops_count: 1,
           same_route: { anchor_delivery_id: anchor.id, anchor_code: anchor.code,
             extra_m: result.extraM, allowed_extra_m: result.allowedExtraM,
             combined_distance_m: result.combinedDistanceM, insertion: result.insertion,
             base_distance_m: Number(anchor.distance_m), own_distance_m: own.distance_m,
             fare_basis: 'extra_distance' },
           zone: zone ? { id: zone.id, name: zone.name, multiplier_bps: zone.multiplier_bps,
             dispatch_radius_initial_m: zone.dispatch_radius_initial_m } : null }),
         price.total_cents, price.platform_fee_cents, price.courier_payout_cents,
         JSON.stringify([b.dropoff])]));
    const quote = await tx(uid, (db) =>
      one(db,
        `select id, distance_m, duration_s, route_polyline, total_cents, expires_at
         from public.delivery_quotes where id = $1`, [inserted!.id]));
    return {
      same_route: true,
      extra_m: result.extraM,
      allowed_extra_m: result.allowedExtraM,
      combined_distance_m: result.combinedDistanceM,
      insertion: result.insertion,
      quote: { ...quote, platform_fee_cents: price.platform_fee_cents,
        courier_payout_cents: price.courier_payout_cents, zone_name: zone?.name ?? null },
    };
  });

  const AddToRouteBody = z.object({
    quote_id: z.string().uuid(),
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
      lat: z.number(), lng: z.number(),
    }),
    package: z.object({
      category: z.enum(['food', 'documents', 'medicine', 'small_parcel', 'other']),
      size: z.enum(['small', 'medium', 'large']),
      notes: z.string().max(500).optional(),
      order_number: z.string().max(60).optional(),
    }),
  });

  app.post('/deliveries/:id/add-to-route', { preHandler: requireAuth('merchant') }, async (req, reply) => {
    const anchorId = uuidParam(req);
    const uid = req.user!.id;
    const b = parseBody(AddToRouteBody, req);
    const created = await tx(uid, async (db) => {
      await query(db, `select public.require_role('merchant')`);
      if (!await one(db, "select 1 from public.merchants where id=$1 and public.merchant_approved_or_test(id) for update", [uid]))
        throw new ApiError(403, 'merchant_documents', 'Aguarde a aprovação dos documentos da loja.');
      if (!(await hitRateLimit(db, `add-route:${uid}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const existing = await one<{ id: string; code: string; queue_position: number | null }>(db,
        'select id, code, queue_position from public.deliveries where quote_id = $1 and merchant_id = $2',
        [b.quote_id, uid]);
      if (existing) return { ...existing, duplicate: true };
      const { anchor, active } = await loadAnchor(db, anchorId, uid);
      const quote = await one<Record<string, unknown> & { expires_at: Date; total_cents: number }>(
        db, 'select * from public.delivery_quotes where id = $1 and merchant_id = $2 for update',
        [b.quote_id, uid]);
      if (!quote) throw new ApiError(404, 'quote_not_found', 'Cotação não encontrada.');
      if (new Date(quote.expires_at).getTime() < Date.now() || quote.used_at) {
        throw new ApiError(410, 'quote_expired', 'A cotação expirou. Calcule novamente.');
      }
      const snap = (quote.pricing_snapshot ?? {}) as Record<string, unknown>;
      const sameRoute = (snap.same_route ?? {}) as Record<string, unknown>;
      if (sameRoute.anchor_delivery_id !== anchorId) {
        throw new ApiError(422, 'stops_mismatch', 'Esta cotação não é desta rota. Calcule novamente.');
      }
      if (!validLatLng(b.dropoff)
        || Math.abs(b.dropoff.lat - Number(quote.dropoff_lat)) > 1e-5
        || Math.abs(b.dropoff.lng - Number(quote.dropoff_lng)) > 1e-5) {
        throw new ApiError(422, 'stops_mismatch', 'O destino não bate com a cotação. Calcule novamente.');
      }
      const totalCents = Number(quote.total_cents);
      const platformFeeCents = Math.min(totalCents, Number(quote.platform_fee_cents ?? 0));
      const courierPayoutCents = totalCents - platformFeeCents;
      const d = await one<{ id: string; code: string }>(db,
        `insert into public.deliveries(
           merchant_id, courier_id, quote_id, status, assigned_at, added_to_delivery_id,
           pickup_name, pickup_phone, pickup_address, pickup_lat, pickup_lng, pickup_notes,
           recipient_name, recipient_phone, dropoff_address, dropoff_number, dropoff_complement, dropoff_district,
           dropoff_city, dropoff_state, dropoff_reference, dropoff_lat, dropoff_lng,
           package_category, package_size, package_notes, merchant_order_number, proof_method,
           distance_m, duration_s, route_polyline, price_total_cents, platform_fee_cents, courier_payout_cents,
           pricing_snapshot, payment_method, promotion_id, discount_cents)
         values ($1,$2,$3,'courier_assigned',now(),$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,'none',$26,$27,$28,$29,$30,$31,$32::jsonb,'app_credits',null,0)
         returning id, code`,
        [uid, anchor.courier_id, quote.id, anchor.id,
         anchor.pickup_name, anchor.pickup_phone, anchor.pickup_address,
         quote.pickup_lat, quote.pickup_lng, anchor.pickup_notes,
         b.recipient.name, b.recipient.phone, b.dropoff.address, b.dropoff.number,
         b.dropoff.complement ?? null, b.dropoff.district, b.dropoff.city ?? null,
         b.dropoff.state?.toUpperCase() ?? null, b.dropoff.reference ?? null,
         quote.dropoff_lat, quote.dropoff_lng,
         b.package.category, b.package.size, b.package.notes ?? null,
         b.package.order_number ?? null,
         quote.distance_m, quote.duration_s, quote.route_polyline, totalCents,
         platformFeeCents, courierPayoutCents, JSON.stringify(quote.pricing_snapshot)]);
      await query(db, 'update public.delivery_quotes set used_at = now() where id = $1', [quote.id]);
      // Fila ordenada: renumera as ativas do entregador com a adicionada na
      // posição geográfica (antes/depois da âncora). leg_started_at de quem
      // está carregando não é tocado: relógio e rota da vez intactos.
      const ordered = insertIntoQueue(
        active.map((x) => x.id), anchor.id, d!.id,
        sameRoute.insertion === 'before_anchor' ? 'before_anchor' : 'after_anchor');
      for (const [i, deliveryId] of ordered.entries()) {
        await query(db, 'update public.deliveries set queue_position = $2 where id = $1',
          [deliveryId, i + 1]);
      }
      const queuePosition = ordered.indexOf(d!.id) + 1;
      await query(db,
        `insert into public.delivery_status_history(delivery_id, event, actor_id, actor_role, reason, metadata)
         values ($1, 'created', $2, 'merchant', $3, $4::jsonb)`,
        [d!.id, uid, `Adicionada na mesma rota da entrega ${anchor.code}`,
         JSON.stringify({ added_to_delivery_id: anchor.id, anchor_code: anchor.code,
           extra_m: sameRoute.extra_m, insertion: sameRoute.insertion, queue_position: queuePosition })]);
      // Reserva de créditos igual à chamada normal (débito na conclusão).
      await query(db,
        `insert into public.merchant_credit_wallets(merchant_id) values ($1) on conflict (merchant_id) do nothing`, [uid]);
      const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
        'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1 for update', [uid]);
      const balance = Number(wallet?.balance_cents ?? 0);
      const reservedBefore = Number(wallet?.reserved_cents ?? 0);
      const available = balance - reservedBefore;
      if (available < totalCents) {
        const fmt = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        throw new ApiError(422, 'insufficient_credits',
          `Saldo insuficiente: você tem ${fmt(Math.max(available, 0))} em créditos disponíveis e esta entrega custa ${fmt(totalCents)}.`);
      }
      const reservedAfter = reservedBefore + totalCents;
      await query(db,
        'update public.merchant_credit_wallets set reserved_cents = $2, updated_at = now() where merchant_id = $1',
        [uid, reservedAfter]);
      await query(db,
        `insert into public.delivery_credit_reservations(delivery_id, merchant_id, amount_cents)
         values ($1, $2, $3)`, [d!.id, uid, totalCents]);
      const pay = await one<PaymentRow>(db,
        `insert into public.payments(delivery_id, merchant_id, provider, environment, method, amount_cents, status, confirmed_at, idempotency_key)
         values ($1, $2, 'app_credits', 'app_credits', 'app_credits', $3, 'confirmed', now(), $4) returning *`,
        [d!.id, uid, totalCents, `create:${d!.id}`]);
      await query(db,
        `insert into public.merchant_credit_transactions(merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, created_by, idempotency_key)
         values ($1, $2, 'delivery_reserve', 0, $3, $4, $1, $5)`,
        [uid, d!.id, balance, `Reserva da corrida ${d!.code} (débito na conclusão)`, `credit-reserve:${d!.id}`]);
      await query(db,
        `insert into public.financial_transactions(merchant_id, delivery_id, payment_id, kind, amount_cents, idempotency_key, description)
         values ($1, $2, $3, 'merchant_charge', $4, $5, $6) on conflict (idempotency_key) do nothing`,
        [uid, d!.id, pay!.id, totalCents, `charge:${pay!.id}`, `Pagamento entrega ${d!.code} (créditos)`]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'delivery.add_to_route', 'deliveries', $2, $3::jsonb)`,
        [uid, d!.id, JSON.stringify({ anchor_delivery_id: anchor.id, anchor_code: anchor.code,
          courier_id: anchor.courier_id, total_cents: totalCents, extra_m: sameRoute.extra_m,
          insertion: sameRoute.insertion, queue_position: queuePosition })]);
      await query(db, 'select public.notify_user($1, $2, $3, $4, $5::jsonb)',
        [anchor.courier_id, 'delivery_added_to_route', 'Nova entrega adicionada na sua rota',
         `A loja adicionou a entrega ${d!.code} na mesma rota da ${anchor.code}, na posição ${queuePosition}ª da fila. Colete na loja e siga a ordem. Se não puder fazer esta, recuse só ela no app, sem penalidade.`,
         JSON.stringify({ delivery_id: d!.id, anchor_delivery_id: anchor.id })]);
      return { id: d!.id, code: d!.code, queue_position: queuePosition, duplicate: false,
        payment: publicPayment(pay), available_cents: balance - reservedAfter };
    });
    return reply.code(created.duplicate ? 200 : 201).send({
      delivery_id: created.id, code: created.code,
      queue_position: created.queue_position,
      payment: 'payment' in created ? created.payment : null,
      available_cents: 'available_cents' in created ? created.available_cents : null,
    });
  });

  app.get('/deliveries', { preHandler: requireAuth() }, async (req) => {
    const { limit, offset } = pagination(req, 50);
    const status = (req.query as Record<string, string | undefined>).status;
    const col = req.user!.role === 'merchant' ? 'merchant_id' : 'courier_id';
    const deliveries = await tx(req.user!.id, (db) =>
      query<Record<string, unknown>>(db,
        `select * from public.deliveries where ${col} = $1 ${status ? 'and status = $4::public.delivery_status' : ''}
         order by created_at desc limit $2 offset $3`,
        status ? [req.user!.id, limit, offset, status] : [req.user!.id, limit, offset]));
    return { deliveries: deliveries.map((d) => stripDeliveryForRole(d, req.user!.role)) };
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
        ? publicPayment(rawPayment)
        : rawPayment && { id: rawPayment.id, status: rawPayment.status, method: rawPayment.method, amount_cents: rawPayment.amount_cents };
      const courierInfo = req.user!.role === 'merchant'
        ? await one(db, 'select * from public.delivery_courier_info($1)', [id])
        : null;
      const stops = await query(db,
        'select * from public.delivery_stops where delivery_id = $1 order by seq', [id]);
      const proof = await one<{ kind: string; storage_path: string | null; created_at: Date }>(
        db, 'select kind, storage_path, created_at from public.delivery_proofs where delivery_id = $1', [id]);
      const terminalCourier = req.user!.role === 'courier' && TERMINAL.has(String(delivery.status));
      // Lote múltiplo: valores individuais + total (débito único no fim).
      const batchItems = delivery.batch_id ? await query<{
        id: string; code: string; status: string; queue_position: number | null;
        price_total_cents: number; courier_payout_cents: number;
        batch_deferred_at: string | null; batch_settled_at: string | null;
      }>(db,
        `select id, code, status, queue_position, price_total_cents,
                courier_payout_cents, batch_deferred_at, batch_settled_at
           from public.deliveries where batch_id = $1
          order by queue_position asc nulls last, created_at asc`,
        [delivery.batch_id]) : [];
      const payable = batchItems.filter((i) =>
        i.status !== 'cancelled' || i.batch_deferred_at != null);
      const batch = batchItems.length > 1 ? {
        id: delivery.batch_id,
        items: batchItems,
        total_cents: payable.reduce((s, i) => s + Number(i.price_total_cents), 0),
        payout_total_cents: payable.reduce((s, i) => s + Number(i.courier_payout_cents), 0),
        settled: payable.every((i) => i.batch_settled_at != null),
      } : null;
      return {
        batch,
        delivery: stripDeliveryForRole(delivery, req.user!.role),
        stops: terminalCourier
          ? stops.map((s: Record<string, unknown>) => ({ ...s, number: null, complement: null, recipient_phone: null }))
          : stops,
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
      one<{ result: { refund_id: string | null; credits_refunded?: boolean } }>(db,
        'select public.merchant_cancel_delivery($1, $2) as result', [id, b.reason]));
    let refund = 'none';
    if (row?.result.refund_id) {
      refund = 'requested';
      if (asaasConfigured()) {
        const n = await processRefunds(id);
        refund = n > 0 ? 'sent' : 'requested';
      }
    }
    return { cancelled: true, refund: row?.result.credits_refunded ? 'credits' : refund };
  });

  app.post('/deliveries/:id/retry-search', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    await tx(req.user!.id, (db) => query(db, 'select public.merchant_retry_search($1)', [id]));
    return { ok: true };
  });

  app.post('/deliveries/:id/confirm-return', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    await tx(req.user!.id, async (db) => {
      await query(db, 'select public.merchant_confirm_return($1)', [id]);
      await enqueueWooviAfterFinish(db, id);
    });
    fireWooviCredit(id);
    return { ok: true };
  });

  app.post('/deliveries/:id/advance', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ to: z.enum(['arrived_pickup', 'picked_up', 'arrived_dropoff']) }), req);
    const row = await tx(req.user!.id, (db) =>
      one<{ status: string }>(db, 'select public.courier_advance($1, $2::public.delivery_status) as status', [id, b.to]));
    return { status: row?.status };
  });

  app.post('/deliveries/:id/confirm-photo', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({
      path: z.string().max(300).optional(),
      storage_path: z.string().max(300).optional(),
    }), req);
    const path = b.path ?? b.storage_path;
    if (!path) throw new ApiError(400, 'invalid_body', 'Informe o caminho da foto.');
    await tx(req.user!.id, async (db) => {
      await query(db, 'select public.confirm_delivery_with_photo($1, $2)', [id, path]);
      await enqueueWooviAfterFinish(db, id);
    });
    fireWooviCredit(id);
    return { ok: true };
  });

  // Confirmação simples, sem código: só o botão do motoboy.
  app.post('/deliveries/:id/confirm', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const row = await tx(req.user!.id, async (db) => {
      const r = await one<{ confirmed: boolean }>(db, 'select public.confirm_delivery_simple($1) as confirmed', [id]);
      await enqueueWooviAfterFinish(db, id);
      return r;
    });
    fireWooviCredit(id);
    return { confirmed: row?.confirmed === true };
  });

  // Confirma a próxima parada da rota (na ordem 01, 02, 03...).
  app.post('/deliveries/:id/stops/:seq/confirm', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const seq = Number((req.params as { seq: string }).seq);
    if (!Number.isInteger(seq) || seq < 1) throw new ApiError(400, 'invalid_stop', 'Parada inválida.');
    const row = await tx(req.user!.id, async (db) => {
      const r = await one<{ result: { seq: number; remaining: number; finished: boolean } }>(
        db, 'select public.confirm_delivery_stop($1, $2) as result', [id, seq]);
      if (r?.result?.finished) await enqueueWooviAfterFinish(db, id);
      return r;
    });
    if (row?.result?.finished) fireWooviCredit(id);
    return row?.result;
  });

  // Conclusão física após cancelamento por prazo/desvio: sem pagamento,
  // sem desfazer o estorno — só fecha o ciclo e avisa o lojista.
  app.post('/deliveries/:id/confirm-physical', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const row = await tx(req.user!.id, (db) =>
      one<{ ok: boolean }>(db, 'select public.courier_confirm_physical_delivery($1) as ok', [id]));
    return { ok: row?.ok === true };
  });

  // Justificativa de desvio (blitz/acidente/rua fechada): foto obrigatória
  // já enviada ao bucket delivery-proofs; vira chamado ao suporte.
  app.post('/deliveries/:id/route-justification', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({
      reason: z.enum(['blitz', 'acidente', 'rua_fechada', 'outro']),
      statement: z.string().trim().min(10).max(1000),
      photo_path: z.string().min(1).max(300),
    }), req);
    const row = await tx(req.user!.id, async (db) => {
      const r = await one<{ id: string }>(db,
        'select public.courier_open_route_justification($1, $2, $3, $4) as id',
        [id, b.reason, b.statement, b.photo_path]);
      const admins = await query<{ user_id: string }>(db,
        'select user_id from public.admin_members where active');
      for (const a of admins) {
        await query(db, 'select public.notify_user($1, $2, $3, $4, $5::jsonb)',
          [a.user_id, 'route_justification', 'Justificativa de desvio para analisar',
           'Um entregador justificou desvio de rota com foto. Analise em Suporte.',
           JSON.stringify({ delivery_id: id, justification_id: r?.id })]);
      }
      return r;
    });
    return { id: row?.id, status: 'pending' };
  });

  // Fila do suporte: justificativas de desvio com trilha da entrega.
  app.get('/admin/route-justifications', { preHandler: requireAuth('admin') }, async (req) => {
    const rows = await tx(req.user!.id, (db) => query(db,
      `select j.*, d.code as delivery_code, d.status as delivery_status,
              d.cancel_kind, d.cancel_reason, d.distance_m, d.route_ridden_m,
              d.route_deviation_max_m, d.price_total_cents, d.courier_payout_cents,
              d.picked_up_at, d.leg_started_at, d.cancelled_at,
              pm.full_name as merchant_name, pc.full_name as courier_name
         from public.route_justifications j
         join public.deliveries d on d.id = j.delivery_id
         left join public.profiles pm on pm.id = d.merchant_id
         left join public.profiles pc on pc.id = j.courier_id
        order by (j.status = 'pending') desc, j.created_at desc
        limit 100`));
    return { justifications: rows };
  });

  app.post('/admin/route-justifications/:id/decide', { preHandler: requireAuth('admin') }, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({
      approve: z.boolean(),
      note: z.string().max(500).optional(),
    }), req);
    const row = await tx(req.user!.id, async (db) => {
      const r = await one<{ result: { status: string; paid: boolean } }>(db,
        'select public.decide_route_justification($1, $2, $3) as result',
        [id, b.approve, b.note ?? null]);
      if (r?.result?.paid) {
        // Entrega cancelada aprovada depois: o crédito Woovi entra na
        // mesma fila (o enqueue normal só aceita delivered/returned).
        const j = await one<{ delivery_id: string; courier_id: string; courier_payout_cents: number }>(db,
          `select j.delivery_id, d.courier_id, d.courier_payout_cents
             from public.route_justifications j
             join public.deliveries d on d.id = j.delivery_id where j.id = $1`, [id]);
        if (j && await wooviFlowActive(db)) {
          await ensureWooviSubaccountRow(db, j.courier_id);
          await query(db,
            `insert into public.woovi_delivery_credits
               (delivery_id, courier_id, amount_cents, gross_amount_cents, status, description)
             values ($1, $2, $3, $3, 'pendente', 'Desvio justificado aprovado')
             on conflict (delivery_id) do nothing`,
            [j.delivery_id, j.courier_id, j.courier_payout_cents]);
        }
      }
      return r;
    });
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
