-- Controles de gasto com IA (documento do dono, 2026-12-16).
-- O GO Delivery NÃO tem chamada paga de IA hoje: esta migration só cria a
-- porta única DESLIGADA (enabled=false, paused=true, orçamento zero =
-- bloqueia). Nenhum provedor real é ligado aqui.

insert into public.app_settings(key, value) values
  ('ai_controls', '{"enabled":false,"paused":true,"daily_budget_cents":0,"monthly_budget_cents":0,"user_daily_calls":20,"user_daily_cents":0,"company_daily_cents":0,"per_minute":5,"max_input_chars":8000,"max_output_tokens":800,"cache_ttl_s":3600,"allow_expensive_model":false}'::jsonb)
on conflict (key) do nothing;

-- Registro de gasto SEM mensagens: operação, usuário, empresa, modelo,
-- tokens, custo reservado/confirmado e horário.
create table if not exists public.ai_usage (
  operation_id uuid primary key,
  user_id uuid references public.users(id),
  company_id text not null,
  task text not null,
  model text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  reserved_cents bigint not null check (reserved_cents >= 0),
  actual_cents bigint check (actual_cents is null or actual_cents >= 0),
  status text not null default 'reserved'
    check (status in ('reserved','settled','uncertain','released')),
  created_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists ai_usage_created_idx on public.ai_usage (created_at);
create index if not exists ai_usage_user_idx on public.ai_usage (user_id, created_at);
create index if not exists ai_usage_company_idx on public.ai_usage (company_id, created_at);

-- Um alerta por faixa (50/80/100%) e período; falha de envio fica
-- registrada com tentativas para nova tentativa.
create table if not exists public.ai_alerts (
  period text not null,
  threshold int not null check (threshold in (50, 80, 100)),
  spent_cents bigint not null,
  budget_cents bigint not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts int not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (period, threshold)
);

-- Cache isolado por empresa/usuário/permissão + modelo + versão do conteúdo.
create table if not exists public.ai_cache (
  cache_key text primary key,
  company_id text not null,
  user_id uuid,
  permission text not null,
  model text not null,
  content_version text not null,
  response jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- Reserva ATÔMICA do custo máximo: advisory lock serializa as reservas,
-- então duas chamadas simultâneas nunca passam juntas do teto/cota.
-- Dia/mês no fuso America/Cuiaba. Orçamento zero/ausente bloqueia.
create or replace function public.ai_reserve(
  p_operation uuid, p_user uuid, p_company text, p_task text, p_model text,
  p_reserved bigint, p_daily_budget bigint, p_monthly_budget bigint,
  p_user_daily_calls int, p_user_daily_cents bigint, p_company_daily_cents bigint
) returns text language plpgsql as $$
declare
  v_day date := (now() at time zone 'America/Cuiaba')::date;
  v_spent_day bigint; v_spent_month bigint;
  v_user_calls int; v_user_spent bigint; v_company_spent bigint;
begin
  perform pg_advisory_xact_lock(727_037);
  if p_reserved <= 0 or p_daily_budget <= 0 or p_monthly_budget <= 0 then
    return 'no_budget';
  end if;
  select coalesce(sum(coalesce(actual_cents, reserved_cents)), 0) into v_spent_day
    from public.ai_usage
   where status in ('reserved','settled','uncertain')
     and (created_at at time zone 'America/Cuiaba')::date = v_day;
  select coalesce(sum(coalesce(actual_cents, reserved_cents)), 0) into v_spent_month
    from public.ai_usage
   where status in ('reserved','settled','uncertain')
     and date_trunc('month', created_at at time zone 'America/Cuiaba')
       = date_trunc('month', now() at time zone 'America/Cuiaba');
  if v_spent_day + p_reserved > p_daily_budget
     or v_spent_month + p_reserved > p_monthly_budget then
    return 'budget_exceeded';
  end if;
  if p_user is not null then
    select count(*), coalesce(sum(coalesce(actual_cents, reserved_cents)), 0)
      into v_user_calls, v_user_spent
      from public.ai_usage
     where user_id = p_user and status in ('reserved','settled','uncertain')
       and (created_at at time zone 'America/Cuiaba')::date = v_day;
    if (p_user_daily_calls > 0 and v_user_calls + 1 > p_user_daily_calls)
       or (p_user_daily_cents > 0 and v_user_spent + p_reserved > p_user_daily_cents) then
      return 'quota_exceeded';
    end if;
  end if;
  if p_company_daily_cents > 0 then
    select coalesce(sum(coalesce(actual_cents, reserved_cents)), 0) into v_company_spent
      from public.ai_usage
     where company_id = p_company and status in ('reserved','settled','uncertain')
       and (created_at at time zone 'America/Cuiaba')::date = v_day;
    if v_company_spent + p_reserved > p_company_daily_cents then
      return 'quota_exceeded';
    end if;
  end if;
  insert into public.ai_usage(operation_id, user_id, company_id, task, model, reserved_cents)
  values (p_operation, p_user, p_company, p_task, p_model, p_reserved);
  return 'ok';
end $$;

-- Ajuste da reserva ao consumo confirmado. Cobrança incerta mantém a
-- reserva (status uncertain) até conferir o extrato — sem duplicidade,
-- pois operation_id é a chave primária.
create or replace function public.ai_settle(
  p_operation uuid, p_actual bigint, p_input_tokens int, p_output_tokens int, p_uncertain boolean
) returns void language sql as $$
  update public.ai_usage
     set actual_cents = case when p_uncertain then actual_cents else p_actual end,
         input_tokens = p_input_tokens, output_tokens = p_output_tokens,
         status = case when p_uncertain then 'uncertain' else 'settled' end,
         settled_at = now()
   where operation_id = p_operation and status in ('reserved','uncertain')
$$;
