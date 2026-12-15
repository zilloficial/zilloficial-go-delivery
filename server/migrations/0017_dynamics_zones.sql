-- Zonas de dinâmica desenhadas no mapa (Super Admin): círculo ou polígono.
-- Quando a coleta cai dentro de uma zona ativa, a cotação usa a dinâmica
-- da zona (multiplicador e/ou tarifa própria) e a busca pode começar com
-- o raio inicial da zona. Sem zona, vale a dinâmica geral.
create table if not exists public.dynamics_zones (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null check (kind in ('circle', 'polygon')),
  center_lat double precision,
  center_lng double precision,
  radius_m int check (radius_m is null or radius_m between 100 and 100000),
  polygon jsonb not null default '[]'::jsonb,
  multiplier_bps int not null default 10000 check (multiplier_bps between 1000 and 50000),
  base_fare_cents int check (base_fare_cents is null or base_fare_cents > 0),
  per_km_cents int check (per_km_cents is null or per_km_cents >= 0),
  dispatch_radius_initial_m int check (dispatch_radius_initial_m is null or dispatch_radius_initial_m between 100 and 50000),
  color text not null default '#FF5A00',
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'circle' and center_lat is not null and center_lng is not null and radius_m is not null)
      or (kind = 'polygon' and jsonb_array_length(polygon) >= 3))
);
create index if not exists dynamics_zones_active_idx on public.dynamics_zones(active, created_at desc);

-- Raio de busca respeitando a zona da coleta (gravada no snapshot da tarifa
-- na cotação): a zona pode alargar/estreitar o raio inicial; o crescimento
-- progressivo e o teto continuam os da dinâmica geral.
create or replace function public.dispatch_delivery(p_delivery uuid) returns int
language plpgsql set search_path = public as $$
declare
  d record; v_elapsed double precision; v_radius int; v_created int := 0;
  v_ttl int := public.setting_int('offer_ttl_s', 20);
  v_timeout int := public.setting_int('no_courier_timeout_s', 120);
  v_max int := public.setting_int('max_offers_per_round', 8);
  v_loc_age int := public.setting_int('courier_location_max_age_s', 120);
  v_pref_window int := public.setting_int('preferred_courier_window_s', 60);
  v_pref_radius int := public.setting_int('preferred_courier_radius_m', 15000);
  v_zone_initial int;
  r record;
begin
  select * into d from public.deliveries where id = p_delivery for update skip locked;
  if not found or d.status <> 'searching' then return 0; end if;
  update public.delivery_offers set status = 'expired' where delivery_id = d.id and status = 'pending' and expires_at <= now();
  v_elapsed := extract(epoch from now() - d.search_started_at);
  if v_elapsed >= v_timeout then
    if not exists (select 1 from public.delivery_offers where delivery_id = d.id and status = 'pending') then
      update public.deliveries set status = 'no_courier' where id = d.id;
      perform public.log_delivery_event(d.id, 'no_courier', 'system');
    end if;
    return 0;
  end if;
  v_radius := public.dispatch_radius_m(v_elapsed);
  -- Zona da coleta: raio inicial próprio substitui o degrau inicial, sem
  -- passar do raio máximo geral; os degraus seguintes seguem crescendo.
  v_zone_initial := nullif(d.pricing_snapshot #>> '{zone,dispatch_radius_initial_m}', '')::int;
  if v_zone_initial is not null and v_elapsed < 15 then
    v_radius := least(greatest(public.setting_int('dispatch_radius_max_m', 10000), v_zone_initial), v_zone_initial);
  end if;
  for r in
    select c.id as courier_id, public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)::int as dist
    from public.couriers c
    join public.courier_locations l on l.courier_id = c.id
    where c.approval_status = 'approved' and c.is_online
      and l.recorded_at > now() - make_interval(secs => v_loc_age)
      and public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng) <= greatest(v_radius, case when d.preferred_courier_id = c.id then v_pref_radius else 0 end)
      and public.courier_has_valid_cnh(c.id)
      and (d.preferred_courier_id is null or v_elapsed >= v_pref_window or c.id = d.preferred_courier_id)
      -- Chamada só toca para quem está DISPONÍVEL: online, sem entrega ativa
      -- (ocupado) e sem outra oferta pendente. Offline nunca recebe.
      and not exists (select 1 from public.deliveries x where x.courier_id = c.id and public.is_active_status(x.status))
      and not exists (select 1 from public.delivery_offers o where o.courier_id = c.id and o.status = 'pending')
      and not exists (select 1 from public.delivery_offers o where o.delivery_id = d.id and o.courier_id = c.id and o.search_round = d.search_round)
      and not exists (select 1 from public.delivery_status_history h where h.delivery_id = d.id and h.event = 'courier_released' and h.actor_id = c.id)
    order by public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)
    limit v_max
  loop
    insert into public.delivery_offers(delivery_id, courier_id, search_round, radius_m, distance_to_pickup_m, payout_cents, expires_at)
    values (d.id, r.courier_id, d.search_round, v_radius, r.dist, d.courier_payout_cents, now() + make_interval(secs => v_ttl))
    on conflict do nothing;
    if found then
      v_created := v_created + 1;
      perform public.notify_user(r.courier_id, 'new_offer', 'Nova entrega disponível',
        'Você recebe ' || to_char(d.courier_payout_cents / 100.0, 'FM999G990D00') || ' reais. Coleta em ' || d.pickup_name || '.',
        jsonb_build_object('delivery_id', d.id));
    end if;
  end loop;
  return v_created;
end $$;
