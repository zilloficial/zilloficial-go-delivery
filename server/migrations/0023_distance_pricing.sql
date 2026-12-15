-- =====================================================================
-- Tabela de preços por distância real da rota (coleta -> entrega):
--   até 2 km: R$ 8,00
--   + R$ 1,00 por km INICIADO acima de 2 km, até 14 km (14 km = R$ 20)
--   acima de 14 km: + R$ 1,50 por km iniciado excedente
-- Editável no Super Admin (Configurações Financeiras). Preço congelado
-- na cotação/confirmação; sem deslocamento do motoboy até a coleta.
-- Remove a comissão de 15% (platform_fee_bps = 0): entregador 100%.
-- =====================================================================
set search_path = public;

alter table public.pricing_settings
  add column if not exists tier1_km int not null default 14,
  add column if not exists tier1_per_km_cents bigint not null default 100,
  add column if not exists tier2_per_km_cents bigint not null default 150;

update public.pricing_settings
   set base_fare_cents = 800,
       included_distance_m = 2000,
       per_km_cents = 100,
       tier1_km = 14,
       tier1_per_km_cents = 100,
       tier2_per_km_cents = 150,
       platform_fee_bps = 0
 where active;

-- Selos dos pacotes conforme a nova especificação.
update public.recharge_packages set badge = 'RECOMENDADO', updated_at = now()
 where name = 'GO PRO';
update public.recharge_packages set badge = 'MELHOR CUSTO-BENEFÍCIO', updated_at = now()
 where name = 'GO ENTERPRISE';

-- admin_update_pricing passa a gravar a tabela de distância.
create or replace function public.admin_update_pricing(
  p_base int, p_included_m int, p_per_km int, p_fee_bps int, p_notes text default null,
  p_tier1_km int default 14, p_tier1_per_km int default 100, p_tier2_per_km int default 150)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.require_admin('pricing');
  update public.pricing_settings set active = false where active;
  insert into public.pricing_settings(base_fare_cents, included_distance_m, per_km_cents,
    platform_fee_bps, notes, tier1_km, tier1_per_km_cents, tier2_per_km_cents)
  values (p_base, p_included_m, p_per_km, p_fee_bps, p_notes,
          coalesce(p_tier1_km,14), coalesce(p_tier1_per_km,p_per_km), coalesce(p_tier2_per_km,150))
  returning id into v_id;
  perform public.audit('admin.update_pricing', 'pricing_settings', v_id::text,
    jsonb_build_object('base', p_base, 'included_m', p_included_m, 'per_km', p_per_km,
      'fee_bps', p_fee_bps, 'tier1_km', p_tier1_km, 'tier1_per_km', p_tier1_per_km,
      'tier2_per_km', p_tier2_per_km));
  return v_id;
end $$;
