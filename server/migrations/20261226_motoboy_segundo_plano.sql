-- Motoboy online em segundo plano (pedido do dono, 2026-12-17):
-- "mesmo com os motoboys fora do app e online, mostre no painel do
-- lojista; eu quero que funcione em segundo plano".
--
-- Causa do sumiço: is_online já era persistido (sair do app não desliga),
-- mas painel do lojista, contagem e despacho exigiam GPS de até 120 s
-- (courier_location_max_age_s). PWA em segundo plano/fechado não envia
-- GPS, então em ~2 min o motoboy sumia do painel e parava de receber
-- chamada, mesmo com o online ligado.
--
-- Novo desenho: online = intenção do motoboy (ligou/desligou), persistida.
-- A última localização conhecida vale para painel e despacho enquanto o
-- último sinal estiver dentro da janela de presença
-- (courier_online_max_age_s, padrão 12 h = 43200 s, configurável no
-- Admin › Dinâmica). Só sai do online se ele desligar ou se passar a
-- janela inteira sem nenhum sinal (expiração de segurança, aplicada de
-- forma preguiçosa nas leituras/despacho). A chamada acorda pelo Web
-- Push existente (notify_user -> push), sem exigir app aberto; oferta
-- para quem está em segundo plano ganha prazo maior para abrir o app.
set search_path = public;

insert into public.app_settings(key, value) values
  ('courier_online_max_age_s', '43200'::jsonb)
on conflict (key) do nothing;

-- Janela de presença: quanto tempo o online vale sem nenhum sinal novo.
create or replace function public.courier_presence_window_s()
returns int language sql stable set search_path = public as $$
  select greatest(60, public.setting_int('courier_online_max_age_s', 43200));
$$;

-- Expiração de segurança: online sem sinal além da janela vira offline
-- (fecha a sessão e expira ofertas pendentes), exceto quem está em
-- entrega ativa. Chamada nas leituras do painel e no despacho — sem
-- cron, o estado se corrige na primeira consulta depois do prazo.
create or replace function public.expire_stale_courier_presence()
returns int language plpgsql set search_path = public as $$
declare v_ids uuid[]; v_count int;
begin
  select coalesce(array_agg(c.id), '{}') into v_ids
  from public.couriers c
  left join public.courier_locations l on l.courier_id = c.id
  where c.is_online
    and (l.recorded_at is null
         or l.recorded_at <= now() - make_interval(secs => public.courier_presence_window_s()))
    and not exists (select 1 from public.deliveries d
                     where d.courier_id = c.id
                       and public.is_active_status(d.status));
  v_count := coalesce(array_length(v_ids, 1), 0);
  if v_count > 0 then
    update public.couriers set is_online = false where id = any(v_ids);
    update public.courier_sessions set ended_at = now()
     where courier_id = any(v_ids) and ended_at is null;
    update public.delivery_offers set status = 'expired', responded_at = now()
     where courier_id = any(v_ids) and status = 'pending';
  end if;
  return v_count;
end $$;

-- dispatch_delivery: motoboy online em segundo plano entra na busca pela
-- última localização conhecida (janela de presença, não mais 120 s).
-- Quem está com GPS fresco vem primeiro; oferta em segundo plano tem
-- prazo maior (push acorda, ele abre o app e aceita).
create or replace function public.dispatch_delivery(p_delivery uuid) returns int
language plpgsql set search_path = public as $$
declare
  d record; v_elapsed double precision; v_radius int; v_created int := 0;
  v_ttl int := public.setting_int('offer_ttl_s', 20);
  v_timeout int := public.setting_int('no_courier_timeout_s', 120);
  v_max int := public.setting_int('max_offers_per_round', 8);
  v_fresh_age int := public.setting_int('courier_location_max_age_s', 120);
  v_presence_age int := public.courier_presence_window_s();
  v_pref_window int := public.setting_int('preferred_courier_window_s', 60);
  v_pref_radius int := public.setting_int('preferred_courier_radius_m', 15000);
  v_zone_initial int;
  r record;
begin
  perform public.expire_stale_courier_presence();
  select * into d from public.deliveries where id = p_delivery for update skip locked;
  if not found or d.status <> 'searching' then return 0; end if;
  update public.delivery_offers set status = 'expired'
   where delivery_id = d.id and status = 'pending' and expires_at <= now();
  v_elapsed := extract(epoch from now() - d.search_started_at);
  if v_elapsed >= v_timeout then
    if not exists (select 1 from public.delivery_offers where delivery_id = d.id and status = 'pending') then
      update public.deliveries set status = 'no_courier' where id = d.id;
      perform public.log_delivery_event(d.id, 'no_courier', 'system');
    end if;
    return 0;
  end if;
  v_radius := public.dispatch_radius_m(v_elapsed);
  v_zone_initial := nullif(d.pricing_snapshot #>> '{zone,dispatch_radius_initial_m}', '')::int;
  if v_zone_initial is not null and v_elapsed < 15 then
    v_radius := least(greatest(public.setting_int('dispatch_radius_max_m', 10000), v_zone_initial), v_zone_initial);
  end if;
  for r in
    select c.id as courier_id, public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)::int as dist,
           (l.recorded_at > now() - make_interval(secs => v_fresh_age)) as gps_fresh
    from public.couriers c
    join public.courier_locations l on l.courier_id = c.id
    where (c.approval_status = 'approved' or public.is_test_account(c.id)) and c.is_online
      and public.courier_subscription_eligible(c.id)
      and l.recorded_at > now() - make_interval(secs => v_presence_age)
      and public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)
          <= greatest(v_radius, case when d.preferred_courier_id = c.id then v_pref_radius else 0 end)
      and public.courier_has_valid_cnh(c.id)
      and (d.preferred_courier_id is null or v_elapsed >= v_pref_window or c.id = d.preferred_courier_id)
      and public.courier_can_take_more(c.id)
      and not exists (select 1 from public.delivery_offers o where o.courier_id = c.id and o.status = 'pending')
      and not exists (select 1 from public.delivery_offers o where o.delivery_id = d.id and o.courier_id = c.id and o.search_round = d.search_round)
      and not exists (select 1 from public.delivery_status_history h where h.delivery_id = d.id and h.event = 'courier_released' and h.actor_id = c.id)
    order by (l.recorded_at > now() - make_interval(secs => v_fresh_age)) desc,
             public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)
    limit v_max
  loop
    insert into public.delivery_offers(delivery_id, courier_id, search_round, radius_m, distance_to_pickup_m, payout_cents, expires_at)
    values (d.id, r.courier_id, d.search_round, v_radius, r.dist, d.courier_payout_cents,
            now() + make_interval(secs => case when r.gps_fresh then v_ttl else greatest(v_ttl, 90) end))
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

-- available_couriers_near: contagem do lojista inclui online em segundo
-- plano dentro da janela de presença.
create or replace function public.available_couriers_near(
  p_lat double precision, p_lng double precision, p_radius_m int default 5000)
returns int language plpgsql set search_path = public as $$
declare v_count int;
begin
  perform public.require_role('merchant');
  perform public.expire_stale_courier_presence();
  select count(*) into v_count
  from public.couriers c
  join public.courier_locations l on l.courier_id = c.id
  where (c.approval_status = 'approved' or public.is_test_account(c.id)) and c.is_online
    and public.courier_subscription_eligible(c.id)
    and l.recorded_at > now() - make_interval(secs => public.courier_presence_window_s())
    and public.haversine_m(l.lat, l.lng, p_lat, p_lng) <= least(greatest(p_radius_m, 500), 15000)
    and public.courier_can_take_more(c.id);
  return v_count;
end $$;

-- my_pending_deliveries: ao abrir o app pelo push, o motoboy em segundo
-- plano vê a corrida pendente mesmo com GPS antigo (dentro da janela).
-- Corpo igual ao de 20261222 (destino aproximado pré-aceite), só a idade
-- do GPS muda de 120 s para a janela de presença.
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
    and l.recorded_at > now() - make_interval(secs => public.courier_presence_window_s())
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
    and not exists (select 1 from public.delivery_offers o
                     where o.delivery_id = d.id and o.courier_id = c.id
                       and o.search_round = d.search_round and o.status = 'rejected')
    and not exists (select 1 from public.delivery_status_history h
                     where h.delivery_id = d.id and h.event = 'courier_released' and h.actor_id = c.id)
  order by d.search_started_at;
$$;
