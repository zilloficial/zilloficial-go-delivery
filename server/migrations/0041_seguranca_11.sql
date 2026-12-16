-- Segurança (11 itens): travas de concorrência e elegibilidade.
set search_path = public;

-- 1) Cancelamento do admin bloqueia também no SQL (antes só suspended_at;
--    cancelled_at divergia do TS e gerava oferta p/ cancelado).
create or replace function public.courier_subscription_eligible(p_courier uuid)
returns boolean language plpgsql stable set search_path = public as $$
declare cfg record; s record; v_level text;
begin
  select access_level into v_level from public.couriers where id = p_courier;
  if not found then return false; end if;
  select * into s from public.courier_subscriptions where courier_id = p_courier;
  -- Suspensão/cancelamento do admin bloqueiam em qualquer nível.
  if found and (s.status in ('suspended', 'cancelled') or s.suspended_at is not null or s.cancelled_at is not null) then
    return false;
  end if;
  -- Grátis: recebe sempre, até o admin mudar para Pro.
  if coalesce(v_level, 'free') = 'free' then return true; end if;
  -- Pro: isenção do admin ou mensalidade dentro do prazo.
  if not found then return false; end if;
  if s.exempt_permanent then return true; end if;
  if s.exempt_until is not null and s.exempt_until > now() then return true; end if;
  select * into cfg from public.monetization_config where id = 1;
  if s.paid_until is not null
     and ((s.paid_until at time zone 'America/Cuiaba')::date + 1)::timestamp
           at time zone 'America/Cuiaba'
         + make_interval(days => coalesce(cfg.grace_days, 0)) > now() then
    return true;
  end if;
  return false;
end $$;

-- 2) Aceites: lock do motoboy antes de online/elegibilidade/limite.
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
  if not exists (select 1 from public.couriers where id = v_uid and approval_status = 'approved' and is_online) then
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

-- 3) Reembolso de créditos: reserva liquidada/liberada não credita de novo.
create or replace function public.refund_app_credits(p_delivery uuid) returns boolean
language plpgsql set search_path = public as $$
declare p record; r record; v_balance bigint;
begin
  select * into p from public.payments
   where delivery_id = p_delivery and method = 'app_credits' and status = 'confirmed'
   for update;
  if not found then return false; end if;
  select * into r from public.delivery_credit_reservations
   where delivery_id = p_delivery for update;
  if found and r.status <> 'reserved' then
    -- Reserva já liquidada/liberada: nunca creditar de novo pelo ramo antigo.
    return false;
  end if;
  if found then
    update public.delivery_credit_reservations
       set status = 'released', released_at = now() where delivery_id = p_delivery;
    update public.merchant_credit_wallets
       set reserved_cents = greatest(reserved_cents - r.amount_cents, 0), updated_at = now()
     where merchant_id = r.merchant_id
     returning balance_cents into v_balance;
    insert into public.merchant_credit_transactions(
      merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
    values (r.merchant_id, p_delivery, 'delivery_release', 0, coalesce(v_balance, 0),
            'Reserva liberada — entrega cancelada sem cobrança', 'credit-release:' || p_delivery)
    on conflict (idempotency_key) do nothing;
  else
    -- Fluxo antigo (débito na criação, sem reserva): devolve o crédito.
    insert into public.merchant_credit_wallets(merchant_id, balance_cents)
    values (p.merchant_id, p.amount_cents)
    on conflict (merchant_id) do update
      set balance_cents = public.merchant_credit_wallets.balance_cents + excluded.balance_cents,
          updated_at = now()
    returning balance_cents into v_balance;
    insert into public.merchant_credit_transactions(
      merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
    values (p.merchant_id, p_delivery, 'delivery_refund', p.amount_cents, v_balance,
            'Crédito devolvido — entrega cancelada', 'credit-refund:' || p.id)
    on conflict (idempotency_key) do nothing;
    if not found then return false; end if;
  end if;
  update public.payments set status = 'refunded', updated_at = now() where id = p.id;
  return true;
end $$;

-- 4) Repasse legado Asaas: reserve_payout sem chamador sai (tomava o saldo
--    congelado do repasse manual); fail_payout só devolve saldo de payout
--    Asaas em processamento (manual_pix nunca debitou a carteira no fecho).
drop function if exists public.reserve_payout(uuid, date, date);

create or replace function public.fail_payout(p_payout uuid, p_error text) returns void
language plpgsql set search_path = public as $$
declare p record;
begin
  select * into p from public.payouts where id = p_payout for update;
  if not found or p.status in ('failed', 'done') then return; end if;
  if coalesce(p.method, 'asaas') <> 'asaas' or p.provider_transfer_id is null then
    return;
  end if;
  update public.payouts set status = 'failed', error = p_error where id = p_payout;
  update public.wallets set available_cents = available_cents + p.amount_cents, updated_at = now() where courier_id = p.courier_id;
  insert into public.financial_transactions(courier_id, payout_id, kind, amount_cents, bucket, idempotency_key, description)
  values (p.courier_id, p.id, 'payout_reversal', p.amount_cents, 'available', 'payout_rev:' || p.id, 'Repasse não concluído — saldo devolvido')
  on conflict (idempotency_key) do nothing;
end $$;

-- 5) Arquivos/rate limit: bucket do som oficial entra na constraint e
--    limpeza do limitador ganha índice (sem varrer a tabela a cada hit).
alter table public.files drop constraint if exists files_bucket_check;
alter table public.files add constraint files_bucket_check
  check (bucket in ('avatars','merchant-logos','courier-documents','delivery-proofs','banners','splash','merchant-documents','call-sounds'));
create index if not exists rate_limits_window_start_idx on public.rate_limits(window_start);
create index if not exists files_owner_idx on public.files(owner_id);
