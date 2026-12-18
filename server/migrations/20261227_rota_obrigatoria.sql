-- Rota obrigatória após a coleta (regra do Zill, 2026-12-17):
-- pegou a entrega, segue direto ao cliente pela quilometragem cobrada do
-- lojista. Desvio persistente (monitorado no servidor a cada GPS) avisa o
-- entregador e, persistindo, cancela: estorno integral ao lojista e o
-- entregador recebe R$ 0 por ela. Enquanto carrega uma entrega, não coleta
-- outra (pode ter aceitado antes, coleta só depois de entregar a atual).

insert into public.app_settings(key, value) values
  ('route_deviation_tolerance_m', '300'::jsonb),      -- afastamento da rota tolerado
  ('route_deviation_warn_after_s', '120'::jsonb),     -- fora da rota por esse tempo = aviso
  ('route_deviation_cancel_after_s', '180'::jsonb),   -- após o aviso, persistindo = cancela
  ('route_deviation_max_accuracy_m', '50'::jsonb),    -- GPS pior que isso não conta
  ('route_deviation_min_points', '3'::jsonb),          -- pontos consistentes mínimos
  ('delivery_deadline_minutes', '30'::jsonb)           -- prazo da coleta à entrega
on conflict (key) do nothing;

alter table public.deliveries
  add column if not exists route_ack_at timestamptz,
  add column if not exists route_deviation_since timestamptz,
  add column if not exists route_deviation_warned_at timestamptz,
  add column if not exists route_deviation_points int not null default 0,
  add column if not exists route_deviation_max_m int not null default 0,
  add column if not exists route_ridden_m int not null default 0,
  add column if not exists route_last_lat double precision,
  add column if not exists route_last_lng double precision,
  add column if not exists cancel_kind text,
  add column if not exists deadline_reminded_10_at timestamptz,
  add column if not exists deadline_reminded_5_at timestamptz,
  add column if not exists physically_delivered_at timestamptz,
  add column if not exists queue_position int,
  add column if not exists leg_started_at timestamptz,
  add column if not exists leg_route_polyline text,
  add column if not exists leg_origin_lat double precision,
  add column if not exists leg_origin_lng double precision;

-- Coleta: registra a ciência da regra e bloqueia nova coleta carregando outra.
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
  -- Fila ordenada (regra do Zill): coletar as entregas da fila é o fluxo
  -- normal; a ordem é a da coleta. O relógio de 30 min e a rota obrigatória
  -- valem para a entrega da vez (menor queue_position carregando); as
  -- seguintes esperam a vez sem relógio correndo.
  update public.deliveries
     set status = p_to,
         picked_up_at = case when p_to = 'picked_up' then now() else picked_up_at end,
         route_ack_at = case when p_to = 'picked_up' then now() else route_ack_at end,
         queue_position = case when p_to = 'picked_up' then
           (select coalesce(max(o.queue_position), 0) + 1 from public.deliveries o
             where o.courier_id = v_uid and o.id <> p_delivery
               and o.status in ('picked_up', 'arrived_dropoff'))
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

-- Aviso de desvio ao entregador (uma vez por episódio; o servidor decide).
create or replace function public.route_deviation_warn(p_delivery uuid, p_meta jsonb default '{}') returns boolean
language plpgsql set search_path = public as $$
declare d record;
begin
  select * into d from public.deliveries where id = p_delivery and status = 'picked_up' for update;
  if not found or d.route_deviation_warned_at is not null then return false; end if;
  update public.deliveries set route_deviation_warned_at = now() where id = p_delivery;
  perform public.log_delivery_event(p_delivery, 'route_deviation_warning', 'system',
    'Entregador fora da rota da entrega', p_meta);
  perform public.notify_user(d.courier_id, 'route_deviation_warning', 'Você saiu da rota da entrega',
    'Volte para a rota da entrega ' || d.code || ' e siga direto ao cliente. Se continuar fora da rota, a corrida será cancelada, o lojista será estornado e você não recebe por ela.',
    jsonb_build_object('delivery_id', d.id));
  return true;
end $$;

-- Cancelamento por desvio: estorno integral ao lojista, entregador R$ 0
-- (settle_delivery só roda em entregue/devolvida, então nada é lançado).
create or replace function public.cancel_delivery_route_deviation(p_delivery uuid, p_meta jsonb default '{}') returns boolean
language plpgsql set search_path = public as $$
declare d record; v_credits boolean := false; v_refund uuid;
  v_reason text := 'Cancelada por desvio de rota: o entregador saiu da rota após a coleta. Valor estornado ao lojista.';
begin
  select * into d from public.deliveries where id = p_delivery and status = 'picked_up' for update;
  if not found then return false; end if;
  update public.deliveries
     set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason, cancelled_by = null,
         cancel_kind = 'route_deviation'
   where id = p_delivery;
  update public.delivery_offers set status = 'superseded', responded_at = now()
   where delivery_id = p_delivery and status = 'pending';
  perform public.log_delivery_event(p_delivery, 'cancelled', 'system', v_reason,
    coalesce(p_meta, '{}'::jsonb) || jsonb_build_object(
      'cancel_kind', 'route_deviation', 'charged_distance_m', d.distance_m,
      'courier_payout_cents', 0));
  if d.payment_method = 'app_credits' then
    v_credits := public.refund_app_credits(p_delivery);
  else
    v_refund := public.request_refund_if_paid(p_delivery, v_reason);
  end if;
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (null, 'system.cancel_route_deviation', 'deliveries', p_delivery::text,
    coalesce(p_meta, '{}'::jsonb) || jsonb_build_object(
      'code', d.code, 'charged_distance_m', d.distance_m,
      'credits_refunded', v_credits, 'refund_id', v_refund));
  return true;
end $$;

-- ---------------------------------------------------------------------
-- Prazo de entrega (regra do Zill, 2026-12-17): 30 min da coleta.
-- Estourou: cancela por prazo, estorna o lojista, entregador R$ 0 — mesmo
-- que conclua fisicamente depois (registra, mas não paga nem desfaz).
-- Desvio e prazo são motivos distintos; o primeiro que acontecer vale
-- (ambas as funções só agem em status carregando, sob lock).
-- Ocorrência/devolução: 'returning' sai do status carregando, então a
-- contagem encerra e a devolução segue a regra atual (cobrada e paga).
create or replace function public.delivery_deadline_tick() returns int
language plpgsql set search_path = public as $$
declare d record; v_min int := public.setting_int('delivery_deadline_minutes', 30);
  v_count int := 0; v_credits boolean; v_refund uuid;
  v_reason text;
begin
  -- Lembretes faltando ~10 e ~5 minutos (uma vez cada).
  for d in
    select * from public.deliveries
     where status in ('picked_up', 'arrived_dropoff') and leg_started_at is not null
       and deadline_reminded_10_at is null
       and leg_started_at + make_interval(mins => v_min) - interval '10 minutes' <= now()
       and leg_started_at + make_interval(mins => v_min) > now()
     for update skip locked
  loop
    update public.deliveries set deadline_reminded_10_at = now() where id = d.id;
    perform public.notify_user(d.courier_id, 'delivery_deadline_reminder', 'Faltam 10 minutos',
      'Faltam cerca de 10 minutos do prazo da entrega ' || d.code || '. Siga direto ao cliente: passando de ' || v_min || ' minutos da coleta, a corrida cancela, o lojista é estornado e você não recebe por ela.',
      jsonb_build_object('delivery_id', d.id));
  end loop;
  for d in
    select * from public.deliveries
     where status in ('picked_up', 'arrived_dropoff') and leg_started_at is not null
       and deadline_reminded_5_at is null
       and leg_started_at + make_interval(mins => v_min) - interval '5 minutes' <= now()
       and leg_started_at + make_interval(mins => v_min) > now()
     for update skip locked
  loop
    update public.deliveries set deadline_reminded_5_at = now() where id = d.id;
    perform public.notify_user(d.courier_id, 'delivery_deadline_reminder', 'Faltam 5 minutos',
      'Faltam cerca de 5 minutos do prazo da entrega ' || d.code || '. Passando de ' || v_min || ' minutos da coleta, a corrida cancela e você não recebe por ela.',
      jsonb_build_object('delivery_id', d.id));
  end loop;

  -- Estouro do prazo.
  v_reason := 'Cancelada por prazo: passou de ' || v_min || ' minutos da coleta sem concluir. Valor estornado ao lojista.';
  for d in
    select * from public.deliveries
     where status in ('picked_up', 'arrived_dropoff') and leg_started_at is not null
       and leg_started_at + make_interval(mins => v_min) <= now()
     for update skip locked
  loop
    update public.deliveries
       set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason,
           cancelled_by = null, cancel_kind = 'deadline'
     where id = d.id;
    update public.delivery_offers set status = 'superseded', responded_at = now()
     where delivery_id = d.id and status = 'pending';
    perform public.log_delivery_event(d.id, 'cancelled', 'system', v_reason,
      jsonb_build_object('cancel_kind', 'deadline', 'deadline_minutes', v_min,
        'picked_up_at', d.picked_up_at, 'leg_started_at', d.leg_started_at, 'courier_payout_cents', 0));
    if d.payment_method = 'app_credits' then
      v_credits := public.refund_app_credits(d.id);
    else
      v_refund := public.request_refund_if_paid(d.id, v_reason);
    end if;
    perform public.notify_user(d.courier_id, 'delivery_deadline_expired', 'Prazo estourado',
      'Passou de ' || v_min || ' minutos: a corrida ' || d.code || ' foi cancelada, o valor foi estornado ao lojista e você não recebe por esta entrega, mesmo concluindo. Você ainda pode registrar a entrega física no app.',
      jsonb_build_object('delivery_id', d.id));
    insert into public.audit_logs(actor_id, action, entity, entity_id, data)
    values (null, 'system.cancel_deadline', 'deliveries', d.id::text,
      jsonb_build_object('code', d.code, 'deadline_minutes', v_min,
        'picked_up_at', d.picked_up_at, 'leg_started_at', d.leg_started_at, 'credits_refunded', v_credits, 'refund_id', v_refund));
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- Conclusão física após cancelamento por prazo/desvio: fecha o ciclo e
-- avisa o lojista, SEM pagamento e SEM desfazer o estorno.
create or replace function public.courier_confirm_physical_delivery(p_delivery uuid) returns boolean
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status <> 'cancelled' or d.cancel_kind not in ('deadline', 'route_deviation') then
    raise exception 'invalid_status';
  end if;
  if d.physically_delivered_at is not null then return false; end if;
  update public.deliveries set physically_delivered_at = now() where id = p_delivery;
  perform public.log_delivery_event(p_delivery, 'physically_delivered', 'courier',
    'Entregador registrou a entrega física após o cancelamento (sem pagamento)');
  perform public.notify_user(d.merchant_id, 'delivery_physically_delivered', 'Pedido entregue fisicamente',
    'O entregador registrou que o pedido ' || d.code || ' chegou ao cliente. A corrida segue cancelada e o valor estornado — sem nova cobrança.',
    jsonb_build_object('delivery_id', d.id));
  return true;
end $$;

-- Ao concluir/cancelar/devolver a entrega da vez, começa o relógio da
-- próxima da fila (30 min novos), com origem onde ele está.
create or replace function public.promote_next_queue_leg() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.status in ('picked_up', 'arrived_dropoff')
     and new.status in ('delivered', 'cancelled', 'returned')
     and new.courier_id is not null then
    update public.deliveries n
       set leg_started_at = now(),
           leg_origin_lat = coalesce(new.route_last_lat, new.dropoff_lat),
           leg_origin_lng = coalesce(new.route_last_lng, new.dropoff_lng),
           leg_route_polyline = null
     where n.id = (
       select o.id from public.deliveries o
        where o.courier_id = new.courier_id
          and o.status in ('picked_up', 'arrived_dropoff')
          and o.leg_started_at is null
        order by o.queue_position asc nulls last, o.picked_up_at asc
        limit 1);
  end if;
  return new;
end $$;
drop trigger if exists deliveries_promote_next_leg on public.deliveries;
create trigger deliveries_promote_next_leg
  after update of status on public.deliveries
  for each row execute function public.promote_next_queue_leg();

-- ---------------------------------------------------------------------
-- Desvio justificado (blitz, acidente, rua fechada): foto + depoimento
-- viram chamado ao suporte. Aprovando, reverte o estorno (debita os
-- créditos do lojista de novo) e credita o valor ao entregador, uma
-- única vez. Negando, mantém cancelamento/estorno e R$ 0.
-- Justificativa durante o aviso (antes de cancelar): ao aprovar, limpa
-- o episódio de desvio e reinicia o relógio da perna — libera sem punir.
create table if not exists public.route_justifications (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id),
  courier_id uuid not null references public.couriers(id),
  reason text not null check (reason in ('blitz', 'acidente', 'rua_fechada', 'outro')),
  statement text not null check (char_length(trim(statement)) between 10 and 1000),
  photo_path text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied')),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);
create index if not exists route_justifications_pending_idx
  on public.route_justifications(status, created_at desc);
create unique index if not exists route_justifications_one_pending
  on public.route_justifications(delivery_id) where status = 'pending';

-- Abrir justificativa: durante a entrega (carregando) ou até 24h após
-- cancelamento por desvio/prazo. Foto é obrigatória (path do upload).
create or replace function public.courier_open_route_justification(
  p_delivery uuid, p_reason text, p_statement text, p_photo_path text
) returns uuid
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record; v_id uuid;
begin
  if p_reason not in ('blitz', 'acidente', 'rua_fechada', 'outro') then
    raise exception 'invalid_reason';
  end if;
  if coalesce(trim(p_photo_path), '') = '' then raise exception 'photo_required'; end if;
  if char_length(trim(coalesce(p_statement, ''))) < 10 then
    raise exception 'statement_required';
  end if;
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if not (
    d.status in ('picked_up', 'arrived_dropoff')
    or (d.status = 'cancelled' and d.cancel_kind in ('route_deviation', 'deadline')
        and d.cancelled_at > now() - interval '24 hours')
  ) then
    raise exception 'justification_window_closed';
  end if;
  insert into public.route_justifications(delivery_id, courier_id, reason, statement, photo_path)
  values (p_delivery, v_uid, p_reason, trim(p_statement), p_photo_path)
  returning id into v_id;
  perform public.log_delivery_event(p_delivery, 'route_justification_opened', 'courier',
    'Justificativa de desvio enviada ao suporte (' || p_reason || ')',
    jsonb_build_object('justification_id', v_id, 'reason', p_reason));
  return v_id;
exception when unique_violation then
  raise exception 'justification_already_pending';
end $$;

-- Decisão do suporte. Aprovar:
--  - ainda carregando: limpa o episódio de desvio e reinicia o relógio
--    da perna (libera sem cancelar; o pagamento segue o fluxo normal);
--  - cancelada por desvio/prazo: debita os créditos do lojista de novo
--    (reverte o estorno; decisão do Zill 2026-12-17: saldo insuficiente
--    NÃO bloqueia — a carteira fica negativa e a próxima recarga cobre
--    o negativo primeiro) e credita o valor da entrega ao entregador
--    uma única vez (idempotente).
create or replace function public.decide_route_justification(
  p_justification uuid, p_approve boolean, p_note text default null
) returns jsonb
language plpgsql set search_path = public as $$
declare v_admin uuid := public.require_admin('support'); j record; d record;
  v_balance bigint; v_paid boolean := false;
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
    -- Reverte o estorno: debita o lojista de novo (só créditos do app;
    -- Pix/cartão estornado não volta por aqui — suporte trata à parte).
    if d.payment_method = 'app_credits' then
      insert into public.merchant_credit_wallets(merchant_id) values (d.merchant_id)
      on conflict (merchant_id) do nothing;
      -- Saldo pode ficar negativo só até -R$ 8,00 (teto do Zill):
      -- além disso a aprovação espera a recarga do lojista.
      select balance_cents into v_balance from public.merchant_credit_wallets
       where merchant_id = d.merchant_id for update;
      if v_balance - d.price_total_cents < -800 then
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
    -- Credita o entregador uma única vez (mesma chave do settle normal).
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
  else
    raise exception 'justification_not_applicable';
  end if;

  update public.route_justifications
     set status = 'approved', decided_by = v_admin, decided_at = now(), decision_note = p_note
   where id = p_justification;
  perform public.log_delivery_event(d.id, 'route_justification_approved', 'system',
    'Suporte aprovou a justificativa de desvio e liberou o valor da entrega',
    jsonb_build_object('justification_id', j.id, 'paid', v_paid));
  perform public.notify_user(d.courier_id, 'route_justification_approved', 'Justificativa aprovada',
    'O suporte aprovou sua justificativa da entrega ' || d.code || ' e liberou o valor da entrega para você.',
    jsonb_build_object('delivery_id', d.id, 'justification_id', j.id));
  perform public.notify_user(d.merchant_id, 'route_justification_approved', 'Desvio justificado aprovado',
    'O suporte comprovou o desvio justificado (blitz/acidente) na entrega ' || d.code || ' e o valor da corrida foi cobrado dos seus créditos.'
    || case when coalesce(v_balance, 0) < 0
         then ' Seu saldo ficou negativo: recarregue sua carteira para voltar a chamar motoboy — a recarga cobre o negativo primeiro.'
         else '' end,
    jsonb_build_object('delivery_id', d.id, 'justification_id', j.id,
                       'merchant_balance_cents', v_balance));
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (v_admin, 'support.approve_route_justification', 'route_justifications', j.id::text,
    jsonb_build_object('delivery_id', d.id, 'code', d.code, 'paid', v_paid, 'note', p_note));
  return jsonb_build_object('status', 'approved', 'paid', v_paid, 'merchant_balance_cents', v_balance);
end $$;
