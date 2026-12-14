-- =====================================================================
-- GO Delivery — Eventos em tempo real (backend próprio)
-- Substitui supabase/migrations/20261214000003_security.sql:
--   * RLS/policies/grants  -> autorização na API (whitelists + escopo por
--     papel) e require_role() nas funções de negócio (0002). O banco tem um
--     único papel e só a API conecta nele; nunca exponha o PostgreSQL.
--   * Storage/buckets      -> tabela public.files (0001) + disco local
--     (UPLOAD_DIR), limites/MIME e regras de pasta na API (src/uploads.ts),
--     espelhando as policies originais.
--   * Realtime             -> LISTEN/NOTIFY: triggers abaixo emitem no canal
--     'go_events' um payload mínimo (ids/status); a API traduz para SSE
--     (GET /events) filtrando por usuário e dispara Web Push a partir de
--     notifications. pg_notify só é entregue no COMMIT da transação.
--   * pg_cron              -> workers internos da API (setInterval):
--     dispatch_tick 5 s, release_matured_earnings 10 min, estornos 5 min.
-- =====================================================================
set search_path = public;

create or replace function public.notify_row_change() returns trigger
language plpgsql set search_path = public as $$
declare
  r jsonb := to_jsonb(coalesce(new, old));
  v_merchant uuid := nullif(r->>'merchant_id', '')::uuid;
  v_courier uuid := nullif(r->>'courier_id', '')::uuid;
begin
  -- linhas ligadas a uma entrega (ofertas, posições) herdam as partes dela,
  -- para a API saber a quem entregar o evento sem nova consulta
  if v_merchant is null and (r->>'delivery_id') is not null then
    select merchant_id, courier_id into v_merchant, v_courier
    from public.deliveries where id = (r->>'delivery_id')::uuid;
  end if;
  perform pg_notify('go_events', jsonb_build_object(
    'table', tg_table_name,
    'op', tg_op,
    'id', r->>'id',
    'user_id', r->>'user_id',
    'merchant_id', v_merchant,
    'courier_id', v_courier,
    'delivery_id', coalesce(r->>'delivery_id', case when tg_table_name = 'deliveries' then r->>'id' end),
    'status', r->>'status',
    'type', r->>'type'
  )::text);
  return coalesce(new, old);
end $$;

create trigger notifications_notify after insert on public.notifications
  for each row execute function public.notify_row_change();
create trigger deliveries_notify after insert or update on public.deliveries
  for each row execute function public.notify_row_change();
create trigger delivery_offers_notify after insert or update on public.delivery_offers
  for each row execute function public.notify_row_change();
create trigger delivery_locations_notify after insert on public.delivery_locations
  for each row execute function public.notify_row_change();
create trigger payments_notify after insert or update on public.payments
  for each row execute function public.notify_row_change();
create trigger wallets_notify after update on public.wallets
  for each row execute function public.notify_row_change();
