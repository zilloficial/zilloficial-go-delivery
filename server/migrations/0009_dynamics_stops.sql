-- Dinâmica configurável (Super Admin), rota com múltiplas paradas ordenadas
-- e confirmação de entrega sem código (só botão do motoboy).

insert into public.app_settings(key, value) values
  ('dispatch_radius_initial_m', '2000'::jsonb),
  ('dispatch_radius_max_m', '10000'::jsonb),
  ('preferred_courier_window_s', '60'::jsonb),
  ('preferred_courier_radius_m', '15000'::jsonb),
  ('max_route_distance_m', '60000'::jsonb),
  ('max_stops_per_route', '10'::jsonb)
on conflict (key) do nothing;

-- Raio progressivo a partir da dinâmica: inicial → dobra → triplica → máximo.
create or replace function public.dispatch_radius_m(p_elapsed_s double precision) returns int
language plpgsql stable set search_path = public as $$
declare
  v_initial int := greatest(public.setting_int('dispatch_radius_initial_m', 2000), 100);
  v_max int := greatest(public.setting_int('dispatch_radius_max_m', 10000), v_initial);
begin
  return least(v_max, case
    when p_elapsed_s < 15 then v_initial
    when p_elapsed_s < 30 then v_initial * 2
    when p_elapsed_s < 60 then v_initial * 3
    else v_max end);
end $$;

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
  for r in
    select c.id as courier_id, public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)::int as dist
    from public.couriers c
    join public.courier_locations l on l.courier_id = c.id
    where c.approval_status = 'approved' and c.is_online
      and l.recorded_at > now() - make_interval(secs => v_loc_age)
      and public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng) <= greatest(v_radius, case when d.preferred_courier_id = c.id then v_pref_radius else 0 end)
      and public.courier_has_valid_cnh(c.id)
      and (d.preferred_courier_id is null or v_elapsed >= v_pref_window or c.id = d.preferred_courier_id)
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

-- Paradas ordenadas da rota (01, 02, 03...). A parada 1 espelha o dropoff
-- principal da entrega; entregas antigas/únicas podem não ter linhas aqui.
alter table public.delivery_quotes add column if not exists stops jsonb not null default '[]'::jsonb;

create table if not exists public.delivery_stops (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  seq int not null check (seq >= 1),
  recipient_name text not null,
  recipient_phone text,
  address text not null,
  number text,
  complement text,
  district text,
  city text,
  state text,
  reference text,
  lat double precision not null,
  lng double precision not null,
  order_number text,
  notes text,
  status text not null default 'pending' check (status in ('pending', 'delivered')),
  delivered_at timestamptz,
  delivered_by uuid,
  created_at timestamptz not null default now(),
  unique (delivery_id, seq)
);
create index if not exists delivery_stops_delivery_idx on public.delivery_stops(delivery_id, seq);

-- Comprovante vira texto livre ('button' = confirmação simples, sem código).
alter table public.deliveries alter column proof_method type text using proof_method::text;
alter table public.delivery_proofs alter column kind type text using kind::text;
drop function if exists public.finalize_delivery(uuid, public.proof_method, text);
create or replace function public.finalize_delivery(p_delivery uuid, p_kind text, p_path text) returns void
language plpgsql set search_path = public as $$
begin
  insert into public.delivery_proofs(delivery_id, kind, storage_path, created_by)
  values (p_delivery, p_kind, p_path, public.auth_uid())
  on conflict (delivery_id) do nothing;
  update public.deliveries set status = 'delivered', delivered_at = now() where id = p_delivery;
  perform public.log_delivery_event(p_delivery, 'delivered', 'courier', null, jsonb_build_object('proof', p_kind));
  perform public.settle_delivery(p_delivery);
end $$;

-- Confirmação simples: chamou, aceitou, chegou, saiu, entregou — só botão.
-- Com paradas, só finaliza quando todas foram confirmadas na ordem.
create or replace function public.confirm_delivery_simple(p_delivery uuid) returns boolean
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status not in ('picked_up', 'arrived_dropoff') then raise exception 'invalid_status'; end if;
  if exists (select 1 from public.delivery_stops where delivery_id = p_delivery and status = 'pending') then
    raise exception 'stops_pending';
  end if;
  perform public.finalize_delivery(p_delivery, 'button', null);
  return true;
end $$;

-- Confirma a próxima parada na ordem definida pelo lojista (01, 02, 03...).
create or replace function public.confirm_delivery_stop(p_delivery uuid, p_seq int) returns jsonb
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record; v_next int; v_left int;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status not in ('picked_up', 'arrived_dropoff') then raise exception 'invalid_status'; end if;
  select min(seq) into v_next from public.delivery_stops
   where delivery_id = p_delivery and status = 'pending';
  if v_next is null then raise exception 'stops_done'; end if;
  if p_seq <> v_next then raise exception 'stop_out_of_order'; end if;
  update public.delivery_stops
     set status = 'delivered', delivered_at = now(), delivered_by = v_uid
   where delivery_id = p_delivery and seq = p_seq;
  perform public.log_delivery_event(p_delivery, 'stop_delivered', 'courier', null,
    jsonb_build_object('seq', p_seq));
  select count(*) into v_left from public.delivery_stops
   where delivery_id = p_delivery and status = 'pending';
  if v_left = 0 then
    perform public.finalize_delivery(p_delivery, 'button', null);
  end if;
  return jsonb_build_object('seq', p_seq, 'remaining', v_left, 'finished', v_left = 0);
end $$;
