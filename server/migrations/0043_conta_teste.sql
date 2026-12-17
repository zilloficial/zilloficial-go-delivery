-- Conta de teste do dono: marcação só do superadmin dispensa aprovação
-- (e documento pendente) para testar o sistema. Usuário comum continua
-- exigindo aprovação/documentos. Nunca é pelo nome: só a marcação.
set search_path = public;

alter table public.profiles
  add column if not exists is_test_account boolean not null default false,
  add column if not exists test_account_marked_at timestamptz,
  add column if not exists test_account_marked_by uuid references public.profiles(id);

create or replace function public.is_test_account(p_user uuid)
returns boolean language sql stable set search_path = public as $$
  select coalesce((select is_test_account and deleted_at is null
                     from public.profiles where id = p_user), false)
$$;

create or replace function public.courier_approved_or_test(p_courier uuid)
returns boolean language sql stable set search_path = public as $$
  select coalesce((select approval_status = 'approved'
                     from public.couriers where id = p_courier), false)
      or public.is_test_account(p_courier)
$$;

-- plpgsql (não sql): document_status nasce em 20261216_documents.sql, que
-- na ordem alfabética do runner roda DEPOIS desta migration. Corpo sql
-- valida a coluna já na criação e quebra banco novo (CI/restore); em
-- produção a coluna já existe quando esta migration roda. O corpo plpgsql
-- só resolve a coluna na primeira chamada, com todas as migrations aplicadas.
create or replace function public.merchant_approved_or_test(p_merchant uuid)
returns boolean language plpgsql stable set search_path = public as $$
begin
  return coalesce((select document_status in ('approved', 'legacy')
                     from public.merchants where id = p_merchant), false)
      or public.is_test_account(p_merchant);
end $$;

-- Contas de teste atuais do dono (e-mails de teste criados para ele;
-- a conta motoboy foi editada para o nome/CPF dele, o login continua
-- motoboy.teste). Marcação inicial aqui; depois só pelo Admin.
update public.profiles
   set is_test_account = true, test_account_marked_at = now()
 where lower(email) in ('lojista.teste@teste.godelivery.app',
                        'motoboy.teste@teste.godelivery.app')
   and deleted_at is null;


-- Ficar online: conta de teste dispensa aprovação e CNH pendente.
create or replace function public.courier_set_online(
  p_online boolean, p_lat double precision default null,
  p_lng double precision default null, p_accuracy real default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); v_c record;
begin
  select * into v_c from public.couriers where id = v_uid for update;
  if p_online then
    if v_c.approval_status <> 'approved' and not public.is_test_account(v_uid) then raise exception 'courier_not_approved'; end if;
    if not public.courier_subscription_eligible(v_uid) then
      raise exception 'subscription_expired';
    end if;
    if not public.is_test_account(v_uid) and not public.courier_has_valid_cnh(v_uid) then raise exception 'cnh_expired'; end if;
    if p_lat is null or p_lng is null then raise exception 'location_required'; end if;
    perform public.courier_update_location(p_lat, p_lng, p_accuracy);
    update public.couriers set is_online = true where id = v_uid;
    insert into public.courier_sessions(courier_id) values (v_uid) on conflict do nothing;
  else
    update public.couriers set is_online = false where id = v_uid;
    update public.courier_sessions set ended_at = now() where courier_id = v_uid and ended_at is null;
    update public.delivery_offers set status = 'expired', responded_at = now()
     where courier_id = v_uid and status = 'pending';
  end if;
  return jsonb_build_object('online', p_online);
end $$;

-- dispatch_delivery: motoboy de teste recebe chamado sem aprovação.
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
    select c.id as courier_id, public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)::int as dist
    from public.couriers c
    join public.courier_locations l on l.courier_id = c.id
    where (c.approval_status = 'approved' or public.is_test_account(c.id)) and c.is_online
      and public.courier_subscription_eligible(c.id)
      and l.recorded_at > now() - make_interval(secs => v_loc_age)
      and public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)
          <= greatest(v_radius, case when d.preferred_courier_id = c.id then v_pref_radius else 0 end)
      and public.courier_has_valid_cnh(c.id)
      and (d.preferred_courier_id is null or v_elapsed >= v_pref_window or c.id = d.preferred_courier_id)
      and public.courier_can_take_more(c.id)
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

-- my_pending_deliveries: motoboy de teste recebe chamado sem aprovação.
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

-- available_couriers_near: motoboy de teste recebe chamado sem aprovação.
create or replace function public.available_couriers_near(
  p_lat double precision, p_lng double precision, p_radius_m int default 5000)
returns int language plpgsql stable set search_path = public as $$
declare v_count int;
begin
  perform public.require_role('merchant');
  select count(*) into v_count
  from public.couriers c
  join public.courier_locations l on l.courier_id = c.id
  where (c.approval_status = 'approved' or public.is_test_account(c.id)) and c.is_online
    and public.courier_subscription_eligible(c.id)
    and l.recorded_at > now() - make_interval(secs => public.setting_int('courier_location_max_age_s', 120))
    and public.haversine_m(l.lat, l.lng, p_lat, p_lng) <= least(greatest(p_radius_m, 500), 15000)
    and public.courier_can_take_more(c.id);
  return v_count;
end $$;

-- accept_pending_delivery: aceite da conta de teste sem aprovação.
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
  -- Trava o motoboy ANTES de online/elegibilidade: mudança de nível,
  -- estorno ou força-offline concorrentes serializam aqui (sem recheck
  -- perdido entre ler elegível e travar para o limite).
  perform 1 from public.couriers where id = v_uid for update;
  if not exists (select 1 from public.couriers where id = v_uid and (approval_status = 'approved' or public.is_test_account(v_uid)) and is_online) then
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

  -- Limite de entregas ativas simultâneas (linha já travada acima).
  if not public.courier_can_take_more(v_uid) then
    raise exception 'courier_busy';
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

-- accept_delivery_offer: aceite da conta de teste sem aprovação.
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
  -- Trava o motoboy ANTES de online/elegibilidade: mudança de nível,
  -- estorno ou força-offline concorrentes serializam aqui (sem recheck
  -- perdido entre ler elegível e travar para o limite).
  perform 1 from public.couriers where id = v_uid for update;
  if not exists (select 1 from public.couriers where id = v_uid and (approval_status = 'approved' or public.is_test_account(v_uid)) and is_online) then
    raise exception 'courier_not_available';
  end if;
  if not public.courier_subscription_eligible(v_uid) then
    raise exception 'subscription_expired';
  end if;
  -- Limite de entregas ativas simultâneas (linha já travada acima).
  if not public.courier_can_take_more(v_uid) then
    raise exception 'courier_busy';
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
