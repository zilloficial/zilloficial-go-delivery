-- Chamada direcionada: lojista pode escolher um entregador específico.
-- Nos primeiros 60s da busca a oferta vai só para ele; depois o dispatch
-- normal assume para a entrega não ficar travada.
alter table public.deliveries
  add column if not exists preferred_courier_id uuid references public.couriers(id);

create or replace function public.dispatch_delivery(p_delivery uuid) returns int
language plpgsql set search_path = public as $$
declare
  d record; v_elapsed double precision; v_radius int; v_created int := 0;
  v_ttl int := public.setting_int('offer_ttl_s', 20);
  v_timeout int := public.setting_int('no_courier_timeout_s', 120);
  v_max int := public.setting_int('max_offers_per_round', 8);
  v_loc_age int := public.setting_int('courier_location_max_age_s', 120);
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
      and public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng) <= greatest(v_radius, case when d.preferred_courier_id = c.id then 15000 else 0 end)
      and public.courier_has_valid_cnh(c.id)
      -- chamada direcionada: primeiro minuto só o escolhido recebe a oferta
      and (d.preferred_courier_id is null or v_elapsed >= 60 or c.id = d.preferred_courier_id)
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
