-- =====================================================================
-- GO Delivery — Funções de negócio (todas validam o usuário no servidor)
-- =====================================================================
set search_path = public, extensions;

-- ---------------------------------------------------------------------
-- Helpers de identidade
-- ---------------------------------------------------------------------
create or replace function public.my_role() returns public.user_role
language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and deleted_at is null;
$$;

create or replace function public.require_role(p_role public.user_role) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.profiles where id = v_uid and role = p_role and deleted_at is null) then
    raise exception 'forbidden_role' using errcode = '42501';
  end if;
  return v_uid;
end $$;

create or replace function public.audit(p_action text, p_entity text, p_entity_id text, p_data jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into public.audit_logs(actor_id, action, entity, entity_id, data) values (auth.uid(), p_action, p_entity, p_entity_id, p_data);
$$;

create or replace function public.notify_user(p_user uuid, p_type text, p_title text, p_body text, p_data jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into public.notifications(user_id, type, title, body, data) values (p_user, p_type, p_title, p_body, p_data);
$$;

-- ---------------------------------------------------------------------
-- Cadastro: cria perfil a partir dos metadados do Supabase Auth
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_role public.user_role;
  v_terms text;
begin
  if m->>'role' not in ('merchant', 'courier') then
    raise exception 'invalid_role';
  end if;
  v_role := (m->>'role')::public.user_role;
  insert into public.profiles(id, role, full_name, cpf, phone, email, birth_date)
  values (new.id, v_role, trim(m->>'full_name'), nullif(m->>'cpf', ''), nullif(m->>'phone', ''), new.email,
          nullif(m->>'birth_date', '')::date);
  if v_role = 'merchant' then
    insert into public.merchants(id, trade_name, legal_name, cnpj, segment, business_phone)
    values (new.id, coalesce(nullif(trim(m->>'trade_name'), ''), trim(m->>'full_name')), nullif(trim(m->>'legal_name'), ''),
            nullif(m->>'cnpj', ''), nullif(m->>'segment', ''), nullif(m->>'business_phone', ''));
    -- endereço de coleta informado no cadastro (ajustado no mapa)
    if m ? 'address' and (m->'address'->>'lat') is not null then
      insert into public.merchant_addresses(merchant_id, cep, street, number, district, city, state, complement, reference, location, is_default)
      values (new.id, regexp_replace(m->'address'->>'cep', '\D', '', 'g'), m->'address'->>'street', m->'address'->>'number',
              m->'address'->>'district', m->'address'->>'city', upper(m->'address'->>'state'),
              nullif(m->'address'->>'complement', ''), nullif(m->'address'->>'reference', ''),
              extensions.st_setsrid(extensions.st_makepoint((m->'address'->>'lng')::float8, (m->'address'->>'lat')::float8), 4326)::extensions.geography, true);
      update public.merchants set onboarding_completed = true where id = new.id;
    end if;
  else
    insert into public.couriers(id) values (new.id);
    insert into public.wallets(courier_id) values (new.id);
  end if;
  v_terms := m->>'terms_version';
  if v_terms is not null then
    insert into public.terms_acceptances(user_id, document, version, user_agent) values
      (new.id, 'terms', v_terms, m->>'user_agent'), (new.id, 'privacy', v_terms, m->>'user_agent');
  end if;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- campos que o usuário NUNCA pode alterar diretamente
create or replace function public.guard_profile_update() returns trigger language plpgsql as $$
begin
  if current_setting('role', true) in ('authenticated', 'anon') then
    if new.role is distinct from old.role or new.id is distinct from old.id
       or new.deleted_at is distinct from old.deleted_at or new.email is distinct from old.email
       or (old.cpf is not null and new.cpf is distinct from old.cpf) then
      raise exception 'protected_fields';
    end if;
  end if;
  return new;
end $$;
create trigger profiles_guard before update on public.profiles for each row execute function public.guard_profile_update();

create or replace function public.guard_merchant_update() returns trigger language plpgsql as $$
begin
  if current_setting('role', true) in ('authenticated', 'anon') and new.asaas_customer_id is distinct from old.asaas_customer_id then
    raise exception 'protected_fields';
  end if;
  return new;
end $$;
create trigger merchants_guard before update on public.merchants for each row execute function public.guard_merchant_update();

-- ---------------------------------------------------------------------
-- Motoboy: dados de recebimento, envio para análise, online/offline, GPS
-- ---------------------------------------------------------------------
create or replace function public.courier_update_payout_info(p_key_type text, p_key text, p_holder text)
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier');
begin
  if p_key_type not in ('cpf', 'cnpj', 'email', 'phone', 'evp') or coalesce(trim(p_key), '') = '' or coalesce(trim(p_holder), '') = '' then
    raise exception 'invalid_pix';
  end if;
  update public.couriers set pix_key_type = p_key_type, pix_key = trim(p_key), pix_holder_name = trim(p_holder) where id = v_uid;
  perform public.audit('courier.update_pix', 'couriers', v_uid::text, jsonb_build_object('key_type', p_key_type));
end $$;

create or replace function public.courier_submit_for_review() returns public.approval_status
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); v_status public.approval_status;
begin
  select approval_status into v_status from public.couriers where id = v_uid for update;
  if v_status = 'approved' then return v_status; end if;
  if not exists (select 1 from public.courier_vehicles where courier_id = v_uid) then raise exception 'missing_vehicle'; end if;
  if (select count(distinct doc_type) from public.courier_documents where courier_id = v_uid) < 3 then raise exception 'missing_documents'; end if;
  if (select pix_key from public.couriers where id = v_uid) is null then raise exception 'missing_pix'; end if;
  if (select avatar_path from public.profiles where id = v_uid) is null then raise exception 'missing_avatar'; end if;
  -- NÃO aprova automaticamente: fica em análise até a verificação real (provedor externo ou equipe via service role)
  update public.couriers set approval_status = 'in_review', onboarding_completed = true where id = v_uid;
  perform public.audit('courier.submit_review', 'couriers', v_uid::text);
  return 'in_review';
end $$;

-- usado pelo provedor de verificação / equipe (service role) — não exposto a usuários
create or replace function public.set_courier_approval(p_courier uuid, p_status public.approval_status, p_notes text default null, p_provider text default null, p_reference text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.couriers set approval_status = p_status, approval_notes = p_notes,
    approved_at = case when p_status = 'approved' then now() else null end,
    verification_provider = coalesce(p_provider, verification_provider),
    verification_reference = coalesce(p_reference, verification_reference),
    is_online = case when p_status = 'approved' then is_online else false end
  where id = p_courier;
  update public.courier_documents set status = p_status where courier_id = p_courier;
  perform public.notify_user(p_courier, 'account_update',
    case p_status when 'approved' then 'Cadastro aprovado!' when 'rejected' then 'Cadastro não aprovado' else 'Cadastro em análise' end,
    case p_status when 'approved' then 'Você já pode ficar online e receber entregas.'
      when 'rejected' then coalesce(p_notes, 'Revise seus documentos e envie novamente.')
      else 'Estamos verificando seus documentos.' end);
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (null, 'courier.approval', 'couriers', p_courier::text, jsonb_build_object('status', p_status, 'provider', p_provider));
end $$;
revoke all on function public.set_courier_approval from public, anon, authenticated;

create or replace function public.courier_has_valid_cnh(p_courier uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.courier_documents where courier_id = p_courier and doc_type = 'cnh' and cnh_expires_at >= current_date);
$$;

create or replace function public.courier_update_location(p_lat double precision, p_lng double precision, p_accuracy real default null, p_heading real default null, p_speed real default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public.require_role('courier');
  v_point geography := st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography;
  v_prev record;
  v_step double precision := 0;
  v_delivery uuid;
begin
  if p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'invalid_coordinates'; end if;
  select location, recorded_at into v_prev from public.courier_locations where courier_id = v_uid;
  if found then
    v_step := st_distance(v_prev.location, v_point);
    -- descarta saltos impossíveis (> 150 km/h) para o odômetro
    if v_step > greatest(extract(epoch from now() - v_prev.recorded_at), 1) * 42 then v_step := 0; end if;
  end if;
  insert into public.courier_locations(courier_id, location, accuracy_m, heading, speed_mps, recorded_at)
  values (v_uid, v_point, p_accuracy, p_heading, p_speed, now())
  on conflict (courier_id) do update set location = excluded.location, accuracy_m = excluded.accuracy_m,
    heading = excluded.heading, speed_mps = excluded.speed_mps, recorded_at = excluded.recorded_at;

  if coalesce(p_accuracy, 0) <= 100 and v_step > 3 then
    update public.courier_sessions set distance_m = distance_m + v_step where courier_id = v_uid and ended_at is null;
  end if;

  select id into v_delivery from public.deliveries where courier_id = v_uid and public.is_active_status(status) limit 1;
  if v_delivery is not null then
    insert into public.delivery_locations(delivery_id, courier_id, lat, lng, accuracy_m, heading)
    values (v_delivery, v_uid, p_lat, p_lng, p_accuracy, p_heading);
  end if;
  return jsonb_build_object('active_delivery', v_delivery);
end $$;

create or replace function public.courier_set_online(p_online boolean, p_lat double precision default null, p_lng double precision default null, p_accuracy real default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid := public.require_role('courier'); v_c record;
begin
  select * into v_c from public.couriers where id = v_uid for update;
  if p_online then
    if v_c.approval_status <> 'approved' then raise exception 'courier_not_approved'; end if;
    if not public.courier_has_valid_cnh(v_uid) then raise exception 'cnh_expired'; end if;
    if p_lat is null or p_lng is null then raise exception 'location_required'; end if;
    perform public.courier_update_location(p_lat, p_lng, p_accuracy);
    update public.couriers set is_online = true where id = v_uid;
    insert into public.courier_sessions(courier_id) values (v_uid) on conflict do nothing;
  else
    update public.couriers set is_online = false where id = v_uid;
    update public.courier_sessions set ended_at = now() where courier_id = v_uid and ended_at is null;
    -- ofertas pendentes deixam de valer
    update public.delivery_offers set status = 'expired', responded_at = now() where courier_id = v_uid and status = 'pending';
  end if;
  return jsonb_build_object('online', p_online);
end $$;

-- Indicador para o lojista: só a QUANTIDADE de motoboys disponíveis, nunca posições
create or replace function public.available_couriers_near(p_lat double precision, p_lng double precision, p_radius_m int default 5000)
returns int language plpgsql stable security definer set search_path = public, extensions as $$
declare v_count int;
begin
  perform public.require_role('merchant');
  select count(*) into v_count
  from public.couriers c
  join public.courier_locations l on l.courier_id = c.id
  where c.approval_status = 'approved' and c.is_online
    and l.recorded_at > now() - make_interval(secs => public.setting_int('courier_location_max_age_s', 120))
    and st_dwithin(l.location, st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography, least(greatest(p_radius_m, 500), 15000))
    and not exists (select 1 from public.deliveries d where d.courier_id = c.id and public.is_active_status(d.status));
  return v_count;
end $$;

-- ---------------------------------------------------------------------
-- Histórico de status + notificações automáticas
-- ---------------------------------------------------------------------
create or replace function public.log_delivery_event(p_delivery uuid, p_event text, p_actor_role text, p_reason text default null, p_meta jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into public.delivery_status_history(delivery_id, event, actor_id, actor_role, reason, metadata)
  values (p_delivery, p_event, case when p_actor_role = 'system' then null else auth.uid() end, p_actor_role, p_reason, p_meta);
$$;

create or replace function public.on_delivery_event() returns trigger
language plpgsql security definer set search_path = public as $$
declare d record; v_title text; v_body text; v_to_merchant boolean := true; v_to_courier boolean := false;
begin
  select * into d from public.deliveries where id = new.delivery_id;
  case new.event
    when 'courier_assigned' then v_title := 'Entregador encontrado'; v_body := 'Um entregador aceitou a entrega ' || d.code || '.'; v_to_courier := true;
    when 'arrived_pickup' then v_title := 'Entregador chegou'; v_body := 'O entregador chegou ao seu estabelecimento.';
    when 'picked_up' then v_title := 'Pedido coletado'; v_body := 'O pedido ' || d.code || ' foi coletado.';
    when 'to_dropoff' then v_title := 'Pedido em transporte'; v_body := 'O pedido está a caminho do destino.';
    when 'delivered' then v_title := 'Entrega concluída'; v_body := 'A entrega ' || d.code || ' foi concluída.';
    when 'returned' then v_title := 'Pedido devolvido'; v_body := 'O pedido ' || d.code || ' foi devolvido ao estabelecimento.';
    when 'returning' then v_title := 'Pedido retornando'; v_body := coalesce(new.reason, 'O entregador está retornando com o pedido.');
    when 'cancelled' then v_title := 'Entrega cancelada'; v_body := coalesce(new.reason, 'A entrega ' || d.code || ' foi cancelada.'); v_to_courier := d.courier_id is not null;
    when 'no_courier' then v_title := 'Nenhum entregador disponível'; v_body := 'Ninguém aceitou a entrega ' || d.code || '. Você pode buscar novamente ou cancelar.';
    when 'payment_confirmed' then v_title := 'Pagamento confirmado'; v_body := 'Pagamento da entrega ' || d.code || ' confirmado. Buscando entregador.';
    when 'payment_failed' then v_title := 'Falha no pagamento'; v_body := 'Não foi possível confirmar o pagamento da entrega ' || d.code || '.';
    when 'courier_released' then v_title := 'Buscando novo entregador'; v_body := 'O entregador anterior não pôde seguir. Já estamos buscando outro, sem nova cobrança.';
    when 'incident' then v_title := 'Ocorrência na entrega'; v_body := coalesce(new.reason, 'O entregador registrou uma ocorrência.');
    else return new;
  end case;
  if v_to_merchant then
    perform public.notify_user(d.merchant_id, 'delivery_' || new.event, v_title, v_body, jsonb_build_object('delivery_id', d.id));
  end if;
  if v_to_courier and d.courier_id is not null then
    perform public.notify_user(d.courier_id, 'delivery_' || new.event,
      case new.event when 'courier_assigned' then 'Entrega aceita' when 'cancelled' then 'Solicitação cancelada' else v_title end,
      case new.event when 'courier_assigned' then 'Siga até ' || d.pickup_name || ' para a coleta.' else v_body end,
      jsonb_build_object('delivery_id', d.id));
  end if;
  return new;
end $$;
create trigger delivery_event_notify after insert on public.delivery_status_history
  for each row execute function public.on_delivery_event();

-- ---------------------------------------------------------------------
-- Distribuição progressiva (2 → 4 → 6 → 10 km)
-- ---------------------------------------------------------------------
create or replace function public.dispatch_radius_m(p_elapsed_s double precision) returns int
language sql immutable as $$
  select case when p_elapsed_s < 15 then 2000 when p_elapsed_s < 30 then 4000 when p_elapsed_s < 60 then 6000 else 10000 end;
$$;

create or replace function public.dispatch_delivery(p_delivery uuid) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  d record; v_elapsed double precision; v_radius int; v_created int := 0;
  v_ttl int := public.setting_int('offer_ttl_s', 20);
  v_timeout int := public.setting_int('no_courier_timeout_s', 120);
  v_max int := public.setting_int('max_offers_per_round', 8);
  v_loc_age int := public.setting_int('courier_location_max_age_s', 120);
  r record;
begin
  select * into d from public.deliveries where id = p_delivery for update skip locked;
  if not found or d.status <> 'searching' then return 0; end if;

  update public.delivery_offers set status = 'expired' where delivery_id = d.id and status = 'pending' and expires_at <= now();

  v_elapsed := extract(epoch from now() - d.search_started_at);
  if v_elapsed >= v_timeout then
    if not exists (select 1 from public.delivery_offers where delivery_id = d.id and status = 'pending') then
      update public.deliveries set status = 'no_courier' where id = d.id;
      perform public.log_delivery_event(d.id, 'no_courier', 'system');
    end if;
    return 0;
  end if;

  v_radius := public.dispatch_radius_m(v_elapsed);
  for r in
    select c.id as courier_id, st_distance(l.location, d.pickup_location)::int as dist
    from public.couriers c
    join public.courier_locations l on l.courier_id = c.id
    where c.approval_status = 'approved' and c.is_online
      and l.recorded_at > now() - make_interval(secs => v_loc_age)
      and st_dwithin(l.location, d.pickup_location, v_radius)
      and public.courier_has_valid_cnh(c.id)
      and not exists (select 1 from public.deliveries x where x.courier_id = c.id and public.is_active_status(x.status))
      and not exists (select 1 from public.delivery_offers o where o.courier_id = c.id and o.status = 'pending')
      and not exists (select 1 from public.delivery_offers o where o.delivery_id = d.id and o.courier_id = c.id and o.search_round = d.search_round)
      and not exists (select 1 from public.delivery_status_history h where h.delivery_id = d.id and h.event = 'courier_released' and h.actor_id = c.id)
    order by l.location <-> d.pickup_location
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
revoke all on function public.dispatch_delivery from public, anon, authenticated;

create or replace function public.dispatch_tick() returns int
language plpgsql security definer set search_path = public as $$
declare r record; v_total int := 0;
begin
  for r in select id from public.deliveries where status = 'searching' order by search_started_at loop
    v_total := v_total + public.dispatch_delivery(r.id);
  end loop;
  return v_total;
end $$;
revoke all on function public.dispatch_tick from public, anon, authenticated;

create or replace function public.start_search(p_delivery uuid, p_event text default 'searching') returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.deliveries set status = 'searching', search_round = search_round + 1, search_started_at = now(), courier_id = null
  where id = p_delivery;
  perform public.log_delivery_event(p_delivery, p_event, 'system');
  if p_event <> 'searching' then perform public.log_delivery_event(p_delivery, 'searching', 'system'); end if;
  perform public.dispatch_delivery(p_delivery);
end $$;
revoke all on function public.start_search from public, anon, authenticated;

-- Ofertas pendentes do motoboy — só os campos necessários (sem telefone/endereço completo do destinatário)
create or replace function public.my_pending_offers()
returns table (offer_id uuid, delivery_id uuid, expires_at timestamptz, payout_cents bigint, merchant_name text,
  pickup_address text, pickup_lat double precision, pickup_lng double precision, distance_to_pickup_m int,
  trip_distance_m int, trip_duration_s int, dropoff_district text, dropoff_lat double precision, dropoff_lng double precision,
  package_category public.package_category, package_size public.package_size, route_polyline text)
language sql stable security definer set search_path = public, extensions as $$
  select o.id, d.id, o.expires_at, o.payout_cents, d.pickup_name, d.pickup_address,
    st_y(d.pickup_location::geometry), st_x(d.pickup_location::geometry), o.distance_to_pickup_m,
    d.distance_m, d.duration_s, d.dropoff_district,
    -- destino aproximado (~110 m) até o aceite
    round(st_y(d.dropoff_location::geometry)::numeric, 3)::double precision, round(st_x(d.dropoff_location::geometry)::numeric, 3)::double precision,
    d.package_category, d.package_size, d.route_polyline
  from public.delivery_offers o join public.deliveries d on d.id = o.delivery_id
  where o.courier_id = auth.uid() and o.status = 'pending' and o.expires_at > now() and d.status = 'searching'
  order by o.created_at;
$$;

-- ACEITE ATÔMICO: o primeiro que aceitar leva; os demais recebem 'already_taken'
create or replace function public.accept_delivery_offer(p_offer uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); o record; v_delivery uuid; v_target uuid;
begin
  -- Ordem de travamento fixa (entrega → oferta) para evitar deadlock entre aceites simultâneos
  select delivery_id into v_target from public.delivery_offers where id = p_offer and courier_id = v_uid;
  if v_target is null then raise exception 'offer_not_found'; end if;
  perform 1 from public.deliveries where id = v_target for update;
  select * into o from public.delivery_offers where id = p_offer and courier_id = v_uid for update;
  if o.status <> 'pending' or o.expires_at <= now() then raise exception 'offer_expired'; end if;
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

create or replace function public.reject_delivery_offer(p_offer uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier');
begin
  update public.delivery_offers set status = 'rejected', responded_at = now()
  where id = p_offer and courier_id = v_uid and status = 'pending';
end $$;

-- ---------------------------------------------------------------------
-- Andamento da entrega (motoboy)
-- ---------------------------------------------------------------------
create or replace function public.courier_advance(p_delivery uuid, p_to public.delivery_status) returns public.delivery_status
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if not ((d.status = 'courier_assigned' and p_to = 'arrived_pickup')
       or (d.status = 'arrived_pickup' and p_to = 'picked_up')
       or (d.status = 'picked_up' and p_to = 'arrived_dropoff')) then
    raise exception 'invalid_transition: % -> %', d.status, p_to;
  end if;
  update public.deliveries set status = p_to, picked_up_at = case when p_to = 'picked_up' then now() else picked_up_at end
  where id = p_delivery;
  perform public.log_delivery_event(p_delivery, p_to::text, 'courier');
  if p_to = 'picked_up' then perform public.log_delivery_event(p_delivery, 'to_dropoff', 'courier'); end if;
  return p_to;
end $$;

-- Lançamentos financeiros ao concluir (idempotente)
create or replace function public.settle_delivery(p_delivery uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d record; v_hours int := public.setting_int('settlement_hours', 24);
begin
  select * into d from public.deliveries where id = p_delivery;
  insert into public.financial_transactions(courier_id, delivery_id, kind, amount_cents, bucket, available_at, idempotency_key, description)
  values (d.courier_id, d.id, 'courier_earning', d.courier_payout_cents, 'pending', now() + make_interval(hours => v_hours),
          'earning:' || d.id, 'Entrega ' || d.code)
  on conflict (idempotency_key) do nothing;
  if found then
    update public.wallets set pending_cents = pending_cents + d.courier_payout_cents, updated_at = now() where courier_id = d.courier_id;
  end if;
  insert into public.platform_commissions(delivery_id, amount_cents, pricing_snapshot)
  values (d.id, d.platform_fee_cents, d.pricing_snapshot) on conflict (delivery_id) do nothing;
  insert into public.financial_transactions(delivery_id, kind, amount_cents, idempotency_key, description)
  values (d.id, 'platform_commission', d.platform_fee_cents, 'commission:' || d.id, 'Comissão entrega ' || d.code)
  on conflict (idempotency_key) do nothing;
end $$;
revoke all on function public.settle_delivery from public, anon, authenticated;

create or replace function public.finalize_delivery(p_delivery uuid, p_kind public.proof_method, p_path text) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.delivery_proofs(delivery_id, kind, storage_path, created_by) values (p_delivery, p_kind, p_path, auth.uid());
  update public.deliveries set status = 'delivered', delivered_at = now() where id = p_delivery;
  perform public.log_delivery_event(p_delivery, 'delivered', 'courier', null, jsonb_build_object('proof', p_kind));
  perform public.settle_delivery(p_delivery);
end $$;
revoke all on function public.finalize_delivery from public, anon, authenticated;

-- Código de 4 dígitos: gerado pela Edge Function (service role), guardado apenas como hash
create or replace function public.issue_delivery_code(p_delivery uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v_code text := lpad((floor(random() * 10000))::int::text, 4, '0'); v_sends int;
begin
  select sends into v_sends from public.delivery_verification_codes where delivery_id = p_delivery;
  if coalesce(v_sends, 0) >= public.setting_int('code_max_sends', 3) then raise exception 'code_send_limit'; end if;
  insert into public.delivery_verification_codes(delivery_id, code_hash, expires_at, attempts, sends, last_sent_at)
  values (p_delivery, crypt(v_code, gen_salt('bf', 8)), now() + make_interval(mins => public.setting_int('code_ttl_minutes', 30)), 0, 1, now())
  on conflict (delivery_id) do update set code_hash = excluded.code_hash, expires_at = excluded.expires_at,
    attempts = 0, sends = public.delivery_verification_codes.sends + 1, last_sent_at = now(), verified_at = null;
  return v_code;
end $$;
revoke all on function public.issue_delivery_code from public, anon, authenticated;

create or replace function public.confirm_delivery_with_code(p_delivery uuid, p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid := public.require_role('courier'); d record; c record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status <> 'arrived_dropoff' then raise exception 'invalid_status'; end if;
  select * into c from public.delivery_verification_codes where delivery_id = p_delivery for update;
  if not found then raise exception 'code_not_sent'; end if;
  if c.expires_at < now() then raise exception 'code_expired'; end if;
  if c.attempts >= public.setting_int('code_max_attempts', 5) then raise exception 'code_attempts_exceeded'; end if;
  if p_code !~ '^\d{4}$' or crypt(p_code, c.code_hash) <> c.code_hash then
    update public.delivery_verification_codes set attempts = attempts + 1 where delivery_id = p_delivery;
    return false;
  end if;
  update public.delivery_verification_codes set verified_at = now() where delivery_id = p_delivery;
  perform public.finalize_delivery(p_delivery, 'code', null);
  return true;
end $$;

create or replace function public.confirm_delivery_with_photo(p_delivery uuid, p_path text) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status <> 'arrived_dropoff' then raise exception 'invalid_status'; end if;
  if d.proof_method <> 'photo' then raise exception 'proof_method_mismatch'; end if;
  if p_path is null or p_path not like p_delivery::text || '/%' then raise exception 'invalid_proof_path'; end if;
  if not exists (select 1 from storage.objects where bucket_id = 'delivery-proofs' and name = p_path) then
    raise exception 'proof_not_uploaded';
  end if;
  perform public.finalize_delivery(p_delivery, 'photo', p_path);
end $$;

-- ---------------------------------------------------------------------
-- Cancelamentos e imprevistos
-- ---------------------------------------------------------------------
create or replace function public.request_refund_if_paid(p_delivery uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare p record; v_id uuid;
begin
  select * into p from public.payments where delivery_id = p_delivery and status = 'confirmed' for update;
  if not found then
    update public.payments set status = 'cancelled' where delivery_id = p_delivery and status = 'pending';
    return null;
  end if;
  update public.payments set status = 'refund_requested' where id = p.id;
  insert into public.refunds(payment_id, delivery_id, merchant_id, amount_cents, reason, idempotency_key)
  values (p.id, p_delivery, p.merchant_id, p.amount_cents, p_reason, 'refund:' || p.id)
  on conflict (idempotency_key) do nothing returning id into v_id;
  return v_id;
end $$;
revoke all on function public.request_refund_if_paid from public, anon, authenticated;

-- Lojista cancela (antes da coleta). Após coletado, use o fluxo de devolução.
create or replace function public.merchant_cancel_delivery(p_delivery uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('merchant'); d record; v_refund uuid;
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
  v_refund := public.request_refund_if_paid(p_delivery, 'Cancelado pelo lojista: ' || p_reason);
  return jsonb_build_object('refund_id', v_refund);
end $$;

create or replace function public.merchant_retry_search(p_delivery uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('merchant'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and merchant_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status <> 'no_courier' then raise exception 'invalid_status'; end if;
  -- mesma cobrança: o pagamento já confirmado continua valendo
  perform public.start_search(p_delivery, 'search_retry');
end $$;

-- Motoboy desiste ANTES da coleta → nova busca automática, sem nova cobrança
create or replace function public.courier_release_delivery(p_delivery uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status not in ('courier_assigned', 'arrived_pickup') then raise exception 'cannot_release_after_pickup'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  perform public.log_delivery_event(p_delivery, 'courier_released', 'courier', p_reason);
  perform public.start_search(p_delivery, 'search_restarted');
end $$;

-- Ocorrências durante a entrega
create or replace function public.courier_report_incident(p_delivery uuid, p_type text, p_notes text default null) returns public.delivery_status
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('courier'); d record; v_label text;
begin
  if p_type not in ('recipient_absent', 'wrong_address', 'vehicle_problem', 'location_failure', 'other') then raise exception 'invalid_incident'; end if;
  select * into d from public.deliveries where id = p_delivery and courier_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  v_label := case p_type when 'recipient_absent' then 'Destinatário ausente' when 'wrong_address' then 'Endereço incorreto'
    when 'vehicle_problem' then 'Problema com o veículo' when 'location_failure' then 'Falha de localização' else 'Ocorrência' end
    || coalesce(': ' || nullif(trim(p_notes), ''), '');
  perform public.log_delivery_event(p_delivery, 'incident', 'courier', v_label, jsonb_build_object('type', p_type));

  if p_type = 'vehicle_problem' and d.status in ('courier_assigned', 'arrived_pickup') then
    perform public.log_delivery_event(p_delivery, 'courier_released', 'courier', v_label);
    perform public.start_search(p_delivery, 'search_restarted');
    return 'searching';
  end if;
  if p_type in ('recipient_absent', 'wrong_address') and d.status in ('picked_up', 'arrived_dropoff') then
    update public.deliveries set status = 'returning' where id = p_delivery;
    perform public.log_delivery_event(p_delivery, 'returning', 'courier', v_label);
    return 'returning';
  end if;
  return d.status;
end $$;

-- Lojista confirma que recebeu o pedido de volta → encerra e remunera o percurso do motoboy
create or replace function public.merchant_confirm_return(p_delivery uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := public.require_role('merchant'); d record;
begin
  select * into d from public.deliveries where id = p_delivery and merchant_id = v_uid for update;
  if not found then raise exception 'delivery_not_found'; end if;
  if d.status <> 'returning' then raise exception 'invalid_status'; end if;
  update public.deliveries set status = 'returned', delivered_at = now() where id = p_delivery;
  perform public.log_delivery_event(p_delivery, 'returned', 'merchant');
  perform public.settle_delivery(p_delivery);
end $$;

-- ---------------------------------------------------------------------
-- Pagamentos (chamado SOMENTE pelo webhook autenticado, service role)
-- ---------------------------------------------------------------------
create or replace function public.apply_payment_event(p_provider_payment_id text, p_status public.payment_status, p_receipt_url text default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p record; d record;
begin
  select * into p from public.payments where provider_payment_id = p_provider_payment_id for update;
  if not found then return jsonb_build_object('ignored', 'unknown_payment'); end if;
  select * into d from public.deliveries where id = p.delivery_id for update;

  if p_status = 'confirmed' then
    if p.status in ('confirmed', 'refund_requested', 'refunded') then return jsonb_build_object('duplicate', true); end if;
    update public.payments set status = 'confirmed', confirmed_at = now(), receipt_url = coalesce(p_receipt_url, receipt_url) where id = p.id;
    insert into public.financial_transactions(merchant_id, delivery_id, payment_id, kind, amount_cents, idempotency_key, description)
    values (p.merchant_id, p.delivery_id, p.id, 'merchant_charge', p.amount_cents, 'charge:' || p.id, 'Pagamento entrega ' || d.code)
    on conflict (idempotency_key) do nothing;
    if d.status in ('awaiting_payment', 'payment_failed') then
      perform public.start_search(d.id, 'payment_confirmed');
    elsif d.status = 'cancelled' then
      -- pago depois de cancelado: estorna
      perform public.request_refund_if_paid(d.id, 'Pagamento recebido após cancelamento');
    end if;
  elsif p_status = 'failed' then
    if p.status <> 'pending' then return jsonb_build_object('ignored', 'not_pending'); end if;
    update public.payments set status = 'failed', failure_reason = p_reason where id = p.id;
    if d.status = 'awaiting_payment' then
      update public.deliveries set status = 'payment_failed' where id = d.id;
      perform public.log_delivery_event(d.id, 'payment_failed', 'system', p_reason);
    end if;
  elsif p_status = 'refunded' then
    update public.payments set status = 'refunded' where id = p.id;
    update public.refunds set status = 'done' where payment_id = p.id and status <> 'done';
    insert into public.financial_transactions(merchant_id, delivery_id, payment_id, kind, amount_cents, idempotency_key, description)
    values (p.merchant_id, p.delivery_id, p.id, 'refund', p.amount_cents, 'refund_done:' || p.id, 'Estorno entrega ' || d.code)
    on conflict (idempotency_key) do nothing;
  end if;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.apply_payment_event from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Liquidação: ganho pendente → disponível
-- ---------------------------------------------------------------------
create or replace function public.release_matured_earnings() returns int
language plpgsql security definer set search_path = public as $$
declare t record; v_n int := 0;
begin
  for t in select * from public.financial_transactions
           where kind = 'courier_earning' and released_at is null and available_at <= now()
           for update skip locked loop
    insert into public.financial_transactions(courier_id, delivery_id, kind, amount_cents, bucket, idempotency_key, description)
    values (t.courier_id, t.delivery_id, 'earning_release', t.amount_cents, 'available', 'release:' || t.id, 'Saldo liberado')
    on conflict (idempotency_key) do nothing;
    if found then
      update public.wallets set pending_cents = pending_cents - t.amount_cents, available_cents = available_cents + t.amount_cents, updated_at = now()
      where courier_id = t.courier_id;
      update public.financial_transactions set released_at = now() where id = t.id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;
revoke all on function public.release_matured_earnings from public, anon, authenticated;

-- Reserva o saldo para repasse semanal (chamado pela Edge Function weekly-payouts)
create or replace function public.reserve_payout(p_courier uuid, p_period_start date, p_period_end date) returns uuid
language plpgsql security definer set search_path = public as $$
declare w record; c record; v_id uuid;
begin
  select * into w from public.wallets where courier_id = p_courier for update;
  select * into c from public.couriers where id = p_courier;
  if w.available_cents <= 0 or c.pix_key is null then return null; end if;
  insert into public.payouts(courier_id, period_start, period_end, amount_cents, status, pix_key_snapshot, idempotency_key)
  values (p_courier, p_period_start, p_period_end, w.available_cents, 'processing', c.pix_key_type || ':' || c.pix_key,
          'payout:' || p_courier || ':' || p_period_start)
  on conflict (courier_id, period_start) do nothing returning id into v_id;
  if v_id is null then return null; end if;
  update public.wallets set available_cents = 0, updated_at = now() where courier_id = p_courier;
  insert into public.financial_transactions(courier_id, payout_id, kind, amount_cents, bucket, idempotency_key, description)
  values (p_courier, v_id, 'payout', w.available_cents, 'available', 'payout_tx:' || v_id, 'Repasse semanal via Pix');
  return v_id;
end $$;
revoke all on function public.reserve_payout from public, anon, authenticated;

create or replace function public.fail_payout(p_payout uuid, p_error text) returns void
language plpgsql security definer set search_path = public as $$
declare p record;
begin
  select * into p from public.payouts where id = p_payout for update;
  if p.status in ('failed', 'done') then return; end if;
  update public.payouts set status = 'failed', error = p_error where id = p_payout;
  update public.wallets set available_cents = available_cents + p.amount_cents, updated_at = now() where courier_id = p.courier_id;
  insert into public.financial_transactions(courier_id, payout_id, kind, amount_cents, bucket, idempotency_key, description)
  values (p.courier_id, p.id, 'payout_reversal', p.amount_cents, 'available', 'payout_rev:' || p.id, 'Repasse não concluído — saldo devolvido');
end $$;
revoke all on function public.fail_payout from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Leituras seguras para as telas
-- ---------------------------------------------------------------------
create or replace function public.delivery_courier_info(p_delivery uuid)
returns table (courier_id uuid, full_name text, phone text, avatar_path text, vehicle text, plate text, color text,
  lat double precision, lng double precision, location_at timestamptz)
language plpgsql stable security definer set search_path = public, extensions as $$
declare d record;
begin
  select * into d from public.deliveries where id = p_delivery and merchant_id = auth.uid();
  if not found or d.courier_id is null then return; end if;
  return query
    select p.id, p.full_name,
      case when public.is_active_status(d.status) then p.phone else null end,
      p.avatar_path, v.brand || ' ' || v.model, v.plate, v.color,
      case when public.is_active_status(d.status) then st_y(l.location::geometry) end,
      case when public.is_active_status(d.status) then st_x(l.location::geometry) end,
      case when public.is_active_status(d.status) then l.recorded_at end
    from public.profiles p
    left join public.courier_vehicles v on v.courier_id = p.id
    left join public.courier_locations l on l.courier_id = p.id
    where p.id = d.courier_id;
end $$;

create or replace function public.delivery_points(p_delivery uuid)
returns table (pickup_lat double precision, pickup_lng double precision, dropoff_lat double precision, dropoff_lng double precision)
language sql stable security definer set search_path = public, extensions as $$
  select st_y(pickup_location::geometry), st_x(pickup_location::geometry), st_y(dropoff_location::geometry), st_x(dropoff_location::geometry)
  from public.deliveries where id = p_delivery and (merchant_id = auth.uid() or courier_id = auth.uid());
$$;

create or replace function public.merchant_default_address()
returns table (id uuid, label text, cep text, street text, number text, district text, city text, state text, complement text, reference text, lat double precision, lng double precision)
language sql stable security definer set search_path = public, extensions as $$
  select a.id, a.label, a.cep, a.street, a.number, a.district, a.city, a.state, a.complement, a.reference,
    st_y(a.location::geometry), st_x(a.location::geometry)
  from public.merchant_addresses a where a.merchant_id = auth.uid() and a.is_default;
$$;

create or replace function public.merchant_save_default_address(p_cep text, p_street text, p_number text, p_district text, p_city text, p_state text,
  p_complement text, p_reference text, p_lat double precision, p_lng double precision) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare v_uid uuid := public.require_role('merchant'); v_id uuid;
begin
  if p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'invalid_coordinates'; end if;
  update public.merchant_addresses set is_default = false where merchant_id = v_uid and is_default;
  insert into public.merchant_addresses(merchant_id, cep, street, number, district, city, state, complement, reference, location, is_default)
  values (v_uid, regexp_replace(p_cep, '\D', '', 'g'), p_street, p_number, p_district, p_city, upper(p_state), nullif(p_complement, ''), nullif(p_reference, ''),
          st_setsrid(st_makepoint(p_lng, p_lat), 4326)::geography, true)
  returning id into v_id;
  update public.merchants set onboarding_completed = true where id = v_uid;
  return v_id;
end $$;

create or replace function public.mark_notifications_read(p_ids uuid[] default null) returns void
language sql security definer set search_path = public as $$
  update public.notifications set read_at = now()
  where user_id = auth.uid() and read_at is null and (p_ids is null or id = any(p_ids));
$$;

-- Estatísticas do motoboy no dia (fuso de Cuiabá por padrão; ajustável)
create or replace function public.courier_today_stats(p_tz text default 'America/Cuiaba')
returns table (earnings_cents bigint, deliveries int, online_seconds int, distance_m double precision)
language sql stable security definer set search_path = public as $$
  with day as (select (date_trunc('day', now() at time zone p_tz)) at time zone p_tz as start)
  select
    coalesce((select sum(amount_cents) from public.financial_transactions t, day where t.courier_id = auth.uid() and t.kind = 'courier_earning' and t.created_at >= day.start), 0)::bigint,
    (select count(*) from public.deliveries x, day where x.courier_id = auth.uid() and x.status in ('delivered', 'returned') and x.delivered_at >= day.start)::int,
    coalesce((select sum(extract(epoch from coalesce(s.ended_at, now()) - greatest(s.started_at, day.start))) from public.courier_sessions s, day
              where s.courier_id = auth.uid() and coalesce(s.ended_at, now()) > day.start), 0)::int,
    coalesce((select sum(s.distance_m) from public.courier_sessions s, day where s.courier_id = auth.uid() and s.started_at >= day.start), 0);
$$;

-- Rate limit genérico para Edge Functions (janela de 1 minuto)
create or replace function public.hit_rate_limit(p_key text, p_max int) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_hits int; v_window timestamptz := date_trunc('minute', now());
begin
  insert into public.rate_limits(key, window_start, hits) values (p_key, v_window, 1)
  on conflict (key, window_start) do update set hits = public.rate_limits.hits + 1 returning hits into v_hits;
  delete from public.rate_limits where window_start < now() - interval '10 minutes';
  return v_hits <= p_max;
end $$;
revoke all on function public.hit_rate_limit from public, anon, authenticated;
