-- =====================================================================
-- Ocorrências: motoboy -> lojista da corrida -> super admin/suporte.
-- Lojista também abre direto para o suporte. Conversa simples na
-- própria ocorrência (sem chat ao vivo aqui). Corrida devolvida à
-- loja continua cobrada do lojista e paga ao motoboy (settle_delivery
-- já fazia; aqui o extrato passa a dizer "devolvida" e o motoboy
-- também pode confirmar a devolução na loja).
-- =====================================================================
set search_path = public;

create table if not exists public.occurrences (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid references public.deliveries(id) on delete set null,
  opened_by uuid not null,
  opened_by_role text not null check (opened_by_role in ('courier', 'merchant')),
  merchant_id uuid references public.merchants(id) on delete set null,
  courier_id uuid references public.couriers(id) on delete set null,
  target text not null check (target in ('merchant', 'support')),
  reason text not null check (reason in (
    'recipient_absent', 'wrong_address', 'recipient_refused',
    'product_problem', 'vehicle_problem', 'location_failure',
    'return_contested', 'other')),
  description text,
  status text not null default 'open'
    check (status in ('open', 'escalated', 'resolved', 'closed')),
  escalated_by uuid,
  escalated_at timestamptz,
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists occurrences_merchant_idx
  on public.occurrences(merchant_id, status, created_at desc);
create index if not exists occurrences_courier_idx
  on public.occurrences(courier_id, status, created_at desc);
create index if not exists occurrences_support_idx
  on public.occurrences(target, status, created_at desc);
create index if not exists occurrences_delivery_idx
  on public.occurrences(delivery_id, created_at desc);

create table if not exists public.occurrence_messages (
  id uuid primary key default gen_random_uuid(),
  occurrence_id uuid not null references public.occurrences(id) on delete cascade,
  author_id uuid not null,
  author_role text not null check (author_role in ('courier', 'merchant', 'admin')),
  body text not null check (char_length(trim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists occurrence_messages_idx
  on public.occurrence_messages(occurrence_id, created_at);

-- Motivos novos de devolução: cliente recusou / produto com problema
-- também voltam para a loja depois da coleta.
create or replace function public.courier_report_incident(p_delivery uuid, p_type text, p_notes text default null) returns public.delivery_status
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record; v_label text;
begin
  if p_type not in ('recipient_absent', 'wrong_address', 'recipient_refused', 'product_problem', 'vehicle_problem', 'location_failure', 'other') then raise exception 'invalid_incident'; end if;
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  v_label := case p_type when 'recipient_absent' then 'Destinatário ausente' when 'wrong_address' then 'Endereço incorreto'
    when 'recipient_refused' then 'Cliente recusou a entrega' when 'product_problem' then 'Produto com problema'
    when 'vehicle_problem' then 'Problema com o veículo' when 'location_failure' then 'Falha de localização' else 'Ocorrência' end
    || coalesce(': ' || nullif(trim(p_notes), ''), '');
  perform public.log_delivery_event(p_delivery, 'incident', 'courier', v_label, jsonb_build_object('type', p_type));

  if p_type = 'vehicle_problem' and d.status in ('courier_assigned', 'arrived_pickup') then
    perform public.log_delivery_event(p_delivery, 'courier_released', 'courier', v_label);
    perform public.start_search(p_delivery, 'search_restarted');
    return 'searching';
  end if;
  if p_type in ('recipient_absent', 'wrong_address', 'recipient_refused', 'product_problem')
     and d.status in ('picked_up', 'arrived_dropoff') then
    update public.deliveries set status = 'returning' where id = p_delivery;
    perform public.log_delivery_event(p_delivery, 'returning', 'courier', v_label);
    return 'returning';
  end if;
  return d.status;
end $$;

-- Motoboy confirma que devolveu na loja (o lojista também pode, via
-- merchant_confirm_return). Encerra como devolvida e liquida igual:
-- débito dos créditos do lojista + 100% do frete ao motoboy, sem
-- estorno automático. Idempotente pelo status.
create or replace function public.courier_confirm_return(p_delivery uuid) returns void
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status = 'returned' then return; end if;
  if d.status <> 'returning' then raise exception 'invalid_status'; end if;
  update public.deliveries set status = 'returned', delivered_at = now() where id = p_delivery;
  perform public.log_delivery_event(p_delivery, 'returned', 'courier', 'Devolução confirmada pelo entregador na loja');
  perform public.settle_delivery(p_delivery);
end $$;

-- Liquidação com descrição honesta: devolvida aparece como devolvida
-- no extrato do lojista e no ganho do motoboy (valores inalterados).
create or replace function public.settle_delivery(p_delivery uuid) returns void
language plpgsql set search_path = public as $$
declare d record; r record; v_balance bigint; v_returned boolean;
begin
  select * into d from public.deliveries where id = p_delivery;
  v_returned := d.status = 'returned';
  insert into public.financial_transactions(courier_id, delivery_id, kind, amount_cents, bucket, available_at, released_at, idempotency_key, description)
  values (d.courier_id, d.id, 'courier_earning', d.courier_payout_cents, 'available', now(), now(),
          'earning:' || d.id, case when v_returned then 'Entrega ' || d.code || ' (devolvida à loja)' else 'Entrega ' || d.code end)
  on conflict (idempotency_key) do nothing;
  if found then
    insert into public.wallets(courier_id, available_cents)
    values (d.courier_id, d.courier_payout_cents)
    on conflict (courier_id) do update
      set available_cents = public.wallets.available_cents + d.courier_payout_cents,
          updated_at = now();
  end if;
  if coalesce(d.platform_fee_cents, 0) > 0 then
    insert into public.platform_commissions(delivery_id, amount_cents, pricing_snapshot)
    values (d.id, d.platform_fee_cents, d.pricing_snapshot) on conflict (delivery_id) do nothing;
    insert into public.financial_transactions(delivery_id, kind, amount_cents, idempotency_key, description)
    values (d.id, 'platform_commission', d.platform_fee_cents, 'commission:' || d.id, 'Comissão entrega ' || d.code)
    on conflict (idempotency_key) do nothing;
  end if;
  -- Débito definitivo da reserva (entrega concluída OU devolvida:
  -- devolução não estorna, o percurso foi feito).
  select * into r from public.delivery_credit_reservations
   where delivery_id = p_delivery and status = 'reserved' for update;
  if found then
    update public.delivery_credit_reservations
       set status = 'settled', settled_at = now() where delivery_id = p_delivery;
    update public.merchant_credit_wallets
       set balance_cents = balance_cents - r.amount_cents,
           reserved_cents = greatest(reserved_cents - r.amount_cents, 0),
           updated_at = now()
     where merchant_id = r.merchant_id
     returning balance_cents into v_balance;
    insert into public.merchant_credit_transactions(
      merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
    values (r.merchant_id, p_delivery, 'delivery_debit', -r.amount_cents,
            coalesce(v_balance, 0),
            case when v_returned
              then 'Corrida ' || d.code || ' devolvida à loja — débito dos créditos'
              else 'Corrida ' || d.code || ' concluída — débito dos créditos' end,
            'credit-debit:' || p_delivery)
    on conflict (idempotency_key) do nothing;
  end if;
end $$;
