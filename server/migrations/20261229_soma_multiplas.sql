-- Soma e débito único das entregas múltiplas (regra do Zill, 2026-12-17):
-- entregador que sai com três entregas do mesmo lojista recebe referente
-- a cada uma (8 + 12 + 15 = 35; 3 × 8 = 24). Os créditos ficam
-- RESERVADOS pelo total desde a confirmação (não gasta duas vezes), mas
-- o débito definitivo do lojista e o crédito ao entregador acontecem
-- uma única vez, ao confirmar a ÚLTIMA entrega do lote — nunca uma por
-- vez no meio. Cancelada por desvio/prazo sai do total (reserva liberada,
-- R$ 0); devolvida entra no acerto; justificativa aprovada recoloca o
-- valor no lote. Entrega única: lote de uma, debita na conclusão.
set search_path = public;

alter table public.deliveries
  add column if not exists batch_id uuid,
  add column if not exists batch_deferred_at timestamptz,
  add column if not exists batch_settled_at timestamptz;
create index if not exists deliveries_batch_idx
  on public.deliveries(batch_id) where batch_id is not null;

-- Lote = entregas do mesmo lojista com o mesmo entregador na mesma
-- saída/fila. Ao aceitar (ou nascer adicionada na rota), entra no lote
-- aberto daquele par; sem lote aberto, abre um novo. Liberada antes da
-- coleta sai do lote (volta para a busca sem contaminar o acerto).
create or replace function public.assign_delivery_batch() returns trigger
language plpgsql set search_path = public as $$
declare v_batch uuid;
begin
  if new.courier_id is null then
    if new.batch_deferred_at is null then new.batch_id := null; end if;
    return new;
  end if;
  if new.batch_id is null
     and new.status in ('courier_assigned', 'arrived_pickup', 'picked_up',
                        'arrived_dropoff', 'returning') then
    select o.batch_id into v_batch from public.deliveries o
     where o.merchant_id = new.merchant_id and o.courier_id = new.courier_id
       and o.id <> new.id and o.batch_id is not null
       and o.batch_settled_at is null
       and (o.status in ('courier_assigned', 'arrived_pickup', 'picked_up',
                         'arrived_dropoff', 'returning')
            or o.batch_deferred_at is not null)
     order by o.created_at asc limit 1;
    new.batch_id := coalesce(v_batch, gen_random_uuid());
  end if;
  return new;
end $$;
drop trigger if exists deliveries_assign_batch on public.deliveries;
create trigger deliveries_assign_batch
  before insert or update of courier_id, status on public.deliveries
  for each row execute function public.assign_delivery_batch();

-- Acerto único do lote: ganhos por entrega no extrato do motoboy, mas
-- carteira creditada uma vez pelo total; débito único no extrato do
-- lojista com a lista (8,00 + 12,00 + 15,00 = 35,00). Idempotente pelas
-- chaves earning:<entrega> e credit-debit:batch:<lote> (lote de uma
-- mantém a chave antiga credit-debit:<entrega>).
create or replace function public.settle_delivery_batch(p_batch uuid) returns boolean
language plpgsql set search_path = public as $$
declare d record; v_courier uuid; v_merchant uuid;
  v_payout bigint := 0; v_inserted bigint := 0; v_reserved bigint := 0;
  v_balance bigint; v_codes text; v_values text; v_count int := 0;
  v_first uuid; v_returned boolean;
begin
  perform 1 from public.deliveries where batch_id = p_batch for update;
  if exists (select 1 from public.deliveries where batch_id = p_batch
              and status in ('courier_assigned', 'arrived_pickup', 'picked_up',
                             'arrived_dropoff', 'returning')) then
    return false; -- ainda tem entrega ativa: acerto espera a última
  end if;
  for d in
    select * from public.deliveries
     where batch_id = p_batch and batch_deferred_at is not null
       and batch_settled_at is null
     order by queue_position asc nulls last, created_at asc
  loop
    v_courier := d.courier_id; v_merchant := d.merchant_id;
    v_first := coalesce(v_first, d.id); v_count := v_count + 1;
    v_returned := d.status = 'returned';
    insert into public.financial_transactions(
      courier_id, delivery_id, kind, amount_cents, bucket, available_at,
      released_at, idempotency_key, description)
    values (d.courier_id, d.id, 'courier_earning', d.courier_payout_cents,
            'available', now(), now(), 'earning:' || d.id,
            case when v_returned then 'Entrega ' || d.code || ' (devolvida à loja)'
                 else 'Entrega ' || d.code end)
    on conflict (idempotency_key) do nothing;
    if found then v_inserted := v_inserted + d.courier_payout_cents; end if;
    v_payout := v_payout + d.courier_payout_cents;
    if coalesce(d.platform_fee_cents, 0) > 0 then
      insert into public.platform_commissions(delivery_id, amount_cents, pricing_snapshot)
      values (d.id, d.platform_fee_cents, d.pricing_snapshot)
      on conflict (delivery_id) do nothing;
      insert into public.financial_transactions(
        delivery_id, kind, amount_cents, idempotency_key, description)
      values (d.id, 'platform_commission', d.platform_fee_cents,
              'commission:' || d.id, 'Comissão entrega ' || d.code)
      on conflict (idempotency_key) do nothing;
    end if;
    v_codes := coalesce(v_codes || ', ', '') || d.code;
    v_values := coalesce(v_values || ' + ', '')
      || to_char(d.price_total_cents / 100.0, 'FM999G990D00');
  end loop;
  if v_count = 0 then return false; end if;

  if v_inserted > 0 then
    insert into public.wallets(courier_id, available_cents)
    values (v_courier, v_inserted)
    on conflict (courier_id) do update
      set available_cents = public.wallets.available_cents + v_inserted,
          updated_at = now();
  end if;

  -- Débito único: soma das reservas do lote, uma linha só no extrato.
  select coalesce(sum(r.amount_cents), 0) into v_reserved
    from public.delivery_credit_reservations r
    join public.deliveries dd on dd.id = r.delivery_id
   where dd.batch_id = p_batch and dd.batch_deferred_at is not null
     and dd.batch_settled_at is null and r.status = 'reserved';
  if v_reserved > 0 then
    update public.delivery_credit_reservations r
       set status = 'settled', settled_at = now()
      from public.deliveries dd
     where dd.id = r.delivery_id and dd.batch_id = p_batch
       and dd.batch_deferred_at is not null and dd.batch_settled_at is null
       and r.status = 'reserved';
    update public.merchant_credit_wallets
       set balance_cents = balance_cents - v_reserved,
           reserved_cents = greatest(reserved_cents - v_reserved, 0),
           updated_at = now()
     where merchant_id = v_merchant
     returning balance_cents into v_balance;
    insert into public.merchant_credit_transactions(
      merchant_id, delivery_id, kind, amount_cents, balance_after_cents,
      description, idempotency_key)
    values (v_merchant, v_first, 'delivery_debit', -v_reserved,
            coalesce(v_balance, 0),
            case when v_count > 1
              then 'Lote de ' || v_count || ' entregas (' || v_codes || '): '
                   || v_values || ' = '
                   || to_char(v_reserved / 100.0, 'FM999G990D00')
                   || ' — débito único dos créditos na última entrega'
              else 'Corrida ' || v_codes || ' concluída — débito dos créditos' end,
            case when v_count > 1 then 'credit-debit:batch:' || p_batch
                 else 'credit-debit:' || v_first end)
    on conflict (idempotency_key) do nothing;
  end if;

  update public.deliveries set batch_settled_at = now()
   where batch_id = p_batch and batch_deferred_at is not null
     and batch_settled_at is null;
  return true;
end $$;

-- Liquidação por entrega vira: concluiu/devolveu com outras ativas no
-- lote = aguarda (reservado, sem debitar nem pagar); era a última =
-- acerta o lote inteiro de uma vez.
create or replace function public.settle_delivery(p_delivery uuid) returns void
language plpgsql set search_path = public as $$
declare d record;
begin
  select * into d from public.deliveries where id = p_delivery for update;
  if not found then return; end if;
  if d.batch_id is null then
    update public.deliveries set batch_id = gen_random_uuid()
     where id = p_delivery returning batch_id into d.batch_id;
  end if;
  update public.deliveries
     set batch_deferred_at = coalesce(batch_deferred_at, now())
   where id = p_delivery;
  perform public.settle_delivery_batch(d.batch_id);
end $$;

-- Última ativa saiu sem concluir (cancelou, liberou, desvio/prazo):
-- acerta o que já estava concluído aguardando, sem esperar ninguém.
create or replace function public.settle_batch_after_exit() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.batch_id is not null
     and old.status in ('courier_assigned', 'arrived_pickup', 'picked_up',
                        'arrived_dropoff', 'returning')
     and new.status not in ('courier_assigned', 'arrived_pickup', 'picked_up',
                            'arrived_dropoff', 'returning') then
    perform public.settle_delivery_batch(old.batch_id);
  end if;
  return new;
end $$;
drop trigger if exists deliveries_settle_batch_after_exit on public.deliveries;
create trigger deliveries_settle_batch_after_exit
  after update of status on public.deliveries
  for each row execute function public.settle_batch_after_exit();

-- Justificativa aprovada recoloca o valor no lote: se o lote ainda tem
-- entrega ativa, re-reserva os créditos e aguarda o acerto único no fim
-- (sem debitar/pagar na hora); lote já acertado ou entrega sozinha segue
-- o fluxo imediato. Teto de negativo é frente paralela — não mexe aqui.
create or replace function public.decide_route_justification(
  p_justification uuid, p_approve boolean, p_note text default null
) returns jsonb
language plpgsql set search_path = public as $$
declare v_admin uuid := public.require_admin('support'); j record; d record;
  v_balance bigint; v_paid boolean := false; v_deferred boolean := false;
begin
  select * into j from public.route_justifications where id = p_justification for update;
  if not found then raise exception 'justification_not_found'; end if;
  if j.status <> 'pending' then raise exception 'justification_already_decided'; end if;
  select * into d from public.deliveries where id = j.delivery_id for update;

  if not p_approve then
    update public.route_justifications
       set status = 'denied', decided_by = v_admin, decided_at = now(), decision_note = p_note
     where id = p_justification;
    perform public.notify_user(d.courier_id, 'route_justification_denied', 'Justificativa não aprovada',
      'O suporte analisou sua justificativa da entrega ' || d.code || ' e não aprovou a liberação do valor. A corrida segue como está.',
      jsonb_build_object('delivery_id', d.id, 'justification_id', j.id));
    insert into public.audit_logs(actor_id, action, entity, entity_id, data)
    values (v_admin, 'support.deny_route_justification', 'route_justifications', j.id::text,
      jsonb_build_object('delivery_id', d.id, 'code', d.code, 'note', p_note));
    return jsonb_build_object('status', 'denied', 'paid', false);
  end if;

  if d.status in ('picked_up', 'arrived_dropoff') then
    update public.deliveries
       set route_deviation_since = null, route_deviation_warned_at = null,
           route_deviation_points = 0, route_deviation_max_m = 0,
           leg_started_at = now(),
           deadline_reminded_10_at = null, deadline_reminded_5_at = null
     where id = d.id;
  elsif d.status = 'cancelled' and d.cancel_kind in ('route_deviation', 'deadline') then
    if d.batch_id is not null and d.batch_settled_at is null and exists (
      select 1 from public.deliveries o where o.batch_id = d.batch_id and o.id <> d.id
        and o.status in ('courier_assigned', 'arrived_pickup', 'picked_up',
                         'arrived_dropoff', 'returning')) then
      -- Volta para o lote: re-reserva e espera o acerto único da última.
      if d.payment_method = 'app_credits' then
        select balance_cents into v_balance from public.merchant_credit_wallets
         where merchant_id = d.merchant_id for update;
        if coalesce(v_balance, 0) < d.price_total_cents then
          raise exception 'merchant_insufficient_credits';
        end if;
        update public.delivery_credit_reservations
           set status = 'reserved', released_at = null, settled_at = null
         where delivery_id = d.id;
        if found then
          update public.merchant_credit_wallets
             set reserved_cents = reserved_cents + d.price_total_cents, updated_at = now()
           where merchant_id = d.merchant_id;
          update public.payments set status = 'confirmed', updated_at = now()
           where delivery_id = d.id and method = 'app_credits' and status = 'refunded';
        end if;
      end if;
      update public.deliveries set batch_deferred_at = now() where id = d.id;
      v_deferred := true;
    else
      if d.payment_method = 'app_credits' then
        select balance_cents into v_balance from public.merchant_credit_wallets
         where merchant_id = d.merchant_id for update;
        -- Teto do negativo: -R$ 8,00, nao mais que isso (aprovacao
        -- espera a recarga do lojista alem disso).
        if coalesce(v_balance, 0) - d.price_total_cents < -800 then
          raise exception 'merchant_negative_limit';
        end if;
        update public.merchant_credit_wallets
           set balance_cents = balance_cents - d.price_total_cents, updated_at = now()
         where merchant_id = d.merchant_id
         returning balance_cents into v_balance;
        insert into public.merchant_credit_transactions(
          merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
        values (d.merchant_id, d.id, 'delivery_debit', -d.price_total_cents, v_balance,
                'Corrida ' || d.code || ' — desvio justificado aprovado pelo suporte',
                'credit-justification:' || d.id)
        on conflict (idempotency_key) do nothing;
        if not found then raise exception 'justification_already_paid'; end if;
      end if;
      insert into public.financial_transactions(
        courier_id, delivery_id, kind, amount_cents, bucket, available_at, released_at,
        idempotency_key, description)
      values (d.courier_id, d.id, 'courier_earning', d.courier_payout_cents, 'available',
              now(), now(), 'earning:' || d.id,
              'Entrega ' || d.code || ' — desvio justificado aprovado')
      on conflict (idempotency_key) do nothing;
      if found then
        insert into public.wallets(courier_id, available_cents)
        values (d.courier_id, d.courier_payout_cents)
        on conflict (courier_id) do update
          set available_cents = public.wallets.available_cents + d.courier_payout_cents,
              updated_at = now();
        v_paid := true;
      end if;
      update public.deliveries
         set batch_deferred_at = coalesce(batch_deferred_at, now()),
             batch_settled_at = now()
       where id = d.id;
    end if;
  else
    raise exception 'justification_not_applicable';
  end if;

  update public.route_justifications
     set status = 'approved', decided_by = v_admin, decided_at = now(), decision_note = p_note
   where id = p_justification;
  perform public.log_delivery_event(d.id, 'route_justification_approved', 'system',
    'Suporte aprovou a justificativa de desvio e liberou o valor da entrega',
    jsonb_build_object('justification_id', j.id, 'paid', v_paid, 'deferred_to_batch', v_deferred));
  perform public.notify_user(d.courier_id, 'route_justification_approved', 'Justificativa aprovada',
    case when v_deferred
      then 'O suporte aprovou sua justificativa da entrega ' || d.code || '. O valor entra no total do lote e cai junto no fim da última entrega.'
      else 'O suporte aprovou sua justificativa da entrega ' || d.code || ' e liberou o valor da entrega para você.' end,
    jsonb_build_object('delivery_id', d.id, 'justification_id', j.id));
  perform public.notify_user(d.merchant_id, 'route_justification_approved', 'Desvio justificado aprovado',
    'O suporte comprovou o desvio justificado (blitz/acidente) na entrega ' || d.code || ' e o valor da corrida foi cobrado dos seus créditos.',
    jsonb_build_object('delivery_id', d.id, 'justification_id', j.id));
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (v_admin, 'support.approve_route_justification', 'route_justifications', j.id::text,
    jsonb_build_object('delivery_id', d.id, 'code', d.code, 'paid', v_paid,
                       'deferred_to_batch', v_deferred, 'note', p_note));
  return jsonb_build_object('status', 'approved', 'paid', v_paid, 'deferred', v_deferred);
end $$;
