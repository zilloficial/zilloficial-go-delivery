// Cotação: rota real (Google Routes) + tarifa vigente do banco. Valor calculado SOMENTE aqui.
import { handler, HttpError, json, pgError, rateLimit, requireUser, serviceClient } from '../_shared/http.ts';
import { computeRoute, validLatLng } from '../_shared/routes.ts';
import { calculatePrice, type PricingSettings } from '../_shared/pricing.ts';

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const user = await requireUser(req, 'merchant');
  await rateLimit(`quote:${user.id}`, 30);
  const { pickup, dropoff } = await req.json().catch(() => ({}));
  if (!validLatLng(pickup) || !validLatLng(dropoff)) throw new HttpError(400, 'invalid_points');

  const db = serviceClient();
  const { data: settings, error: sErr } = await db.from('pricing_settings').select('*').eq('active', true).single();
  pgError(sErr);

  const route = await computeRoute(pickup, dropoff);
  if (route.distance_m > 60000) throw new HttpError(422, 'distance_too_long', 'Distância acima do limite de 60 km');
  const price = calculatePrice(route.distance_m, settings as PricingSettings);

  const { data: quote, error } = await db.from('delivery_quotes').insert({
    merchant_id: user.id,
    pickup_location: `SRID=4326;POINT(${pickup.lng} ${pickup.lat})`,
    dropoff_location: `SRID=4326;POINT(${dropoff.lng} ${dropoff.lat})`,
    distance_m: price.distance_m,
    duration_s: route.duration_s,
    route_polyline: route.polyline,
    pricing_settings_id: settings.id,
    pricing_snapshot: { ...settings, breakdown: price },
    total_cents: price.total_cents,
    platform_fee_cents: price.platform_fee_cents,
    courier_payout_cents: price.courier_payout_cents,
  }).select('id, distance_m, duration_s, route_polyline, total_cents, expires_at').single();
  pgError(error);

  return json(req, { quote });
}));
