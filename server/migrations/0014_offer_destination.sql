-- Oferta do motoboy mostra destino e paradas antes do aceite (pedido do dono):
-- endereço de entrega (rua/número/bairro/cidade/UF) e lista ordenada das
-- paradas 01/02/03. Nome/telefone/complemento/referência do destinatário
-- continuam fora da oferta — só aparecem depois do aceite.
drop function if exists public.my_pending_offers();
create function public.my_pending_offers()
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
    -- destino aproximado (~110 m) até o aceite
    round(d.dropoff_lat::numeric, 3)::double precision, round(d.dropoff_lng::numeric, 3)::double precision,
    d.package_category, d.package_size, d.route_polyline,
    d.dropoff_address, d.dropoff_number, d.dropoff_city, d.dropoff_state,
    greatest(coalesce(s.stops_count, 1), 1),
    coalesce(s.stops, '[]'::jsonb)
  from public.delivery_offers o join public.deliveries d on d.id = o.delivery_id
  left join lateral (
    select count(*)::int as stops_count,
      jsonb_agg(jsonb_build_object(
        'seq', st.seq, 'address', st.address, 'number', st.number,
        'district', st.district, 'city', st.city, 'state', st.state
      ) order by st.seq) as stops
    from public.delivery_stops st where st.delivery_id = d.id
  ) s on true
  where o.courier_id = public.auth_uid() and o.status = 'pending' and o.expires_at > now() and d.status = 'searching'
  order by o.created_at;
$$;
