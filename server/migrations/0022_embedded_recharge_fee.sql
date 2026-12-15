-- =====================================================================
-- Recarga com taxa de serviço EMBUTIDA no valor pago.
-- O lojista paga X (ex.: R$ 50), a taxa é % de X (10% = R$ 5, receita
-- GO) e o saldo recebe X − taxa (R$ 45). Nada é cobrado a mais.
-- Tabela padrão: 50/10%/45 · 100/9%/91 · 250/8%/230 · 500/7%/465 ·
-- 1000/6%/940 · 2000/5%/1900. Valores/faixas seguem editáveis no admin.
-- Histórico de recargas anteriores é preservado (sem recálculo).
-- =====================================================================
set search_path = public;

-- No pacote, credits_cents passa a ser o VALOR PAGO pelo lojista
-- (taxa já inclusa); o saldo líquido é calculado no backend.
comment on column public.recharge_packages.credits_cents is
  'Valor pago pelo lojista, taxa de serviço embutida; saldo = valor - taxa';
comment on column public.merchant_recharges.credits_cents is
  'Saldo líquido creditado (total pago - taxa de serviço embutida)';
comment on column public.merchant_recharges.total_cents is
  'Total recebido do lojista (taxa já inclusa, nada a mais)';

-- Selos novos dos pacotes padrão (só troca os selos antigos padrão;
-- selo personalizado do admin é preservado).
update public.recharge_packages set badge = '⭐ Mais popular', updated_at = now()
 where name = 'GO PRO' and badge = 'Mais recomendado';
update public.recharge_packages set badge = '🔥 Melhor custo-benefício', updated_at = now()
 where name = 'GO ENTERPRISE' and badge = 'Menor taxa';

-- Banco novo sem pacotes: semeia já no formato embutido.
insert into public.recharge_packages(name, credits_cents, fee_bps, badge, sort)
select * from (values
  ('GO START',      5000,  1000, null::text,                 1),
  ('GO BASIC',     10000,   900, null::text,                 2),
  ('GO PLUS',      25000,   800, null::text,                 3),
  ('GO PRO',       50000,   700, '⭐ Mais popular',          4),
  ('GO BUSINESS', 100000,   600, null::text,                 5),
  ('GO ENTERPRISE', 200000, 500, '🔥 Melhor custo-benefício', 6)
) as seed(name, credits_cents, fee_bps, badge, sort)
where not exists (select 1 from public.recharge_packages);
