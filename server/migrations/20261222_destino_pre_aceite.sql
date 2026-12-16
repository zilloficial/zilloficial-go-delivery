-- Destino exato só depois do aceite (auditoria 2026-12-16): oferta e
-- pendentes mostram rua/bairro/cidade e distância, sem número, sem
-- número das paradas e sem a polilinha completa da rota.
create or replace function public.my_pending_offers()
returns table (offer_id uuid, delivery_id uuid, expires_at timestamptz, payout_cents bigint, merchant_name text,
  pickup_address text, pickup_lat double precision, pickup_lng double precision, distance_to_pickup_m int,
  trip_distance_m int, trip_duration_s int, dropoff_district text, dropoff_lat double precision, dropoff_lng double precision,
  package_category public.package_category, package_size public.package_size, route_polyline text,
  dropoff_address text, dropoff_number text, dropoff_city text, dropoff_state text,
  stops_count int, stops jsonb)
language sql stable set search_path = public as $$
  select o.id, d.id, o.expires_at, o.payout_cents, d.pickup_name, d.pickup_address,
    d.pickup_lat, d.pickup_lng, o.distance_to_pickup_m,
    d.distance_m, d.duration_s, d.dropoff_district,
    round(d.dropoff_lat::numeric, 3)::double precision, round(d.dropoff_lng::numeric, 3)::double precision,
    d.package_category, d.package_size, null::text,
    d.dropoff_address, null::text, d.dropoff_city, d.dropoff_state,
    greatest(coalesce(s.stops_count, 1), 1),
    coalesce(s.stops, '[]'::jsonb)
  from public.delivery_offers o join public.deliveries d on d.id = o.delivery_id
  left join lateral (
    select count(*)::int as stops_count,
      jsonb_agg(jsonb_build_object(
        'seq', st.seq, 'address', st.address, 'number', null,
        'district', st.district, 'city', st.city, 'state', st.state
      ) order by st.seq) as stops
    from public.delivery_stops st where st.delivery_id = d.id
  ) s on true
  where o.courier_id = public.auth_uid() and o.status = 'pending' and o.expires_at > now()
    and d.status = 'searching'
    and public.courier_subscription_eligible(o.courier_id)
  order by o.created_at;
$$;


create or replace function public.my_pending_deliveries()
returns table (delivery_id uuid, waiting_since timestamptz, payout_cents bigint, merchant_name text,
  pickup_address text, pickup_lat double precision, pickup_lng double precision, distance_to_pickup_m int,
  trip_distance_m int, trip_duration_s int, dropoff_district text, dropoff_lat double precision, dropoff_lng double precision,
  package_category public.package_category, package_size public.package_size, route_polyline text,
  dropoff_address text, dropoff_number text, dropoff_city text, dropoff_state text,
  stops_count int, stops jsonb, offer_expires_at timestamptz)
language sql stable set search_path = public as $$
  select d.id, coalesce(d.search_started_at, d.created_at), d.courier_payout_cents, d.pickup_name, d.pickup_address,
    d.pickup_lat, d.pickup_lng,
    public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)::int,
    d.distance_m, d.duration_s, d.dropoff_district,
    -- destino aproximado (~110 m) até o aceite, igual à oferta
    round(d.dropoff_lat::numeric, 3)::double precision, round(d.dropoff_lng::numeric, 3)::double precision,
    d.package_category, d.package_size, null::text,
    d.dropoff_address, null::text, d.dropoff_city, d.dropoff_state,
    greatest(coalesce(s.stops_count, 1), 1),
    coalesce(s.stops, '[]'::jsonb),
    (select o.expires_at from public.delivery_offers o
      where o.delivery_id = d.id and o.courier_id = c.id and o.status = 'pending'
      order by o.created_at desc limit 1)
  from public.deliveries d
  join public.couriers c on c.id = public.auth_uid()
  join public.courier_locations l on l.courier_id = c.id
  left join lateral (
    select count(*)::int as stops_count,
      jsonb_agg(jsonb_build_object(
        'seq', st.seq, 'address', st.address, 'number', null,
        'district', st.district, 'city', st.city, 'state', st.state
      ) order by st.seq) as stops
    from public.delivery_stops st where st.delivery_id = d.id
  ) s on true
  where d.status = 'searching' and d.courier_id is null
    and (c.approval_status = 'approved' or public.is_test_account(c.id)) and c.is_online
    and public.courier_subscription_eligible(c.id)
    and public.courier_has_valid_cnh(c.id)
    and l.recorded_at > now() - make_interval(secs => public.setting_int('courier_location_max_age_s', 120))
    and public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)
        <= greatest(public.setting_int('dispatch_radius_max_m', 10000),
             case when d.preferred_courier_id = c.id
                  then public.setting_int('preferred_courier_radius_m', 15000) else 0 end)
    and (d.preferred_courier_id is null or d.preferred_courier_id = c.id
         or extract(epoch from now() - d.search_started_at)
            >= public.setting_int('preferred_courier_window_s', 60))
    and extract(epoch from now() - d.search_started_at)
        < public.setting_int('no_courier_timeout_s', 120)
    and public.courier_can_take_more(c.id)
    -- recusou nesta rodada: não volta para a aba dele
    and not exists (select 1 from public.delivery_offers o
                     where o.delivery_id = d.id and o.courier_id = c.id
                       and o.search_round = d.search_round and o.status = 'rejected')
    and not exists (select 1 from public.delivery_status_history h
                     where h.delivery_id = d.id and h.event = 'courier_released' and h.actor_id = c.id)
  order by d.search_started_at;
$$;

