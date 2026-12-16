-- =====================================================================
-- Teto do frete por entrega (decisão do dono, 16/12/2026):
-- mínimo R$ 8,00 (tarifa mínima vigente) e máximo R$ 15,00 por entrega.
-- Rota longa trava no teto; vale também para rota com paradas (valor
-- pela rota completa, teto na entrega inteira) e dinâmica de zona.
-- Corrida já criada/cobrada não muda: preço congelado na cotação.
-- Editável no Admin (Tarifas / Configurações Financeiras / Dinâmica).
-- =====================================================================
set search_path = public;

alter table public.pricing_settings
  add column if not exists max_fare_cents bigint not null default 1500
    check (max_fare_cents > 0);

update public.pricing_settings set max_fare_cents = 1500 where active;

-- admin_update_pricing passa a gravar o teto. A versão de 8 parâmetros
-- sai para não gerar chamada ambígua (mesmo cuidado da 0024).
drop function if exists public.admin_update_pricing(int, int, int, int, text, int, int, int);
create or replace function public.admin_update_pricing(
  p_base int, p_included_m int, p_per_km int, p_fee_bps int, p_notes text default null,
  p_tier1_km int default 14, p_tier1_per_km int default 100, p_tier2_per_km int default 150,
  p_max_fare int default 1500)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.require_admin('pricing');
  if coalesce(p_max_fare, 1500) < p_base then
    raise exception 'max_fare_below_base';
  end if;
  update public.pricing_settings set active = false where active;
  insert into public.pricing_settings(base_fare_cents, included_distance_m, per_km_cents,
    platform_fee_bps, notes, tier1_km, tier1_per_km_cents, tier2_per_km_cents, max_fare_cents)
  values (p_base, p_included_m, p_per_km, p_fee_bps, p_notes,
          coalesce(p_tier1_km,14), coalesce(p_tier1_per_km,p_per_km), coalesce(p_tier2_per_km,150),
          coalesce(p_max_fare,1500))
  returning id into v_id;
  perform public.audit('admin.update_pricing', 'pricing_settings', v_id::text,
    jsonb_build_object('base', p_base, 'included_m', p_included_m, 'per_km', p_per_km,
      'fee_bps', p_fee_bps, 'tier1_km', p_tier1_km, 'tier1_per_km', p_tier1_per_km,
      'tier2_per_km', p_tier2_per_km, 'max_fare', p_max_fare));
  return v_id;
end $$;
