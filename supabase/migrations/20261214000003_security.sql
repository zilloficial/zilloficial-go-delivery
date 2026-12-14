-- =====================================================================
-- GO Delivery — RLS, Storage, Realtime e agendamentos
-- Regra geral: o navegador só LÊ o que lhe pertence; toda escrita sensível
-- passa por funções SECURITY DEFINER ou Edge Functions com service role.
-- =====================================================================
set search_path = public, extensions;

do $$
declare t text;
begin
  foreach t in array array[
    'app_settings','pricing_settings','profiles','merchants','merchant_addresses','couriers','courier_documents',
    'courier_vehicles','courier_locations','courier_sessions','delivery_quotes','deliveries','delivery_offers',
    'delivery_locations','delivery_status_history','delivery_proofs','delivery_verification_codes','payments',
    'wallets','financial_transactions','platform_commissions','payouts','refunds','notifications',
    'push_subscriptions','webhook_events','audit_logs','terms_acceptances','rate_limits'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- Tabelas sem nenhuma policy ficam inacessíveis ao cliente:
-- app_settings, delivery_verification_codes, platform_commissions, webhook_events, audit_logs, rate_limits

-- tarifa vigente é pública (exibida na landing page)
create policy pricing_read on public.pricing_settings for select to anon, authenticated using (active);

-- Perfis
create policy profiles_self_read on public.profiles for select to authenticated using (id = auth.uid());
create policy profiles_self_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Lojista
create policy merchants_self_read on public.merchants for select to authenticated using (id = auth.uid());
create policy merchants_self_update on public.merchants for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy merchant_addresses_self_read on public.merchant_addresses for select to authenticated using (merchant_id = auth.uid());
create policy merchant_addresses_self_delete on public.merchant_addresses for delete to authenticated using (merchant_id = auth.uid() and not is_default);

-- Motoboy (status de aprovação NUNCA editável pelo próprio usuário: sem policy de update)
create policy couriers_self_read on public.couriers for select to authenticated using (id = auth.uid());
create policy courier_documents_self_read on public.courier_documents for select to authenticated using (courier_id = auth.uid());
create policy courier_documents_self_insert on public.courier_documents for insert to authenticated
  with check (courier_id = auth.uid() and status = 'pending'
    and storage_path like auth.uid()::text || '/%'
    and exists (select 1 from public.couriers c where c.id = auth.uid() and c.approval_status in ('pending', 'rejected')));
create policy courier_vehicles_self_read on public.courier_vehicles for select to authenticated using (courier_id = auth.uid());
create policy courier_vehicles_self_insert on public.courier_vehicles for insert to authenticated
  with check (courier_id = auth.uid() and exists (select 1 from public.couriers c where c.id = auth.uid() and c.approval_status in ('pending', 'rejected')));
create policy courier_vehicles_self_update on public.courier_vehicles for update to authenticated
  using (courier_id = auth.uid() and exists (select 1 from public.couriers c where c.id = auth.uid() and c.approval_status in ('pending', 'rejected')))
  with check (courier_id = auth.uid());
create policy courier_locations_self_read on public.courier_locations for select to authenticated using (courier_id = auth.uid());
create policy courier_sessions_self_read on public.courier_sessions for select to authenticated using (courier_id = auth.uid());

-- Entregas
create policy quotes_merchant_read on public.delivery_quotes for select to authenticated using (merchant_id = auth.uid());
create policy deliveries_merchant_read on public.deliveries for select to authenticated using (merchant_id = auth.uid());
-- o motoboy só vê a entrega completa (com telefone e endereço do destinatário) depois de aceitar
create policy deliveries_courier_read on public.deliveries for select to authenticated using (courier_id = auth.uid());
create policy offers_courier_read on public.delivery_offers for select to authenticated using (courier_id = auth.uid());

-- Posição durante a entrega: lojista só enxerga enquanto a entrega dele estiver ATIVA e com aquele motoboy
create policy delivery_locations_merchant_read on public.delivery_locations for select to authenticated using (
  exists (select 1 from public.deliveries d where d.id = delivery_id and d.merchant_id = auth.uid()
          and d.courier_id = delivery_locations.courier_id and public.is_active_status(d.status)));
create policy delivery_locations_courier_read on public.delivery_locations for select to authenticated using (courier_id = auth.uid());

create policy history_read on public.delivery_status_history for select to authenticated using (
  exists (select 1 from public.deliveries d where d.id = delivery_id and (d.merchant_id = auth.uid() or d.courier_id = auth.uid())));
create policy proofs_read on public.delivery_proofs for select to authenticated using (
  exists (select 1 from public.deliveries d where d.id = delivery_id and (d.merchant_id = auth.uid() or d.courier_id = auth.uid())));

-- Financeiro (somente leitura)
create policy payments_merchant_read on public.payments for select to authenticated using (merchant_id = auth.uid());
create policy refunds_merchant_read on public.refunds for select to authenticated using (merchant_id = auth.uid());
create policy wallets_self_read on public.wallets for select to authenticated using (courier_id = auth.uid());
create policy fin_tx_read on public.financial_transactions for select to authenticated
  using ((courier_id = auth.uid() and kind in ('courier_earning', 'earning_release', 'payout', 'payout_reversal'))
      or (merchant_id = auth.uid() and kind in ('merchant_charge', 'refund')));
create policy payouts_self_read on public.payouts for select to authenticated using (courier_id = auth.uid());

-- Notificações (marcar como lida via RPC mark_notifications_read)
create policy notifications_self_read on public.notifications for select to authenticated using (user_id = auth.uid());
create policy push_self_all on public.push_subscriptions for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy terms_self_read on public.terms_acceptances for select to authenticated using (user_id = auth.uid());
create policy terms_self_insert on public.terms_acceptances for insert to authenticated with check (user_id = auth.uid());

-- Privilégios de coluna: perfis só podem editar campos permitidos
revoke update on public.profiles from authenticated;
grant update (full_name, phone, avatar_path, birth_date, cpf) on public.profiles to authenticated;
revoke update on public.merchants from authenticated;
grant update (trade_name, legal_name, cnpj, segment, logo_path, business_phone) on public.merchants to authenticated;
revoke insert, update, delete on public.couriers, public.deliveries, public.delivery_offers, public.payments, public.wallets,
  public.financial_transactions, public.payouts, public.refunds, public.notifications from authenticated, anon;

-- Funções expostas ao app
grant execute on function public.my_role, public.courier_update_payout_info, public.courier_submit_for_review,
  public.courier_update_location, public.courier_set_online, public.available_couriers_near, public.my_pending_offers,
  public.accept_delivery_offer, public.reject_delivery_offer, public.courier_advance, public.confirm_delivery_with_code,
  public.confirm_delivery_with_photo, public.merchant_cancel_delivery, public.merchant_retry_search,
  public.courier_release_delivery, public.courier_report_incident, public.merchant_confirm_return,
  public.delivery_courier_info, public.delivery_points, public.merchant_default_address,
  public.merchant_save_default_address, public.mark_notifications_read, public.courier_today_stats
  to authenticated;

-- ---------------------------------------------------------------------
-- Storage
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('avatars', 'avatars', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('merchant-logos', 'merchant-logos', true, 2097152, array['image/jpeg', 'image/png', 'image/webp']),
  ('courier-documents', 'courier-documents', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  ('delivery-proofs', 'delivery-proofs', false, 8388608, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- pasta = id do usuário
create policy avatars_own_write on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy avatars_own_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create policy avatars_read on storage.objects for select to authenticated using (
  bucket_id = 'avatars' and (
    (storage.foldername(name))[1] = auth.uid()::text
    or exists (select 1 from public.deliveries d where d.merchant_id = auth.uid() and d.courier_id::text = (storage.foldername(name))[1])));

create policy logos_own_write on storage.objects for insert to authenticated
  with check (bucket_id = 'merchant-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy logos_own_update on storage.objects for update to authenticated
  using (bucket_id = 'merchant-logos' and (storage.foldername(name))[1] = auth.uid()::text);

-- documentos: só o próprio motoboy envia e lê (URLs assinadas); validação por service role
create policy docs_own_write on storage.objects for insert to authenticated
  with check (bucket_id = 'courier-documents' and (storage.foldername(name))[1] = auth.uid()::text);
create policy docs_own_read on storage.objects for select to authenticated
  using (bucket_id = 'courier-documents' and (storage.foldername(name))[1] = auth.uid()::text);

-- comprovante: pasta = id da entrega; só o motoboy da entrega em andamento envia
create policy proofs_courier_write on storage.objects for insert to authenticated with check (
  bucket_id = 'delivery-proofs' and exists (
    select 1 from public.deliveries d where d.id::text = (storage.foldername(name))[1]
      and d.courier_id = auth.uid() and d.status = 'arrived_dropoff'));
create policy proofs_read on storage.objects for select to authenticated using (
  bucket_id = 'delivery-proofs' and exists (
    select 1 from public.deliveries d where d.id::text = (storage.foldername(name))[1]
      and (d.merchant_id = auth.uid() or d.courier_id = auth.uid())));

-- ---------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.deliveries, public.delivery_offers, public.delivery_locations,
      public.delivery_status_history, public.notifications, public.payments, public.wallets;
  end if;
end $$;
alter table public.deliveries replica identity full;
alter table public.delivery_offers replica identity full;

-- ---------------------------------------------------------------------
-- Agendamentos (pg_cron). Em ambientes sem pg_cron a migration segue sem falhar.
-- ---------------------------------------------------------------------
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('go-dispatch-tick', '5 seconds', 'select public.dispatch_tick()');
  perform cron.schedule('go-release-earnings', '*/10 * * * *', 'select public.release_matured_earnings()');
exception when others then
  raise notice 'pg_cron indisponível (%). Agende dispatch_tick e release_matured_earnings manualmente.', sqlerrm;
end $$;
