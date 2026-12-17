-- Chamada imediata (pedido do dono 2026-12-16): a tela de chamada agora
-- nasce da corrida pendente, no mesmo instante do toque — antes o toque
-- disparava pela pendente (raio máximo) e o cartão só vinha com a oferta
-- do raio escalonado (6 km aos 5 s, 10 km aos 10 s), gerando os 5–7 s de
-- toque sem tela. Com isso o motoboy pode recusar a chamada antes de
-- existir oferta para ele: reject_pending_delivery registra a recusa na
-- rodada atual (mesma marca que my_pending_deliveries já respeita), para
-- a corrida recusada nunca reabrir a chamada nem voltar à aba dele.
set search_path = public;

create or replace function public.reject_pending_delivery(p_delivery uuid) returns void
language plpgsql set search_path = public as $$
declare
  v_uid uuid := public.require_role('courier');
  d record;
  v_distance int;
begin
  select * into d from public.deliveries where id = p_delivery;
  if not found or d.status <> 'searching' or d.courier_id is not null then
    return;
  end if;
  -- Já tem oferta nesta rodada: recusa nela, igual ao reject_delivery_offer.
  update public.delivery_offers set status = 'rejected', responded_at = now()
   where delivery_id = d.id and courier_id = v_uid
     and search_round = d.search_round and status = 'pending';
  if found then return; end if;
  -- Sem oferta ainda: grava a marca de recusa da rodada. Distância real
  -- se houver localização; senão 0 (a linha é só a marca da recusa).
  select public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)::int
    into v_distance
    from public.courier_locations l where l.courier_id = v_uid;
  insert into public.delivery_offers
    (delivery_id, courier_id, search_round, status, radius_m,
     distance_to_pickup_m, payout_cents, expires_at, responded_at)
  values
    (d.id, v_uid, d.search_round, 'rejected',
     public.setting_int('dispatch_radius_max_m', 10000),
     coalesce(v_distance, 0), d.courier_payout_cents, now(), now())
  on conflict (delivery_id, courier_id, search_round)
  do update set status = 'rejected', responded_at = now()
   where public.delivery_offers.status = 'pending';
end $$;
