-- =====================================================================
-- GO Delivery — Painel administrativo (superadmin + equipe com permissões),
-- bloqueio de contas, promoções (cupons) e banners.
-- Sem RLS: a API exige papel 'admin' e cada função confere a permissão com
-- require_admin(); o usuário da requisição vem de auth_uid() (SET LOCAL).
-- O superadmin é criado pela rota POST /admin/setup, validando SUPERADMIN_EMAIL
-- e SUPERADMIN_SETUP_CODE (variáveis do servidor) — nenhum e-mail no código.
-- =====================================================================
set search_path = public;

-- ---------------------------------------------------------------------
-- Equipe e permissões
-- ---------------------------------------------------------------------
create or replace function public.admin_permission_list() returns text[]
language sql immutable as $$
  select array['dashboard','couriers','merchants','deliveries','finance','pricing','promotions','banners','broadcast','settings','audit','team'];
$$;

create table public.admin_members (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  is_superadmin boolean not null default false,
  permissions text[] not null default '{}',
  active boolean not null default true,
  invited_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (permissions <@ public.admin_permission_list())
);
create trigger admin_members_touch before update on public.admin_members for each row execute function public.touch_updated_at();

-- Convite por link: a API gera um token aleatório e guarda só o hash SHA-256.
create table public.admin_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  full_name text not null,
  is_superadmin boolean not null default false,
  permissions text[] not null default '{}',
  invited_by uuid references public.profiles(id),
  token_hash text unique,
  expires_at timestamptz,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  check (permissions <@ public.admin_permission_list())
);
create unique index admin_invites_email_pending on public.admin_invites (lower(email)) where accepted_at is null;

alter table public.profiles add column blocked_at timestamptz, add column blocked_reason text;

-- Banners ganham um bucket público de imagens
alter table public.files drop constraint if exists files_bucket_check;
alter table public.files add constraint files_bucket_check
  check (bucket in ('avatars', 'merchant-logos', 'courier-documents', 'delivery-proofs', 'banners'));

create or replace function public.has_admin_perm(p_perm text) returns boolean
language sql stable set search_path = public as $$
  select exists (
    select 1 from public.admin_members a join public.profiles p on p.id = a.user_id
    where a.user_id = public.auth_uid() and a.active and p.blocked_at is null and p.deleted_at is null
      and (a.is_superadmin or p_perm = any(a.permissions)));
$$;

create or replace function public.is_superadmin() returns boolean
language sql stable set search_path = public as $$
  select exists (select 1 from public.admin_members a join public.profiles p on p.id = a.user_id
                 where a.user_id = public.auth_uid() and a.active and a.is_superadmin and p.blocked_at is null);
$$;

create or replace function public.require_admin(p_perm text) returns uuid
language plpgsql stable set search_path = public as $$
begin
  if public.auth_uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.has_admin_perm(p_perm) then raise exception 'forbidden_permission: %', p_perm using errcode = '42501'; end if;
  return public.auth_uid();
end $$;

-- Conta bloqueada não opera (vale para todas as funções de lojista/motoboy)
create or replace function public.require_role(p_role public.user_role) returns uuid
language plpgsql stable set search_path = public as $$
declare v_uid uuid := public.auth_uid(); v_blocked timestamptz;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select blocked_at into v_blocked from public.profiles where id = v_uid and role = p_role and deleted_at is null;
  if not found then raise exception 'forbidden_role' using errcode = '42501'; end if;
  if v_blocked is not null then raise exception 'account_blocked' using errcode = '42501'; end if;
  return v_uid;
end $$;

-- Cria perfil + membro da equipe (chamado pela API na mesma transação que cria users)
create or replace function public.provision_admin(p_user_id uuid, p_full_name text, p_superadmin boolean, p_permissions text[], p_invited_by uuid default null)
returns void language plpgsql set search_path = public as $$
declare v_email text;
begin
  select email into v_email from public.users where id = p_user_id;
  if v_email is null then raise exception 'user_not_found'; end if;
  if not (p_permissions <@ public.admin_permission_list()) then raise exception 'invalid_permissions'; end if;
  insert into public.profiles(id, role, full_name, email) values (p_user_id, 'admin', trim(p_full_name), v_email);
  insert into public.admin_members(user_id, is_superadmin, permissions, invited_by)
  values (p_user_id, p_superadmin, case when p_superadmin then public.admin_permission_list() else p_permissions end, p_invited_by);
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (p_user_id, case when p_superadmin and p_invited_by is null then 'admin.bootstrap_superadmin' else 'admin.joined' end,
          'admin_members', p_user_id::text, jsonb_build_object('superadmin', p_superadmin));
end $$;

create or replace function public.superadmin_exists() returns boolean
language sql stable set search_path = public as $$
  select exists (select 1 from public.admin_members a join public.profiles p on p.id = a.user_id
                 where a.is_superadmin and a.active and p.deleted_at is null);
$$;

create or replace function public.my_admin()
returns table (is_superadmin boolean, permissions text[], active boolean)
language sql stable set search_path = public as $$
  select is_superadmin, case when is_superadmin then public.admin_permission_list() else permissions end, active
  from public.admin_members where user_id = public.auth_uid();
$$;

-- ---------------------------------------------------------------------
-- Promoções (cupons de desconto no frete para lojistas)
-- Regra: o desconto sai da comissão da plataforma; o motoboy SEMPRE recebe o valor cheio.
-- ---------------------------------------------------------------------
create table public.promotions (
  id uuid primary key default gen_random_uuid(),
  code text not null check (code ~ '^[A-Z0-9_-]{3,30}$'),
  title text not null,
  description text,
  discount_type text not null check (discount_type in ('percent', 'fixed')),
  discount_value int not null check (discount_value > 0), -- percent: basis points (1000 = 10%) · fixed: centavos
  max_discount_cents int check (max_discount_cents > 0),
  min_total_cents int not null default 0 check (min_total_cents >= 0),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  max_uses int check (max_uses > 0),
  max_uses_per_merchant int check (max_uses_per_merchant > 0),
  first_delivery_only boolean not null default false,
  active boolean not null default true,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (discount_type <> 'percent' or discount_value <= 10000),
  check (ends_at is null or ends_at > starts_at)
);
create unique index promotions_code_uniq on public.promotions (code);
create trigger promotions_touch before update on public.promotions for each row execute function public.touch_updated_at();

alter table public.delivery_quotes
  add column promotion_id uuid references public.promotions(id),
  add column discount_cents bigint not null default 0 check (discount_cents >= 0),
  add column original_total_cents bigint;
alter table public.deliveries
  add column promotion_id uuid references public.promotions(id),
  add column discount_cents bigint not null default 0 check (discount_cents >= 0);
create index deliveries_promotion_idx on public.deliveries (promotion_id) where promotion_id is not null;

create or replace function public.promotion_uses(p_promo uuid, p_merchant uuid default null) returns int
language sql stable set search_path = public as $$
  select count(*)::int from public.deliveries
  where promotion_id = p_promo and status not in ('cancelled', 'payment_failed')
    and (p_merchant is null or merchant_id = p_merchant);
$$;

create or replace function public.check_promotion(p_promo public.promotions, p_merchant uuid, p_total bigint) returns void
language plpgsql stable set search_path = public as $$
begin
  if not p_promo.active or p_promo.starts_at > now() or (p_promo.ends_at is not null and p_promo.ends_at <= now()) then
    raise exception 'promotion_inactive';
  end if;
  if p_total < p_promo.min_total_cents then raise exception 'promotion_min_total'; end if;
  if p_promo.max_uses is not null and public.promotion_uses(p_promo.id) >= p_promo.max_uses then raise exception 'promotion_exhausted'; end if;
  if p_promo.max_uses_per_merchant is not null and public.promotion_uses(p_promo.id, p_merchant) >= p_promo.max_uses_per_merchant then
    raise exception 'promotion_already_used';
  end if;
  if p_promo.first_delivery_only and exists (select 1 from public.deliveries where merchant_id = p_merchant and status in ('delivered', 'returned')) then
    raise exception 'promotion_first_delivery_only';
  end if;
end $$;

-- Aplica cupom a uma cotação do próprio lojista (chamado por POST /deliveries/quote)
create or replace function public.quote_apply_promotion(p_quote uuid, p_code text) returns jsonb
language plpgsql set search_path = public as $$
declare q record; pr public.promotions; v_disc bigint;
begin
  select * into q from public.delivery_quotes where id = p_quote for update;
  if not found then raise exception 'quote_not_found'; end if;
  if q.promotion_id is not null then raise exception 'promotion_already_applied'; end if;
  select * into pr from public.promotions where code = upper(trim(p_code));
  if not found then raise exception 'promotion_not_found'; end if;
  perform public.check_promotion(pr, q.merchant_id, q.total_cents);
  v_disc := case pr.discount_type when 'percent' then (q.total_cents * pr.discount_value) / 10000 else pr.discount_value end;
  if pr.max_discount_cents is not null then v_disc := least(v_disc, pr.max_discount_cents); end if;
  v_disc := least(v_disc, q.platform_fee_cents); -- nunca reduz o ganho do motoboy
  if v_disc <= 0 then raise exception 'promotion_not_applicable'; end if;
  update public.delivery_quotes set original_total_cents = total_cents, total_cents = total_cents - v_disc,
    platform_fee_cents = platform_fee_cents - v_disc, discount_cents = v_disc, promotion_id = pr.id
  where id = p_quote;
  return jsonb_build_object('promotion_id', pr.id, 'title', pr.title, 'discount_cents', v_disc, 'total_cents', q.total_cents - v_disc);
end $$;

-- Revalida quando a entrega é criada (evita estourar o limite com pedidos simultâneos)
create or replace function public.guard_delivery_promotion() returns trigger
language plpgsql set search_path = public as $$
declare pr public.promotions;
begin
  if new.promotion_id is null then return new; end if;
  select * into pr from public.promotions where id = new.promotion_id for update;
  perform public.check_promotion(pr, new.merchant_id, new.price_total_cents + new.discount_cents);
  return new;
end $$;
create trigger deliveries_promotion_guard before insert on public.deliveries
  for each row execute function public.guard_delivery_promotion();

-- ---------------------------------------------------------------------
-- Banners
-- ---------------------------------------------------------------------
create table public.banners (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  subtitle text,
  image_path text,
  cta_label text,
  link_url text check (link_url is null or link_url ~ '^(https://|/)'),
  audience text not null check (audience in ('merchants', 'couriers', 'landing', 'all')),
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  sort int not null default 0,
  active boolean not null default true,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger banners_touch before update on public.banners for each row execute function public.touch_updated_at();

-- Banners visíveis para um público ('anon' = visitante da landing)
create or replace function public.visible_banners(p_viewer text) returns setof public.banners
language sql stable set search_path = public as $$
  select * from public.banners
  where active and starts_at <= now() and (ends_at is null or ends_at > now())
    and (case p_viewer when 'anon' then audience in ('landing', 'all')
                       when 'merchant' then audience in ('merchants', 'all')
                       when 'courier' then audience in ('couriers', 'all')
                       else false end)
  order by sort, created_at desc limit 8;
$$;

-- ---------------------------------------------------------------------
-- Ações administrativas (todas auditadas)
-- ---------------------------------------------------------------------
create or replace function public.admin_courier_decision(p_courier uuid, p_status public.approval_status, p_notes text default null) returns void
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_admin('couriers');
begin
  if p_status not in ('approved', 'rejected', 'in_review') then raise exception 'invalid_status'; end if;
  if p_status = 'rejected' and coalesce(trim(p_notes), '') = '' then raise exception 'reason_required'; end if;
  if not exists (select 1 from public.couriers where id = p_courier) then raise exception 'courier_not_found'; end if;
  perform public.set_courier_approval(p_courier, p_status, p_notes, 'admin', v_uid::text);
  perform public.audit('admin.courier_decision', 'couriers', p_courier::text, jsonb_build_object('status', p_status, 'notes', p_notes));
end $$;

create or replace function public.admin_set_blocked(p_user uuid, p_blocked boolean, p_reason text default null) returns void
language plpgsql set search_path = public as $$
declare v_role public.user_role;
begin
  select role into v_role from public.profiles where id = p_user;
  if not found then raise exception 'user_not_found'; end if;
  if v_role = 'merchant' then perform public.require_admin('merchants');
  elsif v_role = 'courier' then perform public.require_admin('couriers');
  else
    if not public.is_superadmin() then raise exception 'forbidden_permission: superadmin'; end if;
    if p_user = public.auth_uid() then raise exception 'cannot_block_self'; end if;
  end if;
  if p_blocked and coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  update public.profiles set blocked_at = case when p_blocked then now() end, blocked_reason = case when p_blocked then p_reason end where id = p_user;
  if p_blocked then
    -- derruba as sessões abertas
    update public.refresh_tokens set revoked_at = now() where user_id = p_user and revoked_at is null;
    if v_role = 'courier' then
      update public.couriers set is_online = false where id = p_user;
      update public.courier_sessions set ended_at = now() where courier_id = p_user and ended_at is null;
      update public.delivery_offers set status = 'expired', responded_at = now() where courier_id = p_user and status = 'pending';
    end if;
  end if;
  if v_role = 'admin' then update public.admin_members set active = not p_blocked where user_id = p_user; end if;
  perform public.audit(case when p_blocked then 'admin.block' else 'admin.unblock' end, 'profiles', p_user::text, jsonb_build_object('reason', p_reason));
end $$;

create or replace function public.admin_cancel_delivery(p_delivery uuid, p_reason text) returns jsonb
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_admin('deliveries'); d record; v_refund uuid;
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
  v_refund := public.request_refund_if_paid(p_delivery, 'Cancelado pela equipe: ' || p_reason);
  perform public.audit('admin.cancel_delivery', 'deliveries', p_delivery::text, jsonb_build_object('reason', p_reason, 'refund_id', v_refund));
  return jsonb_build_object('refund_id', v_refund);
end $$;

create or replace function public.admin_update_pricing(p_base int, p_included_m int, p_per_km int, p_fee_bps int, p_notes text default null) returns uuid
language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.require_admin('pricing');
  update public.pricing_settings set active = false where active;
  insert into public.pricing_settings(base_fare_cents, included_distance_m, per_km_cents, platform_fee_bps, notes)
  values (p_base, p_included_m, p_per_km, p_fee_bps, p_notes) returning id into v_id;
  perform public.audit('admin.update_pricing', 'pricing_settings', v_id::text,
    jsonb_build_object('base', p_base, 'included_m', p_included_m, 'per_km', p_per_km, 'fee_bps', p_fee_bps));
  return v_id;
end $$;

create or replace function public.admin_update_setting(p_key text, p_value jsonb) returns void
language plpgsql set search_path = public as $$
declare v_old jsonb;
begin
  perform public.require_admin('settings');
  if p_key not in ('settlement_hours', 'courier_location_max_age_s', 'offer_ttl_s', 'no_courier_timeout_s', 'max_offers_per_round',
                   'code_ttl_minutes', 'code_max_attempts', 'code_max_sends') then raise exception 'invalid_setting'; end if;
  if jsonb_typeof(p_value) <> 'number' or (p_value #>> '{}')::numeric <= 0 or (p_value #>> '{}')::numeric > 100000 then
    raise exception 'invalid_value';
  end if;
  select value into v_old from public.app_settings where key = p_key;
  update public.app_settings set value = p_value, updated_at = now() where key = p_key;
  perform public.audit('admin.update_setting', 'app_settings', p_key, jsonb_build_object('old', v_old, 'new', p_value));
end $$;

create or replace function public.admin_save_promotion(p jsonb) returns uuid
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_admin('promotions'); v_id uuid := nullif(p->>'id', '')::uuid;
begin
  if v_id is null then
    insert into public.promotions(code, title, description, discount_type, discount_value, max_discount_cents, min_total_cents,
      starts_at, ends_at, max_uses, max_uses_per_merchant, first_delivery_only, active, created_by)
    values (upper(trim(p->>'code')), p->>'title', nullif(p->>'description', ''), p->>'discount_type', (p->>'discount_value')::int,
      nullif(p->>'max_discount_cents', '')::int, coalesce(nullif(p->>'min_total_cents', '')::int, 0),
      coalesce(nullif(p->>'starts_at', '')::timestamptz, now()), nullif(p->>'ends_at', '')::timestamptz,
      nullif(p->>'max_uses', '')::int, nullif(p->>'max_uses_per_merchant', '')::int,
      coalesce((p->>'first_delivery_only')::boolean, false), coalesce((p->>'active')::boolean, true), v_uid)
    returning id into v_id;
  else
    update public.promotions set code = upper(trim(p->>'code')), title = p->>'title', description = nullif(p->>'description', ''),
      discount_type = p->>'discount_type', discount_value = (p->>'discount_value')::int,
      max_discount_cents = nullif(p->>'max_discount_cents', '')::int, min_total_cents = coalesce(nullif(p->>'min_total_cents', '')::int, 0),
      starts_at = coalesce(nullif(p->>'starts_at', '')::timestamptz, starts_at), ends_at = nullif(p->>'ends_at', '')::timestamptz,
      max_uses = nullif(p->>'max_uses', '')::int, max_uses_per_merchant = nullif(p->>'max_uses_per_merchant', '')::int,
      first_delivery_only = coalesce((p->>'first_delivery_only')::boolean, false), active = coalesce((p->>'active')::boolean, true)
    where id = v_id;
    if not found then raise exception 'promotion_not_found'; end if;
  end if;
  perform public.audit('admin.save_promotion', 'promotions', v_id::text, p);
  return v_id;
exception when unique_violation then raise exception 'promotion_code_taken';
end $$;

create or replace function public.admin_save_banner(p jsonb) returns uuid
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_admin('banners'); v_id uuid := nullif(p->>'id', '')::uuid;
begin
  if nullif(p->>'image_path', '') is not null and not exists (select 1 from public.files where bucket = 'banners' and path = p->>'image_path') then
    raise exception 'file_not_found';
  end if;
  if v_id is null then
    insert into public.banners(title, subtitle, image_path, cta_label, link_url, audience, starts_at, ends_at, sort, active, created_by)
    values (p->>'title', nullif(p->>'subtitle', ''), nullif(p->>'image_path', ''), nullif(p->>'cta_label', ''), nullif(p->>'link_url', ''),
      p->>'audience', coalesce(nullif(p->>'starts_at', '')::timestamptz, now()), nullif(p->>'ends_at', '')::timestamptz,
      coalesce((p->>'sort')::int, 0), coalesce((p->>'active')::boolean, true), v_uid)
    returning id into v_id;
  else
    update public.banners set title = p->>'title', subtitle = nullif(p->>'subtitle', ''), image_path = nullif(p->>'image_path', ''),
      cta_label = nullif(p->>'cta_label', ''), link_url = nullif(p->>'link_url', ''), audience = p->>'audience',
      starts_at = coalesce(nullif(p->>'starts_at', '')::timestamptz, starts_at), ends_at = nullif(p->>'ends_at', '')::timestamptz,
      sort = coalesce((p->>'sort')::int, 0), active = coalesce((p->>'active')::boolean, true)
    where id = v_id;
    if not found then raise exception 'banner_not_found'; end if;
  end if;
  perform public.audit('admin.save_banner', 'banners', v_id::text, p);
  return v_id;
end $$;

create or replace function public.admin_delete_banner(p_id uuid) returns void
language plpgsql set search_path = public as $$
begin
  perform public.require_admin('banners');
  delete from public.banners where id = p_id;
  perform public.audit('admin.delete_banner', 'banners', p_id::text);
end $$;

-- Aviso em massa (vira notificação interna + Web Push pelo listener)
create or replace function public.admin_broadcast(p_audience text, p_title text, p_body text) returns int
language plpgsql set search_path = public as $$
declare v_n int;
begin
  perform public.require_admin('broadcast');
  if p_audience not in ('merchants', 'couriers', 'all') then raise exception 'invalid_audience'; end if;
  if char_length(coalesce(p_title, '')) < 3 or char_length(coalesce(p_body, '')) < 3 then raise exception 'message_required'; end if;
  insert into public.notifications(user_id, type, title, body, data)
  select id, 'broadcast', left(p_title, 80), left(p_body, 500), '{}'::jsonb from public.profiles
  where deleted_at is null and blocked_at is null
    and ((p_audience = 'merchants' and role = 'merchant') or (p_audience = 'couriers' and role = 'courier') or (p_audience = 'all' and role in ('merchant', 'courier')));
  get diagnostics v_n = row_count;
  perform public.audit('admin.broadcast', 'notifications', null, jsonb_build_object('audience', p_audience, 'title', p_title, 'recipients', v_n));
  return v_n;
end $$;

-- Equipe: convite (o token é gerado e entregue pela API). Só superadmin concede 'team' ou superadmin.
create or replace function public.admin_create_invite(p_email text, p_name text, p_permissions text[], p_superadmin boolean, p_token_hash text) returns uuid
language plpgsql set search_path = public as $$
declare v_uid uuid := public.require_admin('team'); v_id uuid;
begin
  if p_superadmin and not public.is_superadmin() then raise exception 'forbidden_permission: superadmin'; end if;
  if p_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'invalid_email'; end if;
  if char_length(coalesce(trim(p_name), '')) < 3 then raise exception 'name_required'; end if;
  if not (p_permissions <@ public.admin_permission_list()) then raise exception 'invalid_permissions'; end if;
  if not p_superadmin and cardinality(p_permissions) = 0 then raise exception 'invalid_permissions'; end if;
  if 'team' = any(p_permissions) and not public.is_superadmin() then raise exception 'forbidden_permission: superadmin'; end if;
  if exists (select 1 from public.users where lower(email) = lower(p_email) and deleted_at is null) then raise exception 'email_in_use'; end if;
  delete from public.admin_invites where lower(email) = lower(p_email) and accepted_at is null;
  insert into public.admin_invites(email, full_name, is_superadmin, permissions, invited_by, token_hash, expires_at)
  values (lower(trim(p_email)), trim(p_name), p_superadmin, p_permissions, v_uid, p_token_hash, now() + interval '7 days')
  returning id into v_id;
  perform public.audit('admin.invite', 'admin_invites', v_id::text, jsonb_build_object('email', p_email, 'permissions', p_permissions, 'superadmin', p_superadmin));
  return v_id;
end $$;

create or replace function public.admin_renew_invite(p_invite uuid, p_token_hash text) returns void
language plpgsql set search_path = public as $$
begin
  perform public.require_admin('team');
  update public.admin_invites set token_hash = p_token_hash, expires_at = now() + interval '7 days'
  where id = p_invite and accepted_at is null;
  if not found then raise exception 'invite_not_found'; end if;
  perform public.audit('admin.renew_invite', 'admin_invites', p_invite::text);
end $$;

create or replace function public.admin_revoke_invite(p_invite uuid) returns void
language plpgsql set search_path = public as $$
begin
  perform public.require_admin('team');
  delete from public.admin_invites where id = p_invite and accepted_at is null;
  perform public.audit('admin.revoke_invite', 'admin_invites', p_invite::text);
end $$;

create or replace function public.admin_update_member(p_user uuid, p_permissions text[], p_superadmin boolean, p_active boolean) returns void
language plpgsql set search_path = public as $$
begin
  if not public.is_superadmin() then raise exception 'forbidden_permission: superadmin'; end if;
  if p_user = public.auth_uid() and (not p_superadmin or not p_active) then raise exception 'cannot_demote_self'; end if;
  if not (p_permissions <@ public.admin_permission_list()) then raise exception 'invalid_permissions'; end if;
  update public.admin_members set permissions = case when p_superadmin then public.admin_permission_list() else p_permissions end,
    is_superadmin = p_superadmin, active = p_active where user_id = p_user;
  if not found then raise exception 'member_not_found'; end if;
  if not p_active then update public.refresh_tokens set revoked_at = now() where user_id = p_user and revoked_at is null; end if;
  perform public.audit('admin.update_member', 'admin_members', p_user::text,
    jsonb_build_object('permissions', p_permissions, 'superadmin', p_superadmin, 'active', p_active));
end $$;

-- Indicadores do painel
create or replace function public.admin_dashboard(p_tz text default 'America/Cuiaba') returns jsonb
language plpgsql stable set search_path = public as $$
declare v_day timestamptz; v_month timestamptz; v jsonb;
begin
  perform public.require_admin('dashboard');
  v_day := (date_trunc('day', now() at time zone p_tz)) at time zone p_tz;
  v_month := (date_trunc('month', now() at time zone p_tz)) at time zone p_tz;
  select jsonb_build_object(
    'deliveries_today', (select count(*) from deliveries where created_at >= v_day and status not in ('cancelled', 'payment_failed', 'awaiting_payment')),
    'active_now', (select count(*) from deliveries where status in ('searching', 'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning')),
    'searching_now', (select count(*) from deliveries where status = 'searching'),
    'gmv_today', coalesce((select sum(amount_cents) from payments where status = 'confirmed' and confirmed_at >= v_day), 0),
    'gmv_month', coalesce((select sum(amount_cents) from payments where status = 'confirmed' and confirmed_at >= v_month), 0),
    'revenue_today', coalesce((select sum(amount_cents) from platform_commissions where created_at >= v_day), 0),
    'revenue_month', coalesce((select sum(amount_cents) from platform_commissions where created_at >= v_month), 0),
    'discounts_month', coalesce((select sum(discount_cents) from deliveries where created_at >= v_month and status in ('delivered', 'returned')), 0),
    'couriers_online', (select count(*) from couriers c join profiles p on p.id = c.id where c.is_online and p.blocked_at is null),
    'couriers_pending', (select count(*) from couriers where approval_status in ('in_review', 'pending') and onboarding_completed),
    'couriers_total', (select count(*) from couriers where approval_status = 'approved'),
    'merchants_total', (select count(*) from merchants m join profiles p on p.id = m.id where p.deleted_at is null),
    'refunds_pending', (select count(*) from refunds where status in ('requested', 'processing', 'failed')),
    'series', coalesce((select jsonb_agg(jsonb_build_object('day', s.d::date, 'deliveries', s.n, 'revenue', s.r) order by s.d) from (
        select g.d,
          (select count(*) from deliveries x where x.status in ('delivered', 'returned') and x.delivered_at >= g.d at time zone p_tz and x.delivered_at < (g.d + interval '1 day') at time zone p_tz) n,
          (select coalesce(sum(pc.amount_cents), 0) from platform_commissions pc where pc.created_at >= g.d at time zone p_tz and pc.created_at < (g.d + interval '1 day') at time zone p_tz) r
        from generate_series((now() at time zone p_tz)::date - 13, (now() at time zone p_tz)::date, interval '1 day') g(d)) s), '[]'::jsonb)
  ) into v;
  return v;
end $$;
