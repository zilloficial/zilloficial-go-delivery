-- =====================================================================
-- Monetização GO Delivery — etapa 1: configuração, assinatura do
-- entregador, bloqueio por inadimplência e notificações.
--
-- Modelo PRONTO PARA ATIVAÇÃO, sem mudar o funcionamento atual:
-- o padrão semeado é o modelo vigente (1 = comissão por corrida, com o
-- platform_fee_bps atual preservado). O Super Admin ativa outro modelo
-- deliberadamente pela API de monetização; cada alteração vira uma nova
-- versão de configuração (auditoria + restaurar anterior), sem tocar
-- saldos, transações ou assinaturas já pagas.
--
-- Modelos: 1 comissão · 2 assinatura · 3 híbrido · 4 GO
-- (mensalidade + taxa de recarga do lojista + zero comissão).
-- =====================================================================
set search_path = public;

-- ---------------------------------------------------------------------
-- Configuração de monetização (singleton) + versões
-- ---------------------------------------------------------------------
create table if not exists public.monetization_config (
  id int primary key check (id = 1),
  model int not null default 1 check (model between 1 and 4),
  plan_name text not null default 'GO Entregador',
  subscriptions_enabled boolean not null default false,
  commission_enabled boolean not null default true,
  recharge_fee_enabled boolean not null default false,
  trial_enabled boolean not null default true,
  trial_days int not null default 30 check (trial_days between 1 and 3650),
  coupons_enabled boolean not null default false,
  bonuses_enabled boolean not null default true,
  auto_renew_enabled boolean not null default false,
  delinquency_block_enabled boolean not null default true,
  subscription_price_cents bigint not null default 9990 check (subscription_price_cents >= 0),
  grace_days int not null default 0 check (grace_days between 0 and 365),
  commission_bps int not null default 1500 check (commission_bps between 0 and 10000),
  custom_min_cents bigint not null default 2000 check (custom_min_cents >= 0),
  custom_max_cents bigint check (custom_max_cents is null or custom_max_cents >= custom_min_cents),
  version int not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

-- Semeia a partir do estado atual: comissão vigente e valores da Dinâmica.
insert into public.monetization_config(
  id, model, subscriptions_enabled, commission_enabled, recharge_fee_enabled,
  trial_enabled, trial_days, subscription_price_cents, commission_bps)
select 1, 1, false, true, false,
  coalesce((select (value #>> '{}')::int from public.app_settings where key = 'courier_trial_enabled'), 1) <> 0,
  least(greatest(coalesce((select (value #>> '{}')::int from public.app_settings where key = 'courier_trial_days'), 30), 1), 3650),
  coalesce((select (value #>> '{}')::bigint from public.app_settings where key = 'courier_subscription_cents'), 9990),
  coalesce((select platform_fee_bps from public.pricing_settings where active), 1500)
on conflict (id) do nothing;

create table if not exists public.monetization_config_versions (
  id uuid primary key default gen_random_uuid(),
  version int not null unique,
  config jsonb not null,
  previous_config jsonb,
  reason text,
  actor_id uuid,
  created_at timestamptz not null default now()
);
insert into public.monetization_config_versions(version, config, previous_config, reason)
select version, to_jsonb(c) - 'updated_by' - 'updated_at', null,
       'Modelo atual (comissão) — padrão antes da ativação do novo modelo'
  from public.monetization_config c where c.id = 1
on conflict (version) do nothing;

create or replace function public.monetization_current()
returns public.monetization_config
language sql stable set search_path = public as $$
  select * from public.monetization_config where id = 1;
$$;

create or replace function public.subscription_required() returns boolean
language sql stable set search_path = public as $$
  select coalesce((select subscriptions_enabled from public.monetization_config where id = 1), false);
$$;

-- Comissão efetiva por corrida (0 quando o modelo/toggle desliga).
create or replace function public.effective_commission_bps() returns int
language sql stable set search_path = public as $$
  select case when commission_enabled then commission_bps else 0 end
    from public.monetization_config where id = 1;
$$;

-- ---------------------------------------------------------------------
-- Assinatura do entregador: ciclo de vida completo, separado do cadastro.
-- status: trial (período gratuito) · active (ativa) · awaiting_payment
-- (aguardando pagamento) · near_due (próxima do vencimento) · expired
-- (vencida) · cancelled (cancelada) · exempt (isenta) · suspended.
-- A derivação autoritativa (datas + tolerância) vive na API; a coluna
-- status é o retrato persistido para listagens/relatórios.
-- ---------------------------------------------------------------------
alter table public.courier_subscriptions
  add column if not exists plan_name text not null default 'GO Entregador',
  add column if not exists price_cents bigint not null default 9990,
  add column if not exists status text not null default 'awaiting_payment',
  add column if not exists started_at timestamptz,
  add column if not exists current_period_start timestamptz,
  add column if not exists current_period_end timestamptz,
  add column if not exists trial_started_at timestamptz,
  add column if not exists next_due_at timestamptz,
  add column if not exists auto_renew boolean not null default false,
  add column if not exists cancelled_at timestamptz,
  add column if not exists exempt_until timestamptz,
  add column if not exists exempt_permanent boolean not null default false,
  add column if not exists suspended_at timestamptz,
  add column if not exists discount_bps int not null default 0,
  add column if not exists trial_used boolean not null default false,
  add column if not exists last_payment_at timestamptz,
  add column if not exists provider_subscription_id text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'courier_subscriptions_status_check') then
    alter table public.courier_subscriptions add constraint courier_subscriptions_status_check
      check (status in ('trial', 'active', 'awaiting_payment', 'near_due', 'expired',
                        'cancelled', 'exempt', 'suspended'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'courier_subscriptions_discount_check') then
    alter table public.courier_subscriptions add constraint courier_subscriptions_discount_check
      check (discount_bps between 0 and 10000 and price_cents >= 0);
  end if;
end $$;
create index if not exists courier_subscriptions_status_idx
  on public.courier_subscriptions(status, next_due_at);

-- Um período grátis por CPF (sobrevive à exclusão/recriação da conta).
create table if not exists public.subscription_trial_claims (
  cpf text primary key,
  courier_id uuid references public.couriers(id) on delete set null,
  claimed_at timestamptz not null default now()
);

-- Cliente do entregador no gateway (Asaas), criado uma única vez.
alter table public.couriers add column if not exists asaas_customer_id text;

-- ---------------------------------------------------------------------
-- Pagamentos da mensalidade: total, tarifa do gateway e receita líquida
-- registrados separados; crédito do período só após confirmação.
-- ---------------------------------------------------------------------
create table if not exists public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid not null references public.couriers(id) on delete cascade,
  amount_cents bigint not null check (amount_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  gateway_fee_cents bigint not null default 0 check (gateway_fee_cents >= 0),
  net_cents bigint not null default 0,
  method text not null check (method in ('pix', 'credit_card', 'balance', 'manual')),
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'failed', 'expired', 'refunded', 'chargeback', 'cancelled')),
  provider text not null default 'asaas',
  environment text not null default 'sandbox'
    check (environment in ('sandbox', 'production', 'test', 'internal')),
  provider_payment_id text unique,
  txid text,
  pix_qr_code text,
  pix_copy_paste text,
  invoice_url text,
  receipt_url text,
  period_start timestamptz,
  period_end timestamptz,
  auto_renew boolean not null default false,
  failure_reason text,
  idempotency_key text not null unique,
  paid_at timestamptz,
  refunded_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscription_payments_courier_idx
  on public.subscription_payments(courier_id, created_at desc);
create index if not exists subscription_payments_status_idx
  on public.subscription_payments(status, created_at desc);

-- Estorno de mensalidade no ledger (valor positivo, não mexe na carteira).
alter table public.financial_transactions
  drop constraint if exists financial_transactions_kind_check;
alter table public.financial_transactions
  add constraint financial_transactions_kind_check
  check (kind in ('merchant_charge', 'courier_earning', 'earning_release', 'payout',
                  'payout_reversal', 'refund', 'platform_commission', 'challenge_bonus',
                  'subscription_charge', 'subscription_refund'));

-- ---------------------------------------------------------------------
-- Notificações sem duplicar (push + interna pelos canais existentes:
-- inserir em notifications dispara SSE e web-push).
-- ---------------------------------------------------------------------
alter table public.notifications add column if not exists dedup_key text;
create unique index if not exists notifications_dedup_uniq
  on public.notifications(user_id, dedup_key) where dedup_key is not null;

create or replace function public.notify_user_dedup(
  p_user uuid, p_type text, p_title text, p_body text,
  p_data jsonb default '{}', p_dedup text default null) returns boolean
language plpgsql set search_path = public as $$
begin
  insert into public.notifications(user_id, type, title, body, data, dedup_key)
  values (p_user, p_type, p_title, p_body, coalesce(p_data, '{}'::jsonb), p_dedup)
  on conflict (user_id, dedup_key) where dedup_key is not null do nothing;
  return found;
end $$;

-- ---------------------------------------------------------------------
-- Elegibilidade para receber chamados (regra única, usada no dispatch,
-- no aceite, no ficar online e nas listagens de disponíveis).
-- Cadastro gratuito; receber chamados exige assinatura válida quando o
-- modelo/toggle de mensalidade está ativo.
-- ---------------------------------------------------------------------
create or replace function public.courier_subscription_eligible(p_courier uuid)
returns boolean language plpgsql stable set search_path = public as $$
declare cfg record; s record;
begin
  select * into cfg from public.monetization_config where id = 1;
  if cfg is null or not cfg.subscriptions_enabled then return true; end if;
  select * into s from public.courier_subscriptions where courier_id = p_courier;
  if not found then return false; end if;
  if s.status in ('suspended', 'cancelled') or s.suspended_at is not null then return false; end if;
  if s.exempt_permanent then return true; end if;
  if s.exempt_until is not null and s.exempt_until > now() then return true; end if;
  if s.trial_ends_at is not null and s.trial_ends_at > now() then return true; end if;
  if s.paid_until is not null
     and s.paid_until + make_interval(days => cfg.grace_days) > now() then return true; end if;
  -- Toggle de bloqueio desligado: vencida continua vencida, mas não bloqueia.
  if not cfg.delinquency_block_enabled then return true; end if;
  return false;
end $$;

-- Cria a assinatura de um entregador APROVADO quando o modelo exige:
-- período grátis (dias configuráveis, 1 por CPF/conta) ou aguardando
-- pagamento. Cadastro não aprovado não cria nada nem consome o grátis.
-- Idempotente; retorna a linha (ou null quando não se aplica).
create or replace function public.ensure_courier_subscription(p_courier uuid)
returns public.courier_subscriptions
language plpgsql set search_path = public as $$
declare cfg record; c record; s record; v_cpf text; v_trial timestamptz; v_claimed boolean := false;
begin
  select * into cfg from public.monetization_config where id = 1;
  select * into c from public.couriers where id = p_courier;
  if not found or c.approval_status <> 'approved' then return null; end if;
  select * into s from public.courier_subscriptions where courier_id = p_courier for update;
  if found then return s; end if;
  if cfg is null or not cfg.subscriptions_enabled then return null; end if;
  select cpf into v_cpf from public.profiles where id = p_courier;
  if cfg.trial_enabled and cfg.trial_days >= 1 then
    if v_cpf is not null then
      insert into public.subscription_trial_claims(cpf, courier_id)
      values (v_cpf, p_courier) on conflict (cpf) do nothing;
      v_claimed := found;
    else
      v_claimed := true; -- sem CPF no cadastro: 1 período por conta
    end if;
    if v_claimed then v_trial := now() + make_interval(days => cfg.trial_days); end if;
  end if;
  insert into public.courier_subscriptions(
    courier_id, plan_name, price_cents, status, started_at,
    current_period_start, current_period_end,
    trial_started_at, trial_ends_at, next_due_at, trial_used)
  values (
    p_courier, cfg.plan_name, cfg.subscription_price_cents,
    case when v_trial is not null then 'trial' else 'awaiting_payment' end,
    now(),
    case when v_trial is not null then now() end, v_trial,
    case when v_trial is not null then now() end, v_trial, v_trial,
    v_trial is not null)
  on conflict (courier_id) do nothing
  returning * into s;
  if s.courier_id is null then
    select * into s from public.courier_subscriptions where courier_id = p_courier;
    return s;
  end if;
  if v_trial is not null then
    perform public.notify_user_dedup(p_courier, 'subscription_trial_started',
      'Período gratuito ativado',
      'Você ganhou ' || cfg.trial_days || case when cfg.trial_days = 1 then ' dia' else ' dias' end
        || ' grátis para receber entregas. Depois, a mensalidade é de R$ '
        || to_char(cfg.subscription_price_cents / 100.0, 'FM999G990D00') || '.',
      jsonb_build_object('trial_ends_at', v_trial),
      'subscription:trial_started:' || p_courier);
  end if;
  return s;
end $$;

-- Aprovação definitiva inicia o período grátis (quando o modelo exige).
create or replace function public.set_courier_approval(
  p_courier uuid, p_status public.approval_status, p_notes text default null,
  p_provider text default null, p_reference text default null) returns void
language plpgsql set search_path = public as $$
declare s record; v_body text;
begin
  update public.couriers set approval_status = p_status, approval_notes = p_notes,
    approved_at = case when p_status = 'approved' then now() else null end,
    verification_provider = coalesce(p_provider, verification_provider),
    verification_reference = coalesce(p_reference, verification_reference),
    is_online = case when p_status = 'approved' then is_online else false end
  where id = p_courier;
  update public.courier_documents set status = p_status where courier_id = p_courier;
  if p_status = 'approved' then
    select * into s from public.ensure_courier_subscription(p_courier);
  end if;
  v_body := case p_status
    when 'approved' then
      case when s.trial_ends_at is not null and s.trial_ends_at > now()
        then 'Você já pode ficar online e receber entregas no seu período gratuito.'
        when s.courier_id is not null and s.status = 'awaiting_payment'
        then 'Para receber entregas, regularize sua mensalidade no aplicativo.'
        else 'Você já pode ficar online e receber entregas.' end
    when 'rejected' then coalesce(p_notes, 'Revise seus documentos e envie novamente.')
    else 'Estamos verificando seus documentos.' end;
  perform public.notify_user(p_courier, 'account_update',
    case p_status when 'approved' then 'Cadastro aprovado!'
      when 'rejected' then 'Cadastro não aprovado' else 'Cadastro em análise' end,
    v_body);
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (null, 'courier.approval', 'couriers', p_courier::text,
          jsonb_build_object('status', p_status, 'provider', p_provider));
end $$;

-- Ficar online exige assinatura válida (quando o modelo exige).
create or replace function public.courier_set_online(
  p_online boolean, p_lat double precision default null,
  p_lng double precision default null, p_accuracy real default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); v_c record;
begin
  select * into v_c from public.couriers where id = v_uid for update;
  if p_online then
    if v_c.approval_status <> 'approved' then raise exception 'courier_not_approved'; end if;
    if not public.courier_subscription_eligible(v_uid) then
      raise exception 'subscription_expired';
    end if;
    if not public.courier_has_valid_cnh(v_uid) then raise exception 'cnh_expired'; end if;
    if p_lat is null or p_lng is null then raise exception 'location_required'; end if;
    perform public.courier_update_location(p_lat, p_lng, p_accuracy);
    update public.couriers set is_online = true where id = v_uid;
    insert into public.courier_sessions(courier_id) values (v_uid) on conflict do nothing;
  else
    update public.couriers set is_online = false where id = v_uid;
    update public.courier_sessions set ended_at = now() where courier_id = v_uid and ended_at is null;
    update public.delivery_offers set status = 'expired', responded_at = now()
     where courier_id = v_uid and status = 'pending';
  end if;
  return jsonb_build_object('online', p_online);
end $$;

-- Chamado só para elegível (assinatura válida) — dispatch da 0017 + regra.
create or replace function public.dispatch_delivery(p_delivery uuid) returns int
language plpgsql set search_path = public as $$
declare
  d record; v_elapsed double precision; v_radius int; v_created int := 0;
  v_ttl int := public.setting_int('offer_ttl_s', 20);
  v_timeout int := public.setting_int('no_courier_timeout_s', 120);
  v_max int := public.setting_int('max_offers_per_round', 8);
  v_loc_age int := public.setting_int('courier_location_max_age_s', 120);
  v_pref_window int := public.setting_int('preferred_courier_window_s', 60);
  v_pref_radius int := public.setting_int('preferred_courier_radius_m', 15000);
  v_zone_initial int;
  r record;
begin
  select * into d from public.deliveries where id = p_delivery for update skip locked;
  if not found or d.status <> 'searching' then return 0; end if;
  update public.delivery_offers set status = 'expired'
   where delivery_id = d.id and status = 'pending' and expires_at <= now();
  v_elapsed := extract(epoch from now() - d.search_started_at);
  if v_elapsed >= v_timeout then
    if not exists (select 1 from public.delivery_offers where delivery_id = d.id and status = 'pending') then
      update public.deliveries set status = 'no_courier' where id = d.id;
      perform public.log_delivery_event(d.id, 'no_courier', 'system');
    end if;
    return 0;
  end if;
  v_radius := public.dispatch_radius_m(v_elapsed);
  v_zone_initial := nullif(d.pricing_snapshot #>> '{zone,dispatch_radius_initial_m}', '')::int;
  if v_zone_initial is not null and v_elapsed < 15 then
    v_radius := least(greatest(public.setting_int('dispatch_radius_max_m', 10000), v_zone_initial), v_zone_initial);
  end if;
  for r in
    select c.id as courier_id, public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)::int as dist
    from public.couriers c
    join public.courier_locations l on l.courier_id = c.id
    where c.approval_status = 'approved' and c.is_online
      and public.courier_subscription_eligible(c.id)
      and l.recorded_at > now() - make_interval(secs => v_loc_age)
      and public.haversine_m(l.lat, l.lng, d.pickup_lat, d.pickup_lng)
          <= greatest(v_radius, case when d.preferred_courier_id = c.id then v_pref_radius else 0 end)
      and public.courier_has_valid_cnh(c.id)
      and (d.preferred_courier_id is null or v_elapsed >= v_pref_window or c.id = d.preferred_courier_id)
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

-- Aceite exige assinatura válida (entrega já iniciada nunca é interrompida).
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
  if o.status <> 'pending' or o.expires_at <= now() or d.status <> 'searching' then
    raise exception 'offer_expired';
  end if;
  if not exists (select 1 from public.couriers where id = v_uid and approval_status = 'approved' and is_online) then
    raise exception 'courier_not_available';
  end if;
  if not public.courier_subscription_eligible(v_uid) then
    raise exception 'subscription_expired';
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

-- Ofertas pendentes somem para quem perdeu a elegibilidade.
create or replace function public.my_pending_offers()
returns table (offer_id uuid, delivery_id uuid, expires_at timestamptz, payout_cents bigint, merchant_name text,
  pickup_address text, pickup_lat double precision, pickup_lng double precision, distance_to_pickup_m int,
  trip_distance_m int, trip_duration_s int, dropoff_district text, dropoff_lat double precision, dropoff_lng double precision,
  package_category public.package_category, package_size public.package_size, route_polyline text,
  dropoff_address text, dropoff_number text, dropoff_city text, dropoff_state text,
  stops_count int, stops jsonb)
language sql stable set search_path = public as $$
  select o.id, d.id, o.expires_at, o.payout_cents, d.pickup_name, d.pickup_address,
    d.pickup_lat, d.pickup_lng, o.distance_to_pickup_m,
    d.distance_m, d.duration_s, d.dropoff_district,
    round(d.dropoff_lat::numeric, 3)::double precision, round(d.dropoff_lng::numeric, 3)::double precision,
    d.package_category, d.package_size, d.route_polyline,
    d.dropoff_address, d.dropoff_number, d.dropoff_city, d.dropoff_state,
    greatest(coalesce(s.stops_count, 1), 1),
    coalesce(s.stops, '[]'::jsonb)
  from public.delivery_offers o join public.deliveries d on d.id = o.delivery_id
  left join lateral (
    select count(*)::int as stops_count,
      jsonb_agg(jsonb_build_object(
        'seq', st.seq, 'address', st.address, 'number', st.number,
        'district', st.district, 'city', st.city, 'state', st.state
      ) order by st.seq) as stops
    from public.delivery_stops st where st.delivery_id = d.id
  ) s on true
  where o.courier_id = public.auth_uid() and o.status = 'pending' and o.expires_at > now()
    and d.status = 'searching'
    and public.courier_subscription_eligible(o.courier_id)
  order by o.created_at;
$$;

-- Contagem de disponíveis para o lojista só conta elegíveis.
create or replace function public.available_couriers_near(
  p_lat double precision, p_lng double precision, p_radius_m int default 5000)
returns int language plpgsql stable set search_path = public as $$
declare v_count int;
begin
  perform public.require_role('merchant');
  select count(*) into v_count
  from public.couriers c
  join public.courier_locations l on l.courier_id = c.id
  where c.approval_status = 'approved' and c.is_online
    and public.courier_subscription_eligible(c.id)
    and l.recorded_at > now() - make_interval(secs => public.setting_int('courier_location_max_age_s', 120))
    and public.haversine_m(l.lat, l.lng, p_lat, p_lng) <= least(greatest(p_radius_m, 500), 15000)
    and not exists (select 1 from public.deliveries d where d.courier_id = c.id and public.is_active_status(d.status));
  return v_count;
end $$;

-- Toggle de bonificações: desligado, desafios não creditam (padrão ligado).
create or replace function public.evaluate_challenges(p_courier uuid) returns int
language plpgsql set search_path = public as $$
declare ch record; v_count int; v_done int := 0;
begin
  if exists (select 1 from public.monetization_config where id = 1 and not bonuses_enabled) then
    return 0;
  end if;
  for ch in
    select * from public.challenges
     where active and now() >= starts_at and now() <= ends_at
       and not exists (select 1 from public.challenge_completions cc
                        where cc.challenge_id = challenges.id and cc.courier_id = p_courier)
  loop
    select count(*) into v_count from public.deliveries
     where courier_id = p_courier and status = 'delivered'
       and delivered_at >= ch.starts_at and delivered_at <= ch.ends_at;
    if v_count >= ch.target_deliveries then
      insert into public.challenge_completions(challenge_id, courier_id, deliveries_count, bonus_cents)
      values (ch.id, p_courier, v_count,
              case when ch.reward_kind = 'bonus' then ch.bonus_cents else null end)
      on conflict (challenge_id, courier_id) do nothing;
      if found then
        v_done := v_done + 1;
        if ch.reward_kind = 'bonus' and ch.bonus_cents > 0 then
          insert into public.financial_transactions(
            courier_id, kind, amount_cents, bucket, available_at, released_at,
            idempotency_key, description, metadata)
          values (p_courier, 'challenge_bonus', ch.bonus_cents, 'available', now(), now(),
                  'challenge:' || ch.id || ':' || p_courier,
                  'Desafio concluído: ' || ch.title,
                  jsonb_build_object('challenge_id', ch.id))
          on conflict (idempotency_key) do nothing;
          if found then
            insert into public.wallets(courier_id, available_cents)
            values (p_courier, ch.bonus_cents)
            on conflict (courier_id) do update
              set available_cents = public.wallets.available_cents + ch.bonus_cents,
                  updated_at = now();
          end if;
        end if;
        perform public.notify_user(p_courier, 'challenge_completed',
          '🏆 Desafio concluído!',
          case when ch.reward_kind = 'bonus'
            then ch.title || ' — bônus de R$ ' || to_char(ch.bonus_cents / 100.0, 'FM999G990D00') || ' creditado no seu saldo.'
            else ch.title || ' — benefício: ' || coalesce(ch.benefit_text, '') end,
          jsonb_build_object('challenge_id', ch.id));
      end if;
    end if;
  end loop;
  return v_done;
end $$;
