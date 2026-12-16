-- Aba de corridas pendentes + oferta mais rápida (pedido do dono 2026-12-15).
--
-- Problema: a corrida demorava 30–40 s para aparecer ao motoboy e, vencido o
-- timer da oferta (~20 s), ela sumia da tela dele sem deixar rastro.
-- Causas: (1) o raio de despacho abria devagar (2 km por 15 s, 4 km até
-- 30 s, 6 km até 60 s) — motoboy a mais de 2 km só recebia oferta aos
-- 15/30 s; (2) oferta vencida nunca era reofertada na mesma rodada e não
-- havia onde ver/aceitar a corrida depois do timer.
--
-- Correções:
-- 1) Raio abre rápido: 3 km na hora, 6 km aos 5 s, 10 km aos 10 s.
-- 2) my_pending_deliveries(): corridas 'searching' que o motoboy pode
--    aceitar agora (mesma elegibilidade do despacho: aprovado, online,
--    nível/assinatura, CNH, sem entrega ativa, localização recente, raio
--    máximo, janela do entregador preferido, sem ter recusado/liberado).
--    Não depende de existir oferta para ele: aparece assim que o lojista
--    solicita e continua lá depois que o timer da oferta vence, até
--    alguém aceitar, o lojista cancelar ou a busca expirar de verdade
--    (no_courier_timeout_s).
-- 3) accept_pending_delivery(): aceite direto pela aba, atômico — o
--    primeiro leva; quem clicar depois recebe 'already_taken'.
-- 4) accept_delivery_offer(): oferta vencida com a corrida ainda em busca
--    também aceita (clique no último segundo do timer não se perde).
set search_path = public;

-- 1) Raio de despacho rápido (antes: 2 km <15 s, 4 km <30 s, 6 km <60 s).
create or replace function public.dispatch_radius_m(p_elapsed_s double precision) returns int
language sql immutable as $$
  select case when p_elapsed_s < 5 then 3000 when p_elapsed_s < 10 then 6000 else 10000 end;
$$;

-- 2) Corridas pendentes aceitáveis pelo motoboy logado.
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
    d.package_category, d.package_size, d.route_polyline,
    d.dropoff_address, d.dropoff_number, d.dropoff_city, d.dropoff_state,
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
        'seq', st.seq, 'address', st.address, 'number', st.number,
        'district', st.district, 'city', st.city, 'state', st.state
      ) order by st.seq) as stops
    from public.delivery_stops st where st.delivery_id = d.id
  ) s on true
  where d.status = 'searching' and d.courier_id is null
    and c.approval_status = 'approved' and c.is_online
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
    and not exists (select 1 from public.deliveries x
                     where x.courier_id = c.id and public.is_active_status(x.status))
    -- recusou nesta rodada: não volta para a aba dele
    and not exists (select 1 from public.delivery_offers o
                     where o.delivery_id = d.id and o.courier_id = c.id
                       and o.search_round = d.search_round and o.status = 'rejected')
    and not exists (select 1 from public.delivery_status_history h
                     where h.delivery_id = d.id and h.event = 'courier_released' and h.actor_id = c.id)
  order by d.search_started_at;
$$;

-- 3) Aceite direto pela aba Pendentes (atômico, exclusivo).
create or replace function public.accept_pending_delivery(p_delivery uuid) returns uuid
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record; v_delivery uuid;
begin
  select * into d from public.deliveries where id = p_delivery for update;
  if not found then raise exception 'delivery_not_found'; end if;
  -- Outro motoboy levou (ou a corrida já saiu da busca com dono).
  if d.courier_id is not null and d.courier_id <> v_uid then
    raise exception 'already_taken';
  end if;
  if d.status = 'cancelled' then raise exception 'delivery_cancelled'; end if;
  if d.status <> 'searching' then raise exception 'already_taken'; end if;
  if not exists (select 1 from public.couriers where id = v_uid and approval_status = 'approved' and is_online) then
    raise exception 'courier_not_available';
  end if;
  if not public.courier_subscription_eligible(v_uid) then
    raise exception 'subscription_expired';
  end if;
  if d.preferred_courier_id is not null and d.preferred_courier_id <> v_uid
     and extract(epoch from now() - d.search_started_at)
         < public.setting_int('preferred_courier_window_s', 60) then
    raise exception 'offer_expired';
  end if;
  if exists (select 1 from public.delivery_offers o
              where o.delivery_id = d.id and o.courier_id = v_uid
                and o.search_round = d.search_round and o.status = 'rejected') then
    raise exception 'offer_expired';
  end if;

  update public.deliveries set courier_id = v_uid, status = 'courier_assigned', assigned_at = now()
  where id = d.id and status = 'searching' and courier_id is null
  returning id into v_delivery;
  if v_delivery is null then raise exception 'already_taken'; end if;

  -- A oferta dele (se houver) vira aceita; as dos outros somem.
  update public.delivery_offers set status = 'accepted', responded_at = now()
   where delivery_id = d.id and courier_id = v_uid and status = 'pending';
  update public.delivery_offers set status = 'superseded', responded_at = now()
   where delivery_id = d.id and status = 'pending';
  perform public.log_delivery_event(v_delivery, 'courier_assigned', 'courier');
  perform public.log_delivery_event(v_delivery, 'to_pickup', 'courier');
  return v_delivery;
exception when unique_violation then
  raise exception 'courier_busy';
end $$;

-- 4) Aceite pelo cartão da oferta: timer vencido com a corrida ainda em
-- busca não perde o clique (a corrida continua aceitável nas Pendentes).
-- Base: versão da 0020; muda só a condição de expiração.
create or replace function public.accept_delivery_offer(p_offer uuid) returns uuid
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); o record; d record; v_delivery uuid; v_target uuid;
begin
  select delivery_id into v_target from public.delivery_offers where id = p_offer and courier_id = v_uid;
  if v_target is null then raise exception 'offer_not_found'; end if;
  select * into d from public.deliveries where id = v_target for update;
  select * into o from public.delivery_offers where id = p_offer and courier_id = v_uid for update;
  if (d.courier_id is not null and d.courier_id <> v_uid) or o.status = 'superseded' then
    raise exception 'already_taken';
  end if;
  if d.status = 'cancelled' then raise exception 'delivery_cancelled'; end if;
  if o.status not in ('pending', 'expired') or d.status <> 'searching' then
    raise exception 'offer_expired';
  end if;
  if not exists (select 1 from public.couriers where id = v_uid and approval_status = 'approved' and is_online) then
    raise exception 'courier_not_available';
  end if;
  if not public.courier_subscription_eligible(v_uid) then
    raise exception 'subscription_expired';
  end if;
  update public.deliveries set courier_id = v_uid, status = 'courier_assigned', assigned_at = now()
  where id = o.delivery_id and status = 'searching' and courier_id is null
  returning id into v_delivery;
  if v_delivery is null then
    update public.delivery_offers set status = 'superseded', responded_at = now() where id = p_offer;
    raise exception 'already_taken';
  end if;
  update public.delivery_offers set status = 'accepted', responded_at = now() where id = p_offer;
  update public.delivery_offers set status = 'superseded', responded_at = now()
  where delivery_id = o.delivery_id and id <> p_offer and status = 'pending';
  perform public.log_delivery_event(v_delivery, 'courier_assigned', 'courier');
  perform public.log_delivery_event(v_delivery, 'to_pickup', 'courier');
  return v_delivery;
exception when unique_violation then
  raise exception 'courier_busy';
end $$;
