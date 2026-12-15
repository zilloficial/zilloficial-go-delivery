-- Aceite exclusivo com aviso claro + evento da oferta para o motoboy certo.
--
-- 1) accept_delivery_offer: quem perde a corrida recebia 'offer_expired'
--    (a oferta dele já tinha sido marcada 'superseded' pelo aceite do outro).
--    Agora, entrega já com outro entregador => 'already_taken'
--    ("Outro entregador já aceitou esta entrega").
-- 2) notify_row_change: em linhas de oferta, o courier_id da própria oferta
--    era sobrescrito pelo courier_id da entrega (nulo na busca, o vencedor
--    depois do aceite) — o motoboy nunca recebia offer.created/updated e a
--    oferta só sumia no polling. Agora cada campo ausente é preenchido
--    separadamente, sem sobrescrever o dono da linha.

create or replace function public.accept_delivery_offer(p_offer uuid) returns uuid
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); o record; d record; v_delivery uuid; v_target uuid;
begin
  -- Ordem de travamento fixa (entrega → oferta) para evitar deadlock entre aceites simultâneos
  select delivery_id into v_target from public.delivery_offers where id = p_offer and courier_id = v_uid;
  if v_target is null then raise exception 'offer_not_found'; end if;
  select * into d from public.deliveries where id = v_target for update;
  select * into o from public.delivery_offers where id = p_offer and courier_id = v_uid for update;
  -- Corrida já levada por outro entregador: aviso claro, não "expirou".
  if (d.courier_id is not null and d.courier_id <> v_uid) or o.status = 'superseded' then
    raise exception 'already_taken';
  end if;
  if o.status <> 'pending' or o.expires_at <= now() or d.status <> 'searching' then
    raise exception 'offer_expired';
  end if;
  if not exists (select 1 from public.couriers where id = v_uid and approval_status = 'approved' and is_online) then
    raise exception 'courier_not_available';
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
  -- índice deliveries_one_active_per_courier: motoboy já tem entrega ativa
  raise exception 'courier_busy';
end $$;

create or replace function public.notify_row_change() returns trigger
language plpgsql set search_path = public as $$
declare
  r jsonb := to_jsonb(coalesce(new, old));
  v_merchant uuid := nullif(r->>'merchant_id', '')::uuid;
  v_courier uuid := nullif(r->>'courier_id', '')::uuid;
  v_delivery_merchant uuid;
  v_delivery_courier uuid;
begin
  -- linhas ligadas a uma entrega (ofertas, posições) herdam as partes dela,
  -- para a API saber a quem entregar o evento sem nova consulta — mas sem
  -- sobrescrever quem já está na linha (na oferta, courier_id é o motoboy
  -- que recebeu a oferta, mesmo depois que outro aceita).
  if (v_merchant is null or v_courier is null) and (r->>'delivery_id') is not null then
    select merchant_id, courier_id into v_delivery_merchant, v_delivery_courier
    from public.deliveries where id = (r->>'delivery_id')::uuid;
    v_merchant := coalesce(v_merchant, v_delivery_merchant);
    v_courier := coalesce(v_courier, v_delivery_courier);
  end if;
  perform pg_notify('go_events', jsonb_build_object(
    'table', tg_table_name,
    'op', tg_op,
    'id', r->>'id',
    'user_id', r->>'user_id',
    'merchant_id', v_merchant,
    'courier_id', v_courier,
    'delivery_id', coalesce(r->>'delivery_id', case when tg_table_name = 'deliveries' then r->>'id' end),
    'status', r->>'status',
    'type', r->>'type'
  )::text);
  return coalesce(new, old);
end $$;
