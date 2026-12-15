-- =====================================================================
-- Monetização GO Delivery — etapa 2: pacotes/recarga do lojista,
-- reserva de créditos por entrega e processamento de pagamentos.
--
-- Lojista: créditos pré-pagos sem vencimento, sem mensalidade. Recarga
-- paga créditos + taxa de serviço (menor nas recargas maiores); o valor
-- é calculado e validado no backend, em centavos. Crédito só entra após
-- confirmação do gateway (webhook autenticado e idempotente).
-- Entrega com créditos: verifica saldo disponível, RESERVA o valor,
-- conclui = débito definitivo; cancelamento sem cobrança libera a
-- reserva. Sem saldo negativo de uso nem uso simultâneo (lock na carteira).
-- =====================================================================
set search_path = public;

-- ---------------------------------------------------------------------
-- Pacotes dinâmicos (CRUD/arquivar/destaque/ordem no Super Admin)
-- ---------------------------------------------------------------------
create table if not exists public.recharge_packages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  credits_cents bigint not null check (credits_cents > 0),
  fee_bps int not null check (fee_bps between 0 and 10000),
  badge text check (badge is null or char_length(badge) <= 60),
  sort int not null default 0,
  active boolean not null default true,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.recharge_packages(name, credits_cents, fee_bps, badge, sort)
select * from (values
  ('GO START',      5000,  1000, null::text,        1),
  ('GO BASIC',     10000,   900, null::text,        2),
  ('GO PLUS',      25000,   800, null::text,        3),
  ('GO PRO',       50000,   700, 'Mais recomendado', 4),
  ('GO BUSINESS', 100000,   600, null::text,        5),
  ('GO ENTERPRISE', 200000, 500, 'Menor taxa',      6)
) as seed(name, credits_cents, fee_bps, badge, sort)
where not exists (select 1 from public.recharge_packages);

-- Faixas da recarga personalizada (mínimo configurável na config).
create table if not exists public.recharge_tiers (
  id uuid primary key default gen_random_uuid(),
  min_cents bigint not null check (min_cents >= 0),
  max_cents bigint check (max_cents is null or max_cents >= min_cents),
  fee_bps int not null check (fee_bps between 0 and 10000),
  sort int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.recharge_tiers(min_cents, max_cents, fee_bps, sort)
select * from (values
  (  2000,   9999, 1000, 1),
  ( 10000,  24999,  900, 2),
  ( 25000,  49999,  800, 3),
  ( 50000,  99999,  700, 4),
  (100000, 199999,  600, 5),
  (200000, null::bigint, 500, 6)
) as seed(min_cents, max_cents, fee_bps, sort)
where not exists (select 1 from public.recharge_tiers);

-- Taxa especial por lojista (vence pacote/faixa quando definida).
create table if not exists public.merchant_fee_overrides (
  merchant_id uuid primary key references public.merchants(id) on delete cascade,
  fee_bps int not null check (fee_bps between 0 and 10000),
  reason text,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Cupons simples: desconto sobre a taxa de serviço da recarga.
create table if not exists public.monetization_coupons (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (char_length(code) between 3 and 40),
  discount_bps int not null check (discount_bps between 1 and 10000),
  max_uses int check (max_uses is null or max_uses > 0),
  used_count int not null default 0 check (used_count >= 0),
  active boolean not null default true,
  expires_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Recargas: total recebido, créditos, taxa, %, tarifa do gateway,
-- receita líquida, txid, método e status — tudo separado.
-- ---------------------------------------------------------------------
create table if not exists public.merchant_recharges (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id) on delete cascade,
  package_id uuid references public.recharge_packages(id) on delete set null,
  package_name text,
  credits_cents bigint not null check (credits_cents > 0),
  fee_bps int not null check (fee_bps between 0 and 10000),
  fee_cents bigint not null check (fee_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  coupon_code text,
  total_cents bigint not null check (total_cents > 0),
  gateway_fee_cents bigint not null default 0 check (gateway_fee_cents >= 0),
  net_revenue_cents bigint not null default 0,
  method text not null check (method in ('pix', 'credit_card')),
  status text not null default 'pending'
    check (status in ('pending', 'confirmed', 'failed', 'expired', 'refunded', 'chargeback', 'cancelled')),
  provider text not null default 'asaas',
  environment text not null default 'sandbox'
    check (environment in ('sandbox', 'production', 'test')),
  provider_payment_id text unique,
  txid text,
  pix_qr_code text,
  pix_copy_paste text,
  invoice_url text,
  receipt_url text,
  failure_reason text,
  idempotency_key text not null unique,
  credited_at timestamptz,
  refunded_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (total_cents = credits_cents + fee_cents)
);
create index if not exists merchant_recharges_merchant_idx
  on public.merchant_recharges(merchant_id, created_at desc);
create index if not exists merchant_recharges_status_idx
  on public.merchant_recharges(status, created_at desc);

-- ---------------------------------------------------------------------
-- Carteira do lojista: saldo total + reservado (disponível = total −
-- reservado). Saldo pode ficar negativo só por estorno/chargeback de
-- recarga já consumida (dívida visível; novas chamadas são barradas).
-- ---------------------------------------------------------------------
alter table public.merchant_credit_wallets
  add column if not exists reserved_cents bigint not null default 0;
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.merchant_credit_wallets'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%balance_cents >= 0%'
  loop
    execute format('alter table public.merchant_credit_wallets drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conname = 'merchant_credit_wallets_reserved_check') then
    alter table public.merchant_credit_wallets add constraint merchant_credit_wallets_reserved_check
      check (reserved_cents >= 0);
  end if;
end $$;

-- Reserva por entrega (uma por entrega; idempotente por status).
create table if not exists public.delivery_credit_reservations (
  delivery_id uuid primary key references public.deliveries(id) on delete cascade,
  merchant_id uuid not null references public.merchants(id),
  amount_cents bigint not null check (amount_cents > 0),
  status text not null default 'reserved'
    check (status in ('reserved', 'settled', 'released')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  released_at timestamptz
);
create index if not exists delivery_credit_reservations_merchant_idx
  on public.delivery_credit_reservations(merchant_id, status);

-- Extrato de créditos: recarga, reserva/liberação (valor 0, saldo igual),
-- débito definitivo na conclusão, estorno/chargeback de recarga.
alter table public.merchant_credit_transactions
  drop constraint if exists merchant_credit_transactions_kind_check;
alter table public.merchant_credit_transactions
  add constraint merchant_credit_transactions_kind_check
  check (kind in ('admin_credit', 'admin_debit', 'delivery_debit', 'delivery_refund',
                  'recharge', 'delivery_reserve', 'delivery_release',
                  'recharge_refund', 'recharge_chargeback'));
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.merchant_credit_transactions'::regclass and contype = 'c'
       and (pg_get_constraintdef(oid) like '%amount_cents <> 0%'
            or pg_get_constraintdef(oid) like '%balance_after_cents >= 0%')
  loop
    execute format('alter table public.merchant_credit_transactions drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conname = 'merchant_credit_tx_amount_check') then
    alter table public.merchant_credit_transactions add constraint merchant_credit_tx_amount_check
      check (amount_cents <> 0 or kind in ('delivery_reserve', 'delivery_release'));
  end if;
end $$;

-- Ledger financeiro: taxa de recarga (receita) e seu estorno.
alter table public.financial_transactions
  drop constraint if exists financial_transactions_kind_check;
alter table public.financial_transactions
  add constraint financial_transactions_kind_check
  check (kind in ('merchant_charge', 'courier_earning', 'earning_release', 'payout',
                  'payout_reversal', 'refund', 'platform_commission', 'challenge_bonus',
                  'subscription_charge', 'subscription_refund',
                  'recharge_fee', 'recharge_refund'));

-- ---------------------------------------------------------------------
-- Liquidação: ganho do entregador (100% no GO), comissão quando houver
-- e débito definitivo da reserva de créditos do lojista.
-- ---------------------------------------------------------------------
create or replace function public.settle_delivery(p_delivery uuid) returns void
language plpgsql set search_path = public as $$
declare d record; r record; v_balance bigint;
begin
  select * into d from public.deliveries where id = p_delivery;
  insert into public.financial_transactions(courier_id, delivery_id, kind, amount_cents, bucket, available_at, released_at, idempotency_key, description)
  values (d.courier_id, d.id, 'courier_earning', d.courier_payout_cents, 'available', now(), now(),
          'earning:' || d.id, 'Entrega ' || d.code)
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
  -- Débito definitivo da reserva (entrega concluída/devolvida).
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
            coalesce(v_balance, 0), 'Corrida ' || d.code || ' concluída — débito dos créditos',
            'credit-debit:' || p_delivery)
    on conflict (idempotency_key) do nothing;
  end if;
end $$;

-- Cancelamento sem cobrança libera a reserva (saldo volta a ficar
-- disponível). Entregas antigas, debitadas na criação, recebem o
-- crédito de volta como antes.
create or replace function public.refund_app_credits(p_delivery uuid) returns boolean
language plpgsql set search_path = public as $$
declare p record; r record; v_balance bigint;
begin
  select * into p from public.payments
   where delivery_id = p_delivery and method = 'app_credits' and status = 'confirmed'
   for update;
  if not found then return false; end if;
  select * into r from public.delivery_credit_reservations
   where delivery_id = p_delivery and status = 'reserved' for update;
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
