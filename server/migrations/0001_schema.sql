-- =====================================================================
-- GO Delivery — Schema principal (backend próprio: Node + PostgreSQL puro)
-- Adaptado de supabase/migrations/20261214000001_schema.sql.
-- Diferenças: SEM PostGIS/pgcrypto (coordenadas em pares lat/lng double
-- precision; distância via haversine_m() em 0002), SEM auth.users do
-- Supabase (tabela própria public.users), SEM RLS/storage (autorização na
-- API + require_role nas funções). Perfis: lojista (merchant) e motoboy
-- (courier). Valores monetários sempre em centavos (bigint).
-- =====================================================================
set search_path = public;

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
create type public.user_role as enum ('merchant', 'courier');
create type public.approval_status as enum ('pending', 'in_review', 'approved', 'rejected');
create type public.delivery_status as enum (
  'awaiting_payment', 'payment_failed', 'searching', 'no_courier',
  'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff',
  'delivered', 'returning', 'returned', 'cancelled'
);
create type public.offer_status as enum ('pending', 'accepted', 'rejected', 'expired', 'superseded');
create type public.payment_status as enum ('pending', 'confirmed', 'failed', 'refund_requested', 'refunded', 'cancelled');
create type public.package_category as enum ('food', 'documents', 'medicine', 'small_parcel', 'other');
create type public.package_size as enum ('small', 'medium', 'large');
create type public.proof_method as enum ('code', 'photo');

-- ---------------------------------------------------------------------
-- Configurações (sem painel admin: alterar via SQL com service role)
-- ---------------------------------------------------------------------
create table public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.app_settings(key, value) values
  ('settlement_hours', '24'::jsonb),            -- prazo para ganho pendente virar disponível
  ('courier_location_max_age_s', '120'::jsonb), -- localização considerada recente
  ('offer_ttl_s', '20'::jsonb),
  ('no_courier_timeout_s', '120'::jsonb),
  ('max_offers_per_round', '8'::jsonb),
  ('code_ttl_minutes', '30'::jsonb),
  ('code_max_attempts', '5'::jsonb),
  ('code_max_sends', '3'::jsonb),
  ('terms_version', '"2026-12-14"'::jsonb);

create or replace function public.setting_int(p_key text, p_default int)
returns int language sql stable set search_path = public as $$
  select coalesce((select (value #>> '{}')::int from public.app_settings where key = p_key), p_default);
$$;

create table public.pricing_settings (
  id uuid primary key default gen_random_uuid(),
  base_fare_cents int not null check (base_fare_cents > 0),
  included_distance_m int not null check (included_distance_m >= 0),
  per_km_cents int not null check (per_km_cents >= 0),
  platform_fee_bps int not null check (platform_fee_bps between 0 and 10000),
  active boolean not null default true,
  notes text,
  created_at timestamptz not null default now()
);
create unique index pricing_settings_one_active on public.pricing_settings (active) where active;
insert into public.pricing_settings (base_fare_cents, included_distance_m, per_km_cents, platform_fee_bps, notes)
values (800, 2000, 200, 1500, 'Tarifa inicial: R$ 8,00 até 2 km, R$ 2,00/km adicional, comissão 15%');

-- ---------------------------------------------------------------------
-- Usuários
-- ---------------------------------------------------------------------
-- Conta de acesso própria (substitui auth.users do Supabase Auth).
-- E-mail único case-insensitive entre contas ativas: excluir a conta
-- (deleted_at) libera o e-mail para novo cadastro, como no soft delete original.
create table public.users (
  id uuid primary key default gen_random_uuid(),
  email text not null check (position('@' in email) > 1),
  password_hash text not null,
  email_confirmed_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index users_email_uniq on public.users (lower(email)) where deleted_at is null;

-- Refresh tokens rotativos: guarda só o hash SHA-256; cada uso revoga o
-- anterior e emite um novo (reuso de token revogado derruba todas as sessões).
create table public.refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index refresh_tokens_user_idx on public.refresh_tokens (user_id);

create table public.password_reset_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index password_reset_tokens_user_idx on public.password_reset_tokens (user_id);

-- Arquivos enviados (substitui o Storage do Supabase): bytes em disco local
-- (UPLOAD_DIR/<bucket>/<path>), metadados aqui. Buckets e limites na API.
create table public.files (
  id uuid primary key default gen_random_uuid(),
  bucket text not null check (bucket in ('avatars', 'merchant-logos', 'courier-documents', 'delivery-proofs')),
  path text not null,
  owner_id uuid not null references public.users(id) on delete cascade,
  mime text not null,
  size bigint not null check (size >= 0),
  created_at timestamptz not null default now(),
  unique (bucket, path)
);
create index files_owner_idx on public.files (owner_id);

create table public.profiles (
  id uuid primary key references public.users(id) on delete cascade,
  role public.user_role not null,
  full_name text not null check (char_length(full_name) between 3 and 120),
  cpf text check (cpf ~ '^\d{11}$'),
  phone text check (phone ~ '^\d{10,13}$'),
  email text,
  birth_date date,
  avatar_path text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index profiles_cpf_role_uniq on public.profiles (cpf, role) where cpf is not null and deleted_at is null;

create table public.merchants (
  id uuid primary key references public.profiles(id) on delete cascade,
  trade_name text not null check (char_length(trade_name) between 2 and 120),
  legal_name text,
  cnpj text check (cnpj ~ '^\d{14}$'),
  segment text,
  logo_path text,
  business_phone text check (business_phone ~ '^\d{10,13}$'),
  asaas_customer_id text,
  onboarding_completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.merchant_addresses (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id) on delete cascade,
  label text not null default 'Estabelecimento',
  cep text not null check (cep ~ '^\d{8}$'),
  street text not null,
  number text not null,
  district text not null,
  city text not null,
  state text not null check (state ~ '^[A-Z]{2}$'),
  complement text,
  reference text,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index merchant_addresses_one_default on public.merchant_addresses (merchant_id) where is_default;
create index merchant_addresses_latlng_idx on public.merchant_addresses (lat, lng);

create table public.couriers (
  id uuid primary key references public.profiles(id) on delete cascade,
  approval_status public.approval_status not null default 'pending',
  approval_notes text,
  approved_at timestamptz,
  verification_provider text,
  verification_reference text,
  is_online boolean not null default false,
  pix_key_type text check (pix_key_type in ('cpf', 'cnpj', 'email', 'phone', 'evp')),
  pix_key text,
  pix_holder_name text,
  onboarding_completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.courier_documents (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid not null references public.couriers(id) on delete cascade,
  doc_type text not null check (doc_type in ('cnh', 'vehicle_document', 'selfie')),
  storage_path text not null,
  cnh_expires_at date,
  status public.approval_status not null default 'pending',
  created_at timestamptz not null default now(),
  check (doc_type <> 'cnh' or cnh_expires_at is not null)
);
create index courier_documents_courier_idx on public.courier_documents (courier_id);

create table public.courier_vehicles (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid not null unique references public.couriers(id) on delete cascade,
  brand text not null,
  model text not null,
  year int not null check (year between 1980 and 2100),
  color text not null,
  plate text not null check (plate ~ '^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index courier_vehicles_plate_uniq on public.courier_vehicles (plate);

-- posição atual do motoboy (1 linha por motoboy)
create table public.courier_locations (
  courier_id uuid primary key references public.couriers(id) on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  accuracy_m real,
  heading real,
  speed_mps real,
  recorded_at timestamptz not null default now()
);
create index courier_locations_latlng_idx on public.courier_locations (lat, lng);
create index courier_locations_recent_idx on public.courier_locations (recorded_at);

create table public.courier_sessions (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid not null references public.couriers(id) on delete cascade,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  distance_m double precision not null default 0
);
create unique index courier_sessions_one_open on public.courier_sessions (courier_id) where ended_at is null;
create index courier_sessions_courier_idx on public.courier_sessions (courier_id, started_at desc);

-- ---------------------------------------------------------------------
-- Entregas
-- ---------------------------------------------------------------------
create table public.delivery_quotes (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id) on delete cascade,
  pickup_lat double precision not null check (pickup_lat between -90 and 90),
  pickup_lng double precision not null check (pickup_lng between -180 and 180),
  dropoff_lat double precision not null check (dropoff_lat between -90 and 90),
  dropoff_lng double precision not null check (dropoff_lng between -180 and 180),
  distance_m int not null check (distance_m >= 0),
  duration_s int not null check (duration_s >= 0),
  route_polyline text,
  pricing_settings_id uuid not null references public.pricing_settings(id),
  pricing_snapshot jsonb not null,
  total_cents bigint not null check (total_cents > 0),
  platform_fee_cents bigint not null check (platform_fee_cents >= 0),
  courier_payout_cents bigint not null check (courier_payout_cents >= 0),
  expires_at timestamptz not null default now() + interval '15 minutes',
  used_at timestamptz,
  created_at timestamptz not null default now(),
  check (platform_fee_cents + courier_payout_cents = total_cents)
);
create index delivery_quotes_merchant_idx on public.delivery_quotes (merchant_id, created_at desc);

create sequence public.delivery_code_seq start 1000;

create table public.deliveries (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default ('GO' || lpad(nextval('public.delivery_code_seq')::text, 6, '0')),
  merchant_id uuid not null references public.merchants(id),
  courier_id uuid references public.couriers(id),
  quote_id uuid not null unique references public.delivery_quotes(id),
  status public.delivery_status not null default 'awaiting_payment',
  -- coleta (snapshot)
  pickup_name text not null,
  pickup_phone text,
  pickup_address text not null,
  pickup_lat double precision not null check (pickup_lat between -90 and 90),
  pickup_lng double precision not null check (pickup_lng between -180 and 180),
  pickup_notes text,
  -- destino
  recipient_name text not null,
  recipient_phone text not null check (recipient_phone ~ '^\d{10,13}$'),
  dropoff_address text not null,
  dropoff_number text not null,
  dropoff_complement text,
  dropoff_district text not null,
  dropoff_city text,
  dropoff_state text,
  dropoff_reference text,
  dropoff_lat double precision not null check (dropoff_lat between -90 and 90),
  dropoff_lng double precision not null check (dropoff_lng between -180 and 180),
  -- encomenda
  package_category public.package_category not null,
  package_size public.package_size not null,
  package_notes text,
  merchant_order_number text,
  proof_method public.proof_method not null default 'photo',
  -- rota e preço (definidos no servidor)
  distance_m int not null,
  duration_s int not null,
  route_polyline text,
  price_total_cents bigint not null,
  platform_fee_cents bigint not null,
  courier_payout_cents bigint not null,
  pricing_snapshot jsonb not null,
  payment_method text not null check (payment_method in ('pix', 'credit_card')),
  -- busca
  search_round int not null default 0,
  search_started_at timestamptz,
  -- marcos
  assigned_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  cancelled_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (platform_fee_cents + courier_payout_cents = price_total_cents)
);
create index deliveries_merchant_idx on public.deliveries (merchant_id, created_at desc);
create index deliveries_courier_idx on public.deliveries (courier_id, created_at desc);
create index deliveries_status_idx on public.deliveries (status) where status in ('searching', 'awaiting_payment');
create index deliveries_pickup_latlng_idx on public.deliveries (pickup_lat, pickup_lng);
-- garante no banco: um motoboy só pode ter UMA entrega ativa
create unique index deliveries_one_active_per_courier on public.deliveries (courier_id)
  where status in ('courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning');

create or replace function public.is_active_status(s public.delivery_status)
returns boolean language sql immutable as $$
  select s in ('courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning');
$$;

create table public.delivery_offers (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  courier_id uuid not null references public.couriers(id) on delete cascade,
  search_round int not null,
  status public.offer_status not null default 'pending',
  radius_m int not null,
  distance_to_pickup_m int not null,
  payout_cents bigint not null,
  expires_at timestamptz not null,
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (delivery_id, courier_id, search_round)
);
create index delivery_offers_courier_pending on public.delivery_offers (courier_id) where status = 'pending';
create index delivery_offers_delivery_idx on public.delivery_offers (delivery_id);

create table public.delivery_locations (
  id bigint generated always as identity primary key,
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  courier_id uuid not null references public.couriers(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  accuracy_m real,
  heading real,
  recorded_at timestamptz not null default now()
);
create index delivery_locations_delivery_idx on public.delivery_locations (delivery_id, recorded_at desc);

create table public.delivery_status_history (
  id bigint generated always as identity primary key,
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  event text not null,
  actor_id uuid,
  actor_role text not null check (actor_role in ('merchant', 'courier', 'system')),
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);
create index delivery_status_history_delivery_idx on public.delivery_status_history (delivery_id, created_at);

create table public.delivery_proofs (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  kind public.proof_method not null,
  storage_path text,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create unique index delivery_proofs_one_per_delivery on public.delivery_proofs (delivery_id);

create table public.delivery_verification_codes (
  delivery_id uuid primary key references public.deliveries(id) on delete cascade,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  sends int not null default 0,
  sent_via text,
  last_sent_at timestamptz,
  verified_at timestamptz
);

-- ---------------------------------------------------------------------
-- Financeiro
-- ---------------------------------------------------------------------
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id),
  merchant_id uuid not null references public.merchants(id),
  provider text not null default 'asaas',
  environment text not null check (environment in ('sandbox', 'production')),
  provider_payment_id text unique,
  method text not null check (method in ('pix', 'credit_card')),
  amount_cents bigint not null check (amount_cents > 0),
  status public.payment_status not null default 'pending',
  pix_qr_code_base64 text,
  pix_copy_paste text,
  invoice_url text,
  receipt_url text,
  failure_reason text,
  idempotency_key text not null unique,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index payments_merchant_idx on public.payments (merchant_id, created_at desc);
create unique index payments_one_live_per_delivery on public.payments (delivery_id)
  where status in ('pending', 'confirmed', 'refund_requested', 'refunded');

create table public.wallets (
  courier_id uuid primary key references public.couriers(id) on delete cascade,
  available_cents bigint not null default 0 check (available_cents >= 0),
  pending_cents bigint not null default 0 check (pending_cents >= 0),
  updated_at timestamptz not null default now()
);

create table public.financial_transactions (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid references public.couriers(id),
  merchant_id uuid references public.merchants(id),
  delivery_id uuid references public.deliveries(id),
  payment_id uuid references public.payments(id),
  payout_id uuid,
  kind text not null check (kind in ('merchant_charge', 'courier_earning', 'earning_release', 'payout', 'payout_reversal', 'refund', 'platform_commission')),
  amount_cents bigint not null check (amount_cents > 0),
  bucket text check (bucket in ('pending', 'available')),
  available_at timestamptz,
  released_at timestamptz,
  idempotency_key text not null unique,
  description text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index financial_transactions_courier_idx on public.financial_transactions (courier_id, created_at desc);
create index financial_transactions_merchant_idx on public.financial_transactions (merchant_id, created_at desc);
create index financial_transactions_release_idx on public.financial_transactions (available_at)
  where kind = 'courier_earning' and released_at is null;

create table public.platform_commissions (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null unique references public.deliveries(id),
  amount_cents bigint not null check (amount_cents >= 0),
  pricing_snapshot jsonb not null,
  created_at timestamptz not null default now()
);

create table public.payouts (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid not null references public.couriers(id),
  period_start date not null,
  period_end date not null,
  amount_cents bigint not null check (amount_cents > 0),
  status text not null default 'scheduled' check (status in ('scheduled', 'processing', 'done', 'failed')),
  provider_transfer_id text unique,
  pix_key_snapshot text,
  idempotency_key text not null unique,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (courier_id, period_start)
);

create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments(id),
  delivery_id uuid not null references public.deliveries(id),
  merchant_id uuid not null references public.merchants(id),
  amount_cents bigint not null check (amount_cents > 0),
  reason text not null,
  status text not null default 'requested' check (status in ('requested', 'processing', 'done', 'failed')),
  provider_refund_id text,
  idempotency_key text not null unique,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Notificações, webhooks, auditoria, termos, rate limit
-- ---------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null,
  data jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  pushed_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);

create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  event_type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text,
  unique (provider, event_id)
);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid,
  action text not null,
  entity text not null,
  entity_id text,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_entity_idx on public.audit_logs (entity, entity_id);

create table public.terms_acceptances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  document text not null check (document in ('terms', 'privacy')),
  version text not null,
  user_agent text,
  accepted_at timestamptz not null default now(),
  unique (user_id, document, version)
);

create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits int not null default 0,
  primary key (key, window_start)
);

-- updated_at automático
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
do $$
declare t text;
begin
  foreach t in array array['profiles','merchants','couriers','courier_vehicles','deliveries','payments','payouts','refunds'] loop
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.touch_updated_at()', t, t);
  end loop;
end $$;
