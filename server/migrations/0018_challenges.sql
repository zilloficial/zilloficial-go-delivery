-- Desafios do motoboy (Super Admin lança): faça X entregas no período e
-- ganhe bônus em R$ (creditado no saldo, uma única vez) ou benefício manual.
create table if not exists public.challenges (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  target_deliveries int not null check (target_deliveries between 1 and 1000),
  reward_kind text not null default 'bonus' check (reward_kind in ('bonus', 'manual')),
  bonus_cents int check (bonus_cents is null or bonus_cents > 0),
  benefit_text text,
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check ((reward_kind = 'bonus' and bonus_cents is not null)
      or (reward_kind = 'manual' and benefit_text is not null and length(trim(benefit_text)) > 0))
);
create index if not exists challenges_active_idx on public.challenges(active, ends_at desc);

create table if not exists public.challenge_completions (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references public.challenges(id) on delete cascade,
  courier_id uuid not null references public.couriers(id) on delete cascade,
  deliveries_count int not null,
  bonus_cents int,
  completed_at timestamptz not null default now(),
  unique (challenge_id, courier_id)
);
create index if not exists challenge_completions_challenge_idx
  on public.challenge_completions(challenge_id, completed_at desc);

-- Novo tipo de lançamento no ledger: bônus de desafio.
alter table public.financial_transactions
  drop constraint if exists financial_transactions_kind_check;
alter table public.financial_transactions
  add constraint financial_transactions_kind_check
  check (kind in ('merchant_charge', 'courier_earning', 'earning_release', 'payout',
                  'payout_reversal', 'refund', 'platform_commission', 'challenge_bonus'));

-- Avalia os desafios ativos do motoboy: completou a meta no período,
-- registra uma única vez e credita o bônus no saldo na hora.
create or replace function public.evaluate_challenges(p_courier uuid) returns int
language plpgsql set search_path = public as $$
declare ch record; v_count int; v_done int := 0;
begin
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
            then ch.title || ' — bônus de R$ ' ||
                 to_char(ch.bonus_cents / 100.0, 'FM999G990D00') || ' creditado no seu saldo.'
            else ch.title || ' — benefício: ' || coalesce(ch.benefit_text, '') end,
          jsonb_build_object('challenge_id', ch.id));
      end if;
    end if;
  end loop;
  return v_done;
end $$;

-- Ao finalizar entrega, avalia desafios na hora (bônus cai junto com o ganho).
create or replace function public.finalize_delivery(p_delivery uuid, p_kind text, p_path text) returns void
language plpgsql set search_path = public as $$
declare v_courier uuid;
begin
  insert into public.delivery_proofs(delivery_id, kind, storage_path, created_by)
  values (p_delivery, p_kind, p_path, public.auth_uid())
  on conflict (delivery_id) do nothing;
  update public.deliveries set status = 'delivered', delivered_at = now()
   where id = p_delivery returning courier_id into v_courier;
  perform public.log_delivery_event(p_delivery, 'delivered', 'courier', null, jsonb_build_object('proof', p_kind));
  perform public.settle_delivery(p_delivery);
  if v_courier is not null then
    perform public.evaluate_challenges(v_courier);
  end if;
end $$;
