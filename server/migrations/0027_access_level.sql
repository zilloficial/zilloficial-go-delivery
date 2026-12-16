-- Nível de acesso do motoboy definido pelo admin: Grátis ou Pro.
-- Grátis recebe chamados sempre, até o admin mudar. Pro só recebe dentro
-- do prazo mensal pago: vence dia 10, recebe até 23:59 do dia 10
-- (America/Cuiaba); 00:00 do dia 11 bloqueia os chamados (acesso ao app,
-- saldo e histórico continuam). Pagou, volta a receber na hora.
-- Padrão 'free': ninguém é bloqueado pela chegada desta migration.
set search_path = public;

alter table public.couriers
  add column if not exists access_level text not null default 'free';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'couriers_access_level_check') then
    alter table public.couriers add constraint couriers_access_level_check
      check (access_level in ('free', 'pro'));
  end if;
end $$;

-- Status derivado 'free' também pode ser persistido na assinatura.
alter table public.courier_subscriptions
  drop constraint if exists courier_subscriptions_status_check;
alter table public.courier_subscriptions
  add constraint courier_subscriptions_status_check
  check (status in ('trial', 'active', 'awaiting_payment', 'near_due', 'expired',
                    'cancelled', 'exempt', 'suspended', 'free'));

-- Elegibilidade única (dispatch, aceite, ficar online, listagens).
create or replace function public.courier_subscription_eligible(p_courier uuid)
returns boolean language plpgsql stable set search_path = public as $$
declare cfg record; s record; v_level text;
begin
  select access_level into v_level from public.couriers where id = p_courier;
  if not found then return false; end if;
  select * into s from public.courier_subscriptions where courier_id = p_courier;
  -- Suspensão/cancelamento do admin bloqueiam em qualquer nível.
  if found and (s.status in ('suspended', 'cancelled') or s.suspended_at is not null) then
    return false;
  end if;
  -- Grátis: recebe sempre, até o admin mudar para Pro.
  if coalesce(v_level, 'free') = 'free' then return true; end if;
  -- Pro: isenção do admin ou mensalidade dentro do prazo.
  if not found then return false; end if;
  if s.exempt_permanent then return true; end if;
  if s.exempt_until is not null and s.exempt_until > now() then return true; end if;
  select * into cfg from public.monetization_config where id = 1;
  if s.paid_until is not null
     and ((s.paid_until at time zone 'America/Cuiaba')::date + 1)::timestamp
           at time zone 'America/Cuiaba'
         + make_interval(days => coalesce(cfg.grace_days, 0)) > now() then
    return true;
  end if;
  return false;
end $$;
