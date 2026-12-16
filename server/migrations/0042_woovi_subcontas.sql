-- Woovi: subconta por motoboy via API + fluxo completo desligado.
-- A chave Pix
-- guardada é o CPF do próprio motoboy (mesma regra de couriers.pix_key:
-- visível só para Admin e o próprio motoboy, nunca para o lojista).
create table if not exists public.courier_woovi_subaccounts (
  courier_id uuid primary key references public.couriers(id) on delete cascade,
  status text not null default 'pendente'
    check (status in ('pendente', 'processando', 'ativa', 'erro', 'revisao', 'desativada')),
  pix_key text not null check (pix_key ~ '^\d{11}$'),
  subaccount_name text not null,
  attempts integer not null default 0 check (attempts >= 0),
  last_attempt_at timestamptz,
  next_attempt_at timestamptz,
  last_error text,
  woovi_created_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Uma chave Pix, uma subconta ativa: dois motoboys nunca dividem a mesma.
create unique index if not exists courier_woovi_subaccounts_active_pix_idx
  on public.courier_woovi_subaccounts (pix_key) where status = 'ativa';

create index if not exists courier_woovi_subaccounts_due_idx
  on public.courier_woovi_subaccounts (status, next_attempt_at);

-- Fluxo completo (dono, 2026-12-16): Woovi recebe a recarga do lojista,
-- credita 100% do frete na subconta do motoboy ao finalizar a corrida
-- (credit pós-entrega, não split na cobrança) e saca no fechamento
-- semanal. Mensalidade continua na InfinitePay. Tudo desligado por
-- padrão: provedor nasce 'infinitepay' e a flag do servidor nasce off.

-- Provedor de recarga selecionável pelo Admin (padrão: InfinitePay).
alter table public.monetization_config
  add column if not exists recharge_provider text not null default 'infinitepay'
    check (recharge_provider in ('infinitepay', 'woovi')),
  -- Saque da subconta: 'weekly' fechamento automático (padrão),
  -- 'anytime' motoboy saca quando quiser, 'both' os dois. A Woovi não
  -- tem repasse automático nativo: quem chama o withdraw é o GO.
  add column if not exists woovi_withdraw_mode text not null default 'weekly'
    check (woovi_withdraw_mode in ('weekly', 'anytime', 'both')),
  -- Taxa do saque (R$ 1, decisão do dono 2026-12-16): 'courier'
  -- desconta do motoboy em TODO saque (padrão, nos dois modos),
  -- 'platform' plataforma paga, 'one_free_weekly' um grátis por
  -- semana e os extras descontam. Mínimo por saque: R$ 150 (dono,
  -- 2026-12-16), nos dois modos; abaixo disso acumula.
  add column if not exists woovi_withdraw_fee_policy text not null default 'courier'
    check (woovi_withdraw_fee_policy in ('platform', 'courier', 'one_free_weekly')),
  add column if not exists woovi_withdraw_fee_cents bigint not null default 100
    check (woovi_withdraw_fee_cents >= 0),
  add column if not exists woovi_withdraw_min_cents bigint not null default 15000
    check (woovi_withdraw_min_cents >= 0);

-- Crédito pós-entrega por corrida: máquina de estados com trava contra
-- duplicidade (o /credit da Woovi não tem idempotência; a description
-- única é conferida no extrato antes de repetir chamada incerta).
create table if not exists public.woovi_delivery_credits (
  delivery_id uuid primary key references public.deliveries(id) on delete cascade,
  courier_id uuid not null references public.couriers(id) on delete cascade,
  -- amount_cents é o RESTANTE sacável (saque parcial consome parte);
  -- gross_amount_cents guarda o frete integral da entrega.
  amount_cents bigint not null check (amount_cents >= 0),
  gross_amount_cents bigint not null default 0 check (gross_amount_cents >= 0),
  status text not null default 'pendente'
    check (status in ('pendente', 'processando', 'creditado', 'erro',
                      'debito_pendente', 'debitado', 'manual', 'divida', 'pago')),
  description text not null unique,
  payout_id uuid references public.payouts(id) on delete set null,
  withdrawal_id uuid,
  attempts integer not null default 0 check (attempts >= 0),
  last_attempt_at timestamptz,
  next_attempt_at timestamptz,
  last_error text,
  credited_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists woovi_delivery_credits_due_idx
  on public.woovi_delivery_credits (status, next_attempt_at);
create index if not exists woovi_delivery_credits_courier_idx
  on public.woovi_delivery_credits (courier_id, status, created_at);

-- Saque semanal da subconta, um por ciclo congelado (payout). A taxa
-- do saque é custo da plataforma: registra aqui, nunca desconta do
-- motoboy. Falha definitiva cai para a fila manual sem dupla contagem.
create table if not exists public.woovi_withdrawals (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'weekly' check (kind in ('weekly', 'courier')),
  payout_id uuid unique references public.payouts(id) on delete cascade,
  idempotency_key text unique,
  courier_id uuid not null references public.couriers(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  fee_cents bigint check (fee_cents is null or fee_cents >= 0),
  correlation_id text not null unique,
  status text not null default 'pendente'
    check (status in ('pendente', 'processando', 'pago', 'erro', 'manual')),
  attempts integer not null default 0 check (attempts >= 0),
  last_attempt_at timestamptz,
  next_attempt_at timestamptz,
  last_error text,
  provider_status text,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists woovi_withdrawals_due_idx
  on public.woovi_withdrawals (status, next_attempt_at);
-- Duplo toque no Sacar não duplica: um saque do motoboy ativo por vez.
create unique index if not exists woovi_withdrawals_one_active_courier_idx
  on public.woovi_withdrawals (courier_id)
  where kind = 'courier' and status in ('pendente', 'processando');
alter table public.woovi_delivery_credits
  add constraint woovi_delivery_credits_withdrawal_fk
  foreign key (withdrawal_id) references public.woovi_withdrawals(id) on delete set null;

-- Parte Woovi x parte manual do mesmo ciclo congelado: um valor ou
-- está na subconta ou na fila manual, nunca nos dois. method 'misto'
-- quando o ciclo tem as duas partes (ex.: bônus ou entrega anterior à
-- ativação); a confirmação manual baixa só a parte manual.
alter table public.payouts
  add column if not exists woovi_amount_cents bigint not null default 0
    check (woovi_amount_cents >= 0),
  add column if not exists manual_confirmed_at timestamptz,
  add column if not exists manual_confirmed_by uuid;
alter table public.payouts drop constraint if exists payouts_method_check;
alter table public.payouts
  add constraint payouts_method_check
    check (method in ('manual_pix', 'asaas', 'woovi_subaccount', 'misto'));

-- Alocação de saque parcial: quanto de cada crédito de entrega entrou
-- em cada saque/ciclo. O restante do crédito continua disponível.
create table if not exists public.woovi_withdrawal_allocations (
  id uuid primary key default gen_random_uuid(),
  withdrawal_id uuid references public.woovi_withdrawals(id) on delete cascade,
  payout_id uuid references public.payouts(id) on delete cascade,
  delivery_id uuid not null references public.woovi_delivery_credits(delivery_id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  check (withdrawal_id is not null or payout_id is not null)
);
create index if not exists woovi_allocations_withdrawal_idx
  on public.woovi_withdrawal_allocations (withdrawal_id);
create index if not exists woovi_allocations_payout_idx
  on public.woovi_withdrawal_allocations (payout_id);
