-- Adicionar entrega na mesma rota (regra do Zill, 2026-12-17): o lojista
-- pode acrescentar uma entrega nova para o entregador que já aceitou uma
-- dele (a caminho da coleta ou já carregando), se o destino novo ficar na
-- mesma rota (trecho adicional pequeno). A adicionada entra na fila
-- ordenada do entregador, com preço pelo trecho adicional e os mesmos
-- 30 minutos quando virar a da vez. O entregador pode recusar só a
-- adicionada antes da coleta, sem penalidade: ela volta para a busca
-- normal (courier_release_delivery), sem nova cobrança ao lojista.

insert into public.app_settings(key, value) values
  ('same_route_max_extra_m', '1000'::jsonb),  -- trecho adicional tolerado (metros)
  ('same_route_max_extra_pct', '20'::jsonb)   -- ou esse % da rota original, o maior
on conflict (key) do nothing;

alter table public.deliveries
  add column if not exists added_to_delivery_id uuid references public.deliveries(id);
create index if not exists deliveries_added_to_idx
  on public.deliveries(added_to_delivery_id) where added_to_delivery_id is not null;

-- Coleta preserva a posição planejada da fila (a adicionada já nasce com
-- queue_position na ordem geográfica); sem posição prévia, entra no fim.
-- O relógio da perna só começa se ninguém estiver carregando — o relógio
-- da entrega da vez nunca é quebrado pela adicionada.
create or replace function public.courier_advance(p_delivery uuid, p_to public.delivery_status) returns public.delivery_status
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if not ((d.status = 'courier_assigned' and p_to = 'arrived_pickup')
       or (d.status = 'arrived_pickup' and p_to = 'picked_up')
       or (d.status = 'picked_up' and p_to = 'arrived_dropoff')) then
    raise exception 'invalid_transition: % -> %', d.status, p_to;
  end if;
  update public.deliveries
     set status = p_to,
         picked_up_at = case when p_to = 'picked_up' then now() else picked_up_at end,
         route_ack_at = case when p_to = 'picked_up' then now() else route_ack_at end,
         queue_position = case when p_to = 'picked_up' then
           coalesce(queue_position,
             (select coalesce(max(o.queue_position), 0) + 1 from public.deliveries o
               where o.courier_id = v_uid and o.id <> p_delivery
                 and o.status in ('picked_up', 'arrived_dropoff')))
           else queue_position end,
         leg_started_at = case when p_to = 'picked_up' and not exists (
             select 1 from public.deliveries o
              where o.courier_id = v_uid and o.id <> p_delivery
                and o.status in ('picked_up', 'arrived_dropoff'))
           then now() else leg_started_at end,
         leg_origin_lat = case when p_to = 'picked_up' then d.pickup_lat else leg_origin_lat end,
         leg_origin_lng = case when p_to = 'picked_up' then d.pickup_lng else leg_origin_lng end
   where id = p_delivery;
  perform public.log_delivery_event(p_delivery, p_to::text, 'courier');
  if p_to = 'picked_up' then
    perform public.log_delivery_event(p_delivery, 'to_dropoff', 'courier', null,
      jsonb_build_object('route_ack', true, 'charged_distance_m', d.distance_m));
  end if;
  return p_to;
end $$;

-- Recusar/liberar antes da coleta (inclui recusar só a adicionada): volta
-- para a busca normal sem nova cobrança e limpa a posição planejada na
-- fila do entregador anterior, para não contaminar a fila do próximo.
create or replace function public.courier_release_delivery(p_delivery uuid, p_reason text) returns void
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status not in ('courier_assigned', 'arrived_pickup') then raise exception 'cannot_release_after_pickup'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  perform public.log_delivery_event(p_delivery, 'courier_released', 'courier', p_reason);
  update public.deliveries
     set queue_position = null, leg_started_at = null,
         leg_origin_lat = null, leg_origin_lng = null, leg_route_polyline = null,
         added_to_delivery_id = null
   where id = p_delivery;
  perform public.start_search(p_delivery, 'search_restarted');
end $$;
