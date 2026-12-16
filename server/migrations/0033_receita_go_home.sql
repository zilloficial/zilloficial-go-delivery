-- Receita GO de verdade na tela inicial do Admin (pedido do dono
-- 2026-12-15: "'Receita de hoje' significa assinatura, algo do tipo,
-- tá? Também dá uma melhorada nessa tela, ela está muito poluída").
--
-- O que compunha antes: SÓ platform_commissions — a comissão antiga
-- por corrida, do modelo abandonado (hoje o motoboy fica com 100% do
-- frete). Mensalidade de motoboy e taxa retida das recargas de
-- lojista, que são a receita real da GO, NÃO entravam: os R$ 1,20 do
-- print eram resíduo de comissão legada.
--
-- Agora, mesma composição do painel financeiro (revenueByDay em
-- routes/monetization.ts), sem dupla contagem e sem comissão legada:
--   receita GO = mensalidades pagas (subscription_payments)
--              + taxas retidas das recargas (merchant_recharges.fee_cents)
--   líquida de estornos/chargebacks no dia em que eles acontecem.
-- O valor das corridas (gmv_*) passa a ser o que foi pago aos
-- motoboys nas entregas concluídas — dinheiro deles, não da GO.
set search_path = public;

-- Composição da receita GO num intervalo [p_from, p_to).
create or replace function public.go_revenue(p_from timestamptz, p_to timestamptz)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'subscriptions', coalesce((
      select sum(amount_cents) from public.subscription_payments
       where status in ('confirmed', 'refunded', 'chargeback')
         and paid_at >= p_from and paid_at < p_to), 0)
      - coalesce((
      select sum(amount_cents) from public.subscription_payments
       where status in ('refunded', 'chargeback')
         and refunded_at >= p_from and refunded_at < p_to), 0),
    'recharge_fees', coalesce((
      select sum(fee_cents) from public.merchant_recharges
       where status in ('confirmed', 'refunded', 'chargeback')
         and credited_at >= p_from and credited_at < p_to), 0)
      - coalesce((
      select sum(fee_cents) from public.merchant_recharges
       where status in ('refunded', 'chargeback')
         and refunded_at >= p_from and refunded_at < p_to), 0)
  );
$$;

create or replace function public.admin_dashboard(p_tz text default 'America/Cuiaba') returns jsonb
language plpgsql stable set search_path = public as $$
declare
  v_day timestamptz; v_month timestamptz; v jsonb;
  v_rev_day jsonb; v_rev_month jsonb;
begin
  perform public.require_admin('dashboard');
  v_day := (date_trunc('day', now() at time zone p_tz)) at time zone p_tz;
  v_month := (date_trunc('month', now() at time zone p_tz)) at time zone p_tz;
  v_rev_day := public.go_revenue(v_day, v_day + interval '1 day');
  v_rev_month := public.go_revenue(v_month, v_month + interval '1 month');
  select jsonb_build_object(
    'deliveries_today', (select count(*) from deliveries where created_at >= v_day and status not in ('cancelled', 'payment_failed', 'awaiting_payment')),
    'active_now', (select count(*) from deliveries where status in ('searching', 'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning')),
    'searching_now', (select count(*) from deliveries where status = 'searching'),
    -- Pago aos motoboys (100% do frete das concluídas): não é receita GO.
    'gmv_today', coalesce((select sum(courier_payout_cents) from deliveries
                            where status in ('delivered', 'returned') and delivered_at >= v_day), 0),
    'gmv_month', coalesce((select sum(courier_payout_cents) from deliveries
                            where status in ('delivered', 'returned') and delivered_at >= v_month), 0),
    'revenue_today', (v_rev_day->>'subscriptions')::bigint + (v_rev_day->>'recharge_fees')::bigint,
    'revenue_today_subscriptions', (v_rev_day->>'subscriptions')::bigint,
    'revenue_today_recharge_fees', (v_rev_day->>'recharge_fees')::bigint,
    'revenue_month', (v_rev_month->>'subscriptions')::bigint + (v_rev_month->>'recharge_fees')::bigint,
    'revenue_month_subscriptions', (v_rev_month->>'subscriptions')::bigint,
    'revenue_month_recharge_fees', (v_rev_month->>'recharge_fees')::bigint,
    'discounts_month', coalesce((select sum(discount_cents) from deliveries where created_at >= v_month and status in ('delivered', 'returned')), 0),
    'couriers_online', (select count(*) from couriers c join profiles p on p.id = c.id where c.is_online and p.blocked_at is null),
    'couriers_pending', (select count(*) from couriers where approval_status in ('in_review', 'pending') and onboarding_completed),
    'couriers_total', (select count(*) from couriers where approval_status = 'approved'),
    'merchants_total', (select count(*) from merchants m join profiles p on p.id = m.id where p.deleted_at is null),
    'refunds_pending', (select count(*) from refunds where status in ('requested', 'processing', 'failed')),
    'series', coalesce((select jsonb_agg(jsonb_build_object('day', s.d::date, 'deliveries', s.n, 'revenue', s.r) order by s.d) from (
        select g.d,
          (select count(*) from deliveries x where x.status in ('delivered', 'returned') and x.delivered_at >= g.d at time zone p_tz and x.delivered_at < (g.d + interval '1 day') at time zone p_tz) n,
          ((public.go_revenue(g.d at time zone p_tz, (g.d + interval '1 day') at time zone p_tz)->>'subscriptions')::bigint
           + (public.go_revenue(g.d at time zone p_tz, (g.d + interval '1 day') at time zone p_tz)->>'recharge_fees')::bigint) r
        from generate_series((now() at time zone p_tz)::date - 13, (now() at time zone p_tz)::date, interval '1 day') g(d)) s), '[]'::jsonb)
  ) into v;
  return v;
end $$;
