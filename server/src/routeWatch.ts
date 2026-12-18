// Monitoramento da rota obrigatória: chamado a cada GPS do entregador.
// Só age em entrega 'picked_up' (carregando). Aviso e cancelamento são
// funções do banco (notificação, estorno e auditoria numa transação só).
import { one, query, type Db } from './db';
import { computeRoute } from './geo';
import {
  DEVIATION_DEFAULTS, decodePolyline, evaluateDeviation,
  type DeviationConfig, type DeviationState, type GpsPoint,
} from './routeDeviation';

interface WatchRow {
  id: string; code: string; distance_m: number; route_polyline: string | null;
  route_deviation_since: string | null; route_deviation_warned_at: string | null;
  route_deviation_points: number; route_deviation_max_m: number;
  route_ridden_m: number; route_last_lat: number | null; route_last_lng: number | null;
  queue_position: number | null; leg_route_polyline: string | null;
  leg_origin_lat: number | null; leg_origin_lng: number | null;
  dropoff_lat: number; dropoff_lng: number;
}

async function loadConfig(db: Db): Promise<DeviationConfig> {
  const rows = await query<{ key: string; value: unknown }>(db,
    `select key, value from public.app_settings where key like 'route_deviation_%'`);
  const get = (k: string, def: number) => {
    const r = rows.find((x) => x.key === k);
    const n = r ? Number(r.value) : NaN;
    return Number.isFinite(n) && n > 0 ? n : def;
  };
  return {
    toleranceM: get('route_deviation_tolerance_m', DEVIATION_DEFAULTS.toleranceM),
    warnAfterS: get('route_deviation_warn_after_s', DEVIATION_DEFAULTS.warnAfterS),
    cancelAfterWarnS: get('route_deviation_cancel_after_s', DEVIATION_DEFAULTS.cancelAfterWarnS),
    maxAccuracyM: get('route_deviation_max_accuracy_m', DEVIATION_DEFAULTS.maxAccuracyM),
    minPoints: get('route_deviation_min_points', DEVIATION_DEFAULTS.minPoints),
  };
}

export async function watchCourierRoute(
  db: Db, courierId: string, point: GpsPoint, nowMs = Date.now(),
): Promise<Array<{ deliveryId: string; action: 'warn' | 'cancel' }>> {
  const rows = await query<WatchRow>(db,
    // Só a entrega da vez (cabeça da fila) é monitorada: rota e relógio
    // são por perna, na ordem da fila.
    `select id, code, distance_m, route_polyline, route_deviation_since,
            route_deviation_warned_at, route_deviation_points, route_deviation_max_m,
            route_ridden_m, route_last_lat, route_last_lng,
            queue_position, leg_route_polyline, leg_origin_lat, leg_origin_lng,
            dropoff_lat, dropoff_lng
       from public.deliveries
      where courier_id = $1 and status = 'picked_up'
      order by (leg_started_at is null), queue_position asc nulls last, picked_up_at asc
      limit 1 for update`,
    [courierId]);
  if (!rows.length) return [];
  // Coleta autorizada da entrega adicionada na mesma rota: ir até a loja
  // buscar a adicionada não é desvio. Enquanto ela aguarda coleta, o
  // episódio de desvio da entrega da vez fica pausado/zerado (o relógio
  // de 30 min dela continua correndo normalmente).
  const pendingPickup = await one<{ id: string }>(db,
    `select id from public.deliveries
      where courier_id = $1 and added_to_delivery_id = $2
        and status in ('courier_assigned', 'arrived_pickup')
      limit 1`, [courierId, rows[0].id]);
  if (pendingPickup) {
    await query(db,
      `update public.deliveries
          set route_deviation_since = null, route_deviation_warned_at = null,
              route_deviation_points = 0, route_deviation_max_m = 0,
              route_last_lat = $2, route_last_lng = $3
        where id = $1`,
      [rows[0].id, point.lat, point.lng]);
    return [];
  }
  const cfg = await loadConfig(db);
  const actions: Array<{ deliveryId: string; action: 'warn' | 'cancel' }> = [];

  for (const d of rows) {
    const prev: DeviationState = {
      sinceMs: d.route_deviation_since ? new Date(d.route_deviation_since).getTime() : null,
      warnedAtMs: d.route_deviation_warned_at ? new Date(d.route_deviation_warned_at).getTime() : null,
      points: d.route_deviation_points,
      maxOffRouteM: d.route_deviation_max_m,
      riddenM: d.route_ridden_m,
      last: d.route_last_lat != null && d.route_last_lng != null
        ? { lat: d.route_last_lat, lng: d.route_last_lng } : null,
    };
    // Perna atual: 1ª usa a rota cobrada (coleta->cliente); seguintes usam
    // a rota da origem da perna (entrega anterior) até este cliente,
    // calculada uma vez e guardada. Sem OSRM, linha reta origem->destino.
    let route = decodePolyline(d.leg_route_polyline ?? d.route_polyline);
    if (!d.leg_route_polyline && d.leg_origin_lat != null && d.leg_origin_lng != null
        && (d.queue_position ?? 1) > 1) {
      const origin = { lat: d.leg_origin_lat, lng: d.leg_origin_lng };
      const dest = { lat: d.dropoff_lat, lng: d.dropoff_lng };
      const leg = await computeRoute(origin, dest).catch(() => null);
      route = leg?.polyline ? decodePolyline(leg.polyline) : [origin, dest];
      if (leg?.polyline) {
        await query(db, 'update public.deliveries set leg_route_polyline = $2 where id = $1',
          [d.id, leg.polyline]);
      }
    }
    const { state, action, offRouteM } = evaluateDeviation(prev, point, route, d.distance_m, cfg, nowMs);
    if (offRouteM == null) continue; // GPS ruim/sem rota: não mexe em nada

    await query(db,
      `update public.deliveries set
         route_deviation_since = $2, route_deviation_points = $3,
         route_deviation_max_m = $4, route_ridden_m = $5,
         route_last_lat = $6, route_last_lng = $7,
         route_deviation_warned_at = case when $8 then null else route_deviation_warned_at end
       where id = $1`,
      [d.id,
       state.sinceMs ? new Date(state.sinceMs).toISOString() : null,
       state.points, state.maxOffRouteM, Math.round(state.riddenM),
       state.last?.lat ?? null, state.last?.lng ?? null,
       state.warnedAtMs == null && prev.warnedAtMs != null]);

    if (action === 'none') continue;
    const meta = {
      off_route_m: Math.round(offRouteM),
      max_off_route_m: state.maxOffRouteM,
      ridden_m: Math.round(state.riddenM),
      charged_distance_m: d.distance_m,
      points: state.points,
      tolerance_m: cfg.toleranceM,
    };
    if (action === 'warn') {
      const r = await one<{ ok: boolean }>(db,
        'select public.route_deviation_warn($1, $2::jsonb) as ok', [d.id, JSON.stringify(meta)]);
      if (r?.ok) actions.push({ deliveryId: d.id, action });
    } else {
      const r = await one<{ ok: boolean }>(db,
        'select public.cancel_delivery_route_deviation($1, $2::jsonb) as ok', [d.id, JSON.stringify(meta)]);
      if (r?.ok) actions.push({ deliveryId: d.id, action });
    }
  }
  return actions;
}
