-- Ganho do motoboy entra no saldo na hora em que finaliza a entrega.
-- Sem prazo de liberação e sem código de entrega (decisão do dono, 14/12/2026).
-- As colunas/tabelas antigas ficam no banco; só saem da tela e da lógica.

delete from public.app_settings
where key in ('settlement_hours', 'code_ttl_minutes', 'code_max_attempts', 'code_max_sends');

create or replace function public.admin_update_setting(p_key text, p_value jsonb) returns void
language plpgsql set search_path = public as $$
declare v_old jsonb;
begin
  perform public.require_admin('settings');
  if p_key not in ('courier_location_max_age_s', 'offer_ttl_s', 'no_courier_timeout_s', 'max_offers_per_round')
    then raise exception 'invalid_setting'; end if;
  if jsonb_typeof(p_value) <> 'number' or (p_value #>> '{}')::numeric <= 0 or (p_value #>> '{}')::numeric > 100000 then
    raise exception 'invalid_value';
  end if;
  select value into v_old from public.app_settings where key = p_key;
  update public.app_settings set value = p_value, updated_at = now() where key = p_key;
  perform public.audit('admin.update_setting', 'app_settings', p_key, jsonb_build_object('old', v_old, 'new', p_value));
end $$;

-- Lançamentos financeiros ao concluir (idempotente): ganho já disponível.
create or replace function public.settle_delivery(p_delivery uuid) returns void
language plpgsql set search_path = public as $$
declare d record;
begin
  select * into d from public.deliveries where id = p_delivery;
  insert into public.financial_transactions(courier_id, delivery_id, kind, amount_cents, bucket, available_at, released_at, idempotency_key, description)
  values (d.courier_id, d.id, 'courier_earning', d.courier_payout_cents, 'available', now(), now(),
          'earning:' || d.id, 'Entrega ' || d.code)
  on conflict (idempotency_key) do nothing;
  if found then
    update public.wallets set available_cents = available_cents + d.courier_payout_cents, updated_at = now()
    where courier_id = d.courier_id;
  end if;
  insert into public.platform_commissions(delivery_id, amount_cents, pricing_snapshot)
  values (d.id, d.platform_fee_cents, d.pricing_snapshot) on conflict (delivery_id) do nothing;
  insert into public.financial_transactions(delivery_id, kind, amount_cents, idempotency_key, description)
  values (d.id, 'platform_commission', d.platform_fee_cents, 'commission:' || d.id, 'Comissão entrega ' || d.code)
  on conflict (idempotency_key) do nothing;
end $$;

-- Ganhos que estavam pendentes pelo prazo antigo entram no saldo agora.
do $$
declare t record;
begin
  for t in select * from public.financial_transactions
           where kind = 'courier_earning' and released_at is null
           for update loop
    update public.wallets
       set pending_cents = greatest(pending_cents - t.amount_cents, 0),
           available_cents = available_cents + t.amount_cents,
           updated_at = now()
     where courier_id = t.courier_id;
    update public.financial_transactions
       set bucket = 'available', available_at = now(), released_at = now()
     where id = t.id;
  end loop;
end $$;

-- Código de entrega não existe mais no fluxo.
drop function if exists public.issue_delivery_code(uuid, text);
drop function if exists public.confirm_delivery_with_code(uuid, boolean);
