-- Mensalidade do entregador (modelo do dono, 15/12/2026) — base.
-- "Você entrega. Você ganha. 100% é seu!" vale no modelo de assinatura/GO:
-- o entregador paga mensalidade (padrão R$ 99,90) e fica com 100% do frete.
-- IMPORTANTE: esta migration NÃO ativa o modelo novo nem zera a comissão
-- vigente. O padrão continua sendo o modelo atual (comissão por corrida,
-- platform_fee_bps preservado); a ativação é deliberada pelo Super Admin
-- na configuração de monetização (migration 0020 em diante).

-- 1) Assinatura de cada entregador (criada na aprovação definitiva ou na
--    ativação do modelo, para quem já estava aprovado). Colunas completas
--    do ciclo de vida entram na 0020.
create table if not exists public.courier_subscriptions (
  courier_id uuid primary key references public.couriers(id) on delete cascade,
  trial_ends_at timestamptz,
  paid_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2) Valores padrão da mensalidade (espelho legado da Dinâmica; a fonte
--    oficial passa a ser public.monetization_config na 0020, que lê estes
--    valores como ponto de partida). Período grátis: ligável/desligável e
--    com dias configuráveis pelo admin (30 é só o padrão inicial).
insert into public.app_settings(key, value) values
  ('courier_subscription_cents', '9990'::jsonb), -- R$ 99,90/mês
  ('courier_trial_enabled', '1'::jsonb),
  ('courier_trial_days', '30'::jsonb)
on conflict (key) do nothing;

-- 3) Novo lançamento no ledger: mensalidade.
--    Débito do saldo da carteira = amount_cents NEGATIVO; pagamento externo
--    (Pix/cartão) = positivo. Os demais kinds seguem > 0.
alter table public.financial_transactions
  drop constraint if exists financial_transactions_kind_check;
alter table public.financial_transactions
  add constraint financial_transactions_kind_check
  check (kind in ('merchant_charge', 'courier_earning', 'earning_release', 'payout',
                  'payout_reversal', 'refund', 'platform_commission', 'challenge_bonus',
                  'subscription_charge'));
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.financial_transactions'::regclass
       and contype = 'c' and pg_get_constraintdef(oid) like '%amount_cents > 0%'
  loop
    execute format('alter table public.financial_transactions drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.financial_transactions
  drop constraint if exists financial_transactions_amount_check;
alter table public.financial_transactions
  add constraint financial_transactions_amount_check
  check (amount_cents <> 0 and (kind = 'subscription_charge' or amount_cents > 0));

-- 4) Liquidação da entrega: comissão só é registrada quando a entrega nasceu
--    com taxa > 0 (modelo comissão/híbrido). No modelo assinatura/GO a taxa
--    é 0, o entregador recebe 100% e nenhum lançamento de comissão é gravado
--    (amount 0 violaria o check). Entregas antigas mantêm o registro.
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
end $$;
