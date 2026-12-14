-- Testes de fluxo ponta a ponta do banco (executados como os papéis reais: authenticated / service).
\set ON_ERROR_STOP 1
set search_path = public, extensions;

create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FALHOU: %', msg; end if;
  raise notice 'ok - %', msg;
end $$;

-- espera um erro contendo p_err
create or replace function pg_temp.expect_error(p_sql text, p_err text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if position(p_err in sqlerrm) > 0 then raise notice 'ok - erro esperado: %', p_err; return; end if;
    raise exception 'FALHOU: esperado erro "%" mas veio "%"', p_err, sqlerrm;
  end;
  raise exception 'FALHOU: esperado erro "%" mas não houve erro em: %', p_err, p_sql;
end $$;
grant execute on all functions in schema pg_temp to authenticated;

-- Usuários (o trigger handle_new_user cria os perfis)
insert into auth.users(id, email, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000000a1', 'loja@teste.dev', '{"role":"merchant","full_name":"Ana Lojista","trade_name":"Padaria Teste","cpf":"11144477735","phone":"65999990001","terms_version":"2026-12-14"}'),
 ('00000000-0000-0000-0000-0000000000a2', 'outra@teste.dev', '{"role":"merchant","full_name":"Bia Outra","trade_name":"Outra Loja","cnpj":"11222333000181","segment":"Restaurante","address":{"cep":"78890-000","street":"Rua A","number":"10","district":"Centro","city":"Sorriso","state":"mt","lat":-12.55,"lng":-55.72}}'),
 ('00000000-0000-0000-0000-0000000000c1', 'moto1@teste.dev', '{"role":"courier","full_name":"Caio Motoboy","cpf":"52998224725","phone":"65999990002","birth_date":"1995-02-01"}'),
 ('00000000-0000-0000-0000-0000000000c2', 'moto2@teste.dev', '{"role":"courier","full_name":"Davi Motoboy","cpf":"39053344705","phone":"65999990003","birth_date":"1990-05-05"}');

select pg_temp.ok((select count(*) from profiles) = 4, 'perfis criados pelo cadastro');
select pg_temp.ok((select count(*) from wallets) = 2, 'carteiras dos motoboys criadas zeradas');
select pg_temp.ok((select count(*) from merchant_addresses where merchant_id = '00000000-0000-0000-0000-0000000000a2' and is_default) = 1, 'endereço de coleta do cadastro salvo como padrão');
select pg_temp.ok((select count(*) from terms_acceptances) = 2, 'aceite de termos e privacidade registrado');
select pg_temp.expect_error($$insert into auth.users(email, raw_user_meta_data) values ('x@x', '{"role":"admin","full_name":"Xx Yy"}')$$, 'invalid_role');

-- ===== Lojista configura endereço (Sorriso-MT)
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
set role authenticated;
select merchant_save_default_address('78890-000', 'Av. Blumenau', '100', 'Centro', 'Sorriso', 'mt', '', '', -12.5450, -55.7110);
select pg_temp.ok((select count(*) from merchant_default_address()) = 1, 'endereço padrão de coleta salvo');
select pg_temp.expect_error($$update profiles set role = 'courier' where id = auth.uid()$$, 'permission denied');
update profiles set full_name = 'Ana Lojista Silva' where id = auth.uid();
select pg_temp.ok((select full_name from profiles where id = auth.uid()) = 'Ana Lojista Silva', 'lojista edita o próprio nome');
select pg_temp.ok((select count(*) from couriers) = 0, 'lojista não enxerga motoboys');
select pg_temp.expect_error($$select courier_set_online(true, 0, 0)$$, 'forbidden_role');
reset role;

-- ===== Motoboys completam cadastro
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select pg_temp.expect_error($$select courier_submit_for_review()$$, 'missing_vehicle');
insert into courier_vehicles(courier_id, brand, model, year, color, plate) values (auth.uid(), 'Honda', 'CG 160', 2022, 'Vermelha', 'ABC1D23');
insert into courier_documents(courier_id, doc_type, storage_path, cnh_expires_at) values
  (auth.uid(), 'cnh', auth.uid() || '/cnh.jpg', current_date + 365),
  (auth.uid(), 'vehicle_document', auth.uid() || '/crlv.pdf', null),
  (auth.uid(), 'selfie', auth.uid() || '/selfie.jpg', null);
select courier_update_payout_info('cpf', '52998224725', 'Caio Motoboy');
update profiles set avatar_path = auth.uid() || '/avatar.jpg' where id = auth.uid();
select pg_temp.ok(courier_submit_for_review() = 'in_review', 'cadastro enviado para análise (sem aprovação automática)');
select pg_temp.expect_error($$select courier_set_online(true, -12.546, -55.711)$$, 'courier_not_approved');
select pg_temp.expect_error($$update couriers set approval_status = 'approved' where id = auth.uid()$$, 'permission denied');
reset role;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', false);
set role authenticated;
insert into courier_vehicles(courier_id, brand, model, year, color, plate) values (auth.uid(), 'Yamaha', 'Factor 150', 2021, 'Preta', 'XYZ9K87');
insert into courier_documents(courier_id, doc_type, storage_path, cnh_expires_at) values
  (auth.uid(), 'cnh', auth.uid() || '/cnh.jpg', current_date + 365),
  (auth.uid(), 'vehicle_document', auth.uid() || '/crlv.pdf', null),
  (auth.uid(), 'selfie', auth.uid() || '/selfie.jpg', null);
select courier_update_payout_info('email', 'davi@teste.dev', 'Davi Motoboy');
update profiles set avatar_path = auth.uid() || '/avatar.jpg' where id = auth.uid();
select courier_submit_for_review();
reset role;

-- Verificação real acontece fora (provedor/service role)
select set_courier_approval('00000000-0000-0000-0000-0000000000c1', 'approved', null, 'manual', 'test');
select set_courier_approval('00000000-0000-0000-0000-0000000000c2', 'approved', null, 'manual', 'test');

-- C1 a ~500 m, C2 a ~1,5 km da loja
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select courier_set_online(true, -12.5495, -55.7110, 10);
reset role;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', false);
set role authenticated;
select courier_set_online(true, -12.5585, -55.7110, 10);
reset role;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
set role authenticated;
select pg_temp.ok(available_couriers_near(-12.5450, -55.7110, 5000) = 2, 'lojista vê só a QUANTIDADE de motoboys disponíveis (2)');
select pg_temp.ok((select count(*) from courier_locations) = 0, 'lojista não enxerga posições de motoboys');
reset role;

-- ===== Criação de entrega (feita pela Edge Function create-delivery com service role)
create or replace function pg_temp.new_delivery(p_payment text) returns uuid language plpgsql as $$
declare q uuid; d uuid; ps record;
begin
  select * into ps from pricing_settings where active;
  insert into delivery_quotes(merchant_id, pickup_location, dropoff_location, distance_m, duration_s, pricing_settings_id, pricing_snapshot, total_cents, platform_fee_cents, courier_payout_cents)
  values ('00000000-0000-0000-0000-0000000000a1', st_setsrid(st_makepoint(-55.7110, -12.5450), 4326)::geography,
          st_setsrid(st_makepoint(-55.7300, -12.5800), 4326)::geography, 8000, 900, ps.id, to_jsonb(ps), 2000, 300, 1700)
  returning id into q;
  insert into deliveries(merchant_id, quote_id, pickup_name, pickup_address, pickup_location, recipient_name, recipient_phone,
    dropoff_address, dropoff_number, dropoff_district, dropoff_location, package_category, package_size, distance_m, duration_s,
    price_total_cents, platform_fee_cents, courier_payout_cents, pricing_snapshot, payment_method, proof_method)
  select '00000000-0000-0000-0000-0000000000a1', q, 'Padaria Teste', 'Av. Blumenau, 100', pickup_location, 'João Cliente', '65988887777',
    'Rua das Flores', '50', 'Jardim', dropoff_location, 'food', 'small', distance_m, duration_s, total_cents, platform_fee_cents, courier_payout_cents,
    pricing_snapshot, 'pix', 'photo'
  from delivery_quotes where id = q returning id into d;
  insert into payments(delivery_id, merchant_id, environment, provider_payment_id, method, amount_cents, idempotency_key)
  values (d, '00000000-0000-0000-0000-0000000000a1', 'sandbox', p_payment, 'pix', 2000, 'create:' || d);
  perform log_delivery_event(d, 'created', 'system');
  return d;
end $$;

select pg_temp.new_delivery('pay_1') as d1 \gset
select pg_temp.ok((select status from deliveries where id = :'d1') = 'awaiting_payment', 'entrega aguarda pagamento antes de buscar motoboy');
select pg_temp.ok((select count(*) from delivery_offers where delivery_id = :'d1') = 0, 'nenhuma oferta antes do pagamento');

select apply_payment_event('pay_1', 'confirmed');
select pg_temp.ok((select status from deliveries where id = :'d1') = 'searching', 'pagamento confirmado inicia a busca');
select pg_temp.ok((select count(*) from delivery_offers where delivery_id = :'d1') = 2, 'ofertas para os 2 motoboys dentro de 2 km');
select pg_temp.ok((select apply_payment_event('pay_1', 'confirmed')->>'duplicate') = 'true', 'webhook duplicado é ignorado');
select pg_temp.ok((select count(*) from financial_transactions where kind = 'merchant_charge') = 1, 'cobrança registrada uma única vez');
select pg_temp.ok((select count(*) from notifications where type = 'new_offer') = 2, 'motoboys notificados da nova entrega');

-- Motoboy vê a oferta, mas não o telefone/endereço do destinatário
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select offer_id as o1 from my_pending_offers() \gset
select pg_temp.ok((select payout_cents from my_pending_offers()) = 1700, 'oferta mostra o valor líquido R$ 17,00');
select pg_temp.ok((select count(*) from deliveries) = 0, 'antes do aceite o motoboy não lê a entrega completa');
reset role;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', false);
set role authenticated;
select offer_id as o2 from my_pending_offers() \gset
reset role;

-- Aceite: C1 primeiro, C2 depois → C2 recebe already_taken
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select pg_temp.ok(accept_delivery_offer(:'o1') = :'d1', 'primeiro motoboy leva a entrega');
reset role;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', false);
set role authenticated;
select pg_temp.expect_error(format('select accept_delivery_offer(%L)', :'o2'), 'offer_expired');
select pg_temp.ok((select count(*) from my_pending_offers()) = 0, 'oferta removida dos demais motoboys');
select pg_temp.ok((select count(*) from deliveries) = 0, 'outro motoboy não enxerga a entrega');
reset role;

-- Rastreamento: lojista vê a posição só desta entrega ativa
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select courier_update_location(-12.5470, -55.7110, 8);
reset role;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
set role authenticated;
select pg_temp.ok((select count(*) from delivery_locations where delivery_id = :'d1') >= 1, 'lojista acompanha a posição durante a entrega');
select pg_temp.ok((select plate from delivery_courier_info(:'d1')) = 'ABC1D23', 'lojista vê placa e dados do entregador vinculado');
reset role;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
set role authenticated;
select pg_temp.ok((select count(*) from delivery_locations) = 0 and (select count(*) from deliveries) = 0, 'outro lojista não vê nada');
reset role;

-- Andamento
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select pg_temp.expect_error(format('select courier_advance(%L, %L)', :'d1', 'arrived_dropoff'), 'invalid_transition');
select courier_advance(:'d1', 'arrived_pickup');
select courier_advance(:'d1', 'picked_up');
select courier_advance(:'d1', 'arrived_dropoff');
select pg_temp.expect_error(format('select confirm_delivery_with_photo(%L, %L)', :'d1', :'d1' || '/foto.jpg'), 'proof_not_uploaded');
insert into storage.objects(bucket_id, name, owner) values ('delivery-proofs', :'d1' || '/foto.jpg', auth.uid());
select confirm_delivery_with_photo(:'d1', :'d1' || '/foto.jpg');
select pg_temp.ok((select status from deliveries where id = :'d1') = 'delivered', 'entrega concluída com comprovante fotográfico');
select pg_temp.ok((select pending_cents from wallets) = 1700 and (select available_cents from wallets) = 0, 'ganho entra como saldo pendente');
reset role;

select pg_temp.ok((select amount_cents from platform_commissions where delivery_id = :'d1') = 300, 'comissão da plataforma R$ 3,00 registrada');
select pg_temp.ok((select count(*) from delivery_status_history where delivery_id = :'d1') >= 9, 'linha do tempo com todos os marcos');
select pg_temp.ok((select bool_and(created_at is not null) from delivery_status_history), 'cada marco tem data e hora');
select settle_delivery(:'d1');
select pg_temp.ok((select pending_cents from wallets where courier_id = '00000000-0000-0000-0000-0000000000c1') = 1700, 'liquidação é idempotente');

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
set role authenticated;
select pg_temp.ok((select count(*) from delivery_locations where delivery_id = :'d1') = 0, 'após concluir, o lojista deixa de ver a localização');
reset role;

-- Liberação do saldo
update financial_transactions set available_at = now() - interval '1 minute' where kind = 'courier_earning';
select release_matured_earnings();
select release_matured_earnings();
select pg_temp.ok((select available_cents from wallets where courier_id = '00000000-0000-0000-0000-0000000000c1') = 1700
  and (select pending_cents from wallets where courier_id = '00000000-0000-0000-0000-0000000000c1') = 0, 'saldo liberado uma única vez');

-- Repasse semanal idempotente
select reserve_payout('00000000-0000-0000-0000-0000000000c1', current_date - 7, current_date - 1) as p1 \gset
select pg_temp.ok(:'p1' is not null, 'repasse reservado');
select pg_temp.ok(reserve_payout('00000000-0000-0000-0000-0000000000c1', current_date - 7, current_date - 1) is null, 'repasse duplicado bloqueado');
select fail_payout(:'p1', 'teste');
select pg_temp.ok((select available_cents from wallets where courier_id = '00000000-0000-0000-0000-0000000000c1') = 1700, 'repasse com falha devolve o saldo');

-- ===== Cancelamento após pagamento gera estorno
select pg_temp.new_delivery('pay_2') as d2 \gset
select apply_payment_event('pay_2', 'confirmed');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
set role authenticated;
select pg_temp.expect_error(format('select merchant_cancel_delivery(%L, %L)', :'d2', ''), 'reason_required');
select merchant_cancel_delivery(:'d2', 'Cliente desistiu');
reset role;
select pg_temp.ok((select status from deliveries where id = :'d2') = 'cancelled', 'lojista cancela antes da coleta');
select pg_temp.ok((select status from refunds where delivery_id = :'d2') = 'requested', 'estorno solicitado automaticamente');
select pg_temp.ok((select count(*) from delivery_offers where delivery_id = :'d2' and status = 'pending') = 0, 'ofertas encerradas');

-- ===== Motoboy desiste antes da coleta → nova busca sem nova cobrança
select pg_temp.new_delivery('pay_3') as d3 \gset
select apply_payment_event('pay_3', 'confirmed');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c2', false);
set role authenticated;
select offer_id as o3 from my_pending_offers() \gset
select accept_delivery_offer(:'o3');
select courier_release_delivery(:'d3', 'Pneu furou');
select pg_temp.ok((select count(*) from my_pending_offers()) = 0, 'quem desistiu não recebe a mesma entrega de novo');
reset role;
select pg_temp.ok((select status from deliveries where id = :'d3') = 'searching', 'busca reiniciada automaticamente');
select pg_temp.ok((select count(*) from payments where delivery_id = :'d3') = 1, 'sem nova cobrança');
select pg_temp.ok((select count(*) from delivery_offers where delivery_id = :'d3' and status = 'pending' and courier_id = '00000000-0000-0000-0000-0000000000c1') = 1, 'outro motoboy recebe a nova oferta');

-- ===== Código de confirmação com tentativas limitadas
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select offer_id as o4 from my_pending_offers() \gset
select accept_delivery_offer(:'o4');
reset role;
update deliveries set proof_method = 'code' where id = :'d3';
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select courier_advance(:'d3', 'arrived_pickup');
select courier_advance(:'d3', 'picked_up');
select courier_advance(:'d3', 'arrived_dropoff');
reset role;
select issue_delivery_code(:'d3') as code \gset
select pg_temp.ok((select code_hash from delivery_verification_codes where delivery_id = :'d3') <> :'code', 'código guardado apenas como hash');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
select pg_temp.ok((select count(*) from delivery_verification_codes) = 0, 'motoboy não consegue ler o código (RLS)');
select pg_temp.ok(confirm_delivery_with_code(:'d3', case when :'code' = '0000' then '0001' else '0000' end) = false, 'código errado é recusado');
select pg_temp.ok(confirm_delivery_with_code(:'d3', :'code') = true, 'código correto conclui a entrega');
reset role;

-- ===== Sem motoboy → no_courier e nova busca
update couriers set is_online = false;
select pg_temp.new_delivery('pay_4') as d4 \gset
select apply_payment_event('pay_4', 'confirmed');
update deliveries set search_started_at = now() - interval '5 minutes' where id = :'d4';
select dispatch_tick();
select pg_temp.ok((select status from deliveries where id = :'d4') = 'no_courier', 'sem aceite → "nenhum entregador disponível"');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false);
set role authenticated;
select merchant_retry_search(:'d4');
reset role;
select pg_temp.ok((select status from deliveries where id = :'d4') = 'searching' and (select search_round from deliveries where id = :'d4') = 2, 'lojista busca novamente sem nova cobrança');

-- ===== Pagamento recusado
select pg_temp.new_delivery('pay_5') as d5 \gset
select apply_payment_event('pay_5', 'failed', null, 'Cartão recusado');
select pg_temp.ok((select status from deliveries where id = :'d5') = 'payment_failed', 'falha de pagamento não inicia busca');

-- Raio progressivo
select pg_temp.ok(dispatch_radius_m(0) = 2000 and dispatch_radius_m(15) = 4000 and dispatch_radius_m(30) = 6000 and dispatch_radius_m(60) = 10000, 'raio progressivo 2/4/6/10 km');

\echo '✔ flow_test concluído'
