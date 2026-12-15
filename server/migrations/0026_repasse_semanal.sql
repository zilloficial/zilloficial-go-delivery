-- =====================================================================
-- Repasse semanal manual do motoboy (etapa B).
--
-- Decisão do dono: sem split na InfinitePay; o repasse é Pix manual feito
-- pelo Admin no app InfinitePay e confirmado no painel do GO.
-- - Dia de fechamento do ciclo configurável (0=domingo .. 6=sábado,
--   padrão 1=segunda: fecha o ciclo seg–dom às 00:00 de Cuiabá).
-- - O fechamento CONGELA o valor devido em public.payouts
--   (status 'scheduled', method 'manual_pix') sem zerar a carteira:
--   ganhos posteriores acumulam no ciclo novo e o total continua visível
--   (ex.: R$ 5.000 fechado + R$ 70 atual = R$ 5.070). Só a confirmação
--   do Pix no Admin debita a carteira, e só o valor do ciclo fechado.
-- - payouts ganha contagem de entregas do ciclo, instantes exatos do
--   ciclo e registro de quem confirmou/quando (auditoria também em
--   audit_logs). Repasses antigos via Asaas ficam como estão
--   (method 'asaas', concluídos pelo webhook).
-- - Aceite dos termos de repasse pelo motoboy (chave Pix já existe em
--   couriers.pix_key, CPF do cadastro).
-- =====================================================================
set search_path = public;

alter table public.monetization_config
  add column if not exists payout_close_weekday int not null default 1
    check (payout_close_weekday between 0 and 6);

alter table public.payouts
  add column if not exists method text not null default 'asaas'
    check (method in ('manual_pix', 'asaas')),
  add column if not exists deliveries_count int not null default 0
    check (deliveries_count >= 0),
  add column if not exists cycle_start_at timestamptz,
  add column if not exists cycle_end_at timestamptz,
  add column if not exists closed_at timestamptz,
  add column if not exists confirmed_at timestamptz,
  add column if not exists confirmed_by uuid references public.profiles(id),
  add column if not exists confirm_note text;

-- Repasses já concluídos: confirmed_at aproximado pelo updated_at.
update public.payouts
   set confirmed_at = updated_at
 where status = 'done' and confirmed_at is null;

create index if not exists payouts_status_cycle_idx
  on public.payouts (status, cycle_end_at);
create index if not exists payouts_courier_status_idx
  on public.payouts (courier_id, status, created_at desc);

alter table public.couriers
  add column if not exists payout_terms_accepted_at timestamptz;

comment on column public.monetization_config.payout_close_weekday is
  'Dia da semana em que o ciclo de repasse fecha às 00:00 (America/Cuiaba). 0=domingo, 1=segunda (padrão).';
comment on column public.payouts.method is
  'manual_pix = Pix manual confirmado no Admin (fluxo atual); asaas = legado automático.';
comment on column public.payouts.cycle_end_at is
  'Instante do fechamento do ciclo; ganhos a partir daqui são do ciclo seguinte.';
