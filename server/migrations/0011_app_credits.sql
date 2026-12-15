-- Créditos do app: saldo pré-pago do lojista para pagar corridas.
-- Regra simples: debita na confirmação da chamada; se a entrega for cancelada
-- antes da coleta (lojista ou equipe), o crédito volta automaticamente.
-- Depois da coleta não há estorno automático (a corrida aconteceu).

alter table public.deliveries drop constraint if exists deliveries_payment_method_check;
alter table public.deliveries add constraint deliveries_payment_method_check
  check (payment_method in ('pix', 'credit_card', 'app_credits'));

alter table public.payments drop constraint if exists payments_method_check;
alter table public.payments add constraint payments_method_check
  check (method in ('pix', 'credit_card', 'app_credits'));
alter table public.payments drop constraint if exists payments_environment_check;
alter table public.payments add constraint payments_environment_check
  check (environment in ('sandbox', 'production', 'app_credits'));

create table if not exists public.merchant_credit_wallets (
  merchant_id uuid primary key references public.merchants(id) on delete cascade,
  balance_cents bigint not null default 0 check (balance_cents >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.merchant_credit_transactions (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id) on delete cascade,
  delivery_id uuid references public.deliveries(id),
  kind text not null check (kind in ('admin_credit', 'admin_debit', 'delivery_debit', 'delivery_refund')),
  amount_cents bigint not null check (amount_cents <> 0), -- positivo entra, negativo sai
  balance_after_cents bigint not null check (balance_after_cents >= 0),
  description text,
  created_by uuid,
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);
create index if not exists merchant_credit_tx_merchant_idx
  on public.merchant_credit_transactions (merchant_id, created_at desc);

-- Devolve o crédito de uma entrega paga com créditos do app (idempotente).
create or replace function public.refund_app_credits(p_delivery uuid) returns boolean
language plpgsql set search_path = public as $$
declare p record; v_balance bigint;
begin
  select * into p from public.payments
   where delivery_id = p_delivery and method = 'app_credits' and status = 'confirmed'
   for update;
  if not found then return false; end if;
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
  update public.payments set status = 'refunded', updated_at = now() where id = p.id;
  return true;
end $$;

-- Cancelamento do lojista: crédito volta; Pix/cartão segue o estorno Asaas.
create or replace function public.merchant_cancel_delivery(p_delivery uuid, p_reason text) returns jsonb
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('merchant'); d record; v_refund uuid; v_credits boolean := false;
begin
  select * into d from public.deliveries where id = p_delivery and merchant_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status not in ('awaiting_payment', 'payment_failed', 'searching', 'no_courier', 'courier_assigned', 'arrived_pickup') then
    raise exception 'cannot_cancel_at_stage';
  end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  update public.deliveries set status = 'cancelled', cancelled_at = now(), cancel_reason = p_reason, cancelled_by = v_uid where id = p_delivery;
  update public.delivery_offers set status = 'superseded', responded_at = now() where delivery_id = p_delivery and status = 'pending';
  perform public.log_delivery_event(p_delivery, 'cancelled', 'merchant', p_reason);
  if d.payment_method = 'app_credits' then
    v_credits := public.refund_app_credits(p_delivery);
  else
    v_refund := public.request_refund_if_paid(p_delivery, 'Cancelado pelo lojista: ' || p_reason);
  end if;
  return jsonb_build_object('refund_id', v_refund, 'credits_refunded', v_credits);
end $$;

-- Cancelamento pela equipe: mesma regra, mas só devolve crédito antes da coleta.
create or replace function public.admin_cancel_delivery(p_delivery uuid, p_reason text) returns jsonb
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_admin('deliveries'); d record; v_refund uuid; v_credits boolean := false;
begin
  select * into d from public.deliveries where id = p_delivery for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status in ('delivered', 'returned', 'cancelled') then raise exception 'cannot_cancel_at_stage'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  update public.deliveries set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Cancelada pela equipe GO Delivery: ' || p_reason, cancelled_by = v_uid
  where id = p_delivery;
  update public.delivery_offers set status = 'superseded', responded_at = now() where delivery_id = p_delivery and status = 'pending';
  insert into public.delivery_status_history(delivery_id, event, actor_id, actor_role, reason)
  values (p_delivery, 'cancelled', v_uid, 'system', 'Cancelada pela equipe GO Delivery: ' || p_reason);
  if d.payment_method = 'app_credits' then
    if d.status in ('awaiting_payment', 'payment_failed', 'searching', 'no_courier', 'courier_assigned', 'arrived_pickup') then
      v_credits := public.refund_app_credits(p_delivery);
    end if;
  else
    v_refund := public.request_refund_if_paid(p_delivery, 'Cancelado pela equipe: ' || p_reason);
  end if;
  perform public.audit('admin.cancel_delivery', 'deliveries', p_delivery::text, jsonb_build_object('reason', p_reason, 'refund_id', v_refund, 'credits_refunded', v_credits));
  return jsonb_build_object('refund_id', v_refund, 'credits_refunded', v_credits);
end $$;
