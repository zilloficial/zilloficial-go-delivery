-- Painel administrativo no backend próprio (tabelas antigas de promoções/banners
-- continuam no banco sem rotas; a área nova é a publicação de versão).
-- O usuário da "requisição" é definido como a API faz: set_config('app.user_id', ...).
\set ON_ERROR_STOP 1
set search_path = public;

create or replace function pg_temp.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FALHOU: %', msg; end if;
  raise notice 'ok - %', msg;
end $$;
create or replace function pg_temp.expect_error(p_sql text, p_err text) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if position(p_err in sqlerrm) > 0 then raise notice 'ok - erro esperado: %', p_err; return; end if;
    raise exception 'FALHOU: esperado erro "%" mas veio "%"', p_err, sqlerrm;
  end;
  raise exception 'FALHOU: esperado erro "%" mas não houve erro em: %', p_err, p_sql;
end $$;
create or replace function pg_temp.as_user(p uuid) returns void language sql as $$ select set_config('app.user_id', coalesce(p::text, ''), false); $$;

-- ===== Contas (como POST /auth/signup faz: users + provision_user)
insert into users(id, email, password_hash, email_confirmed_at) values
 ('00000000-0000-0000-0000-0000000000a1', 'loja@teste.dev', 'x', now()),
 ('00000000-0000-0000-0000-0000000000a2', 'outra@teste.dev', 'x', now()),
 ('00000000-0000-0000-0000-0000000000c1', 'moto1@teste.dev', 'x', now()),
 ('00000000-0000-0000-0000-0000000000c2', 'moto2@teste.dev', 'x', now()),
 ('00000000-0000-0000-0000-0000000000f1', 'super@teste.dev', 'x', now()),
 ('00000000-0000-0000-0000-0000000000f2', 'ops@teste.dev', 'x', now());
select provision_user('00000000-0000-0000-0000-0000000000a1', '{"role":"merchant","full_name":"Ana Lojista","trade_name":"Padaria Teste","address":{"cep":"78890000","street":"Av. Blumenau","number":"100","district":"Centro","city":"Sorriso","state":"MT","lat":-12.545,"lng":-55.711}}');
select provision_user('00000000-0000-0000-0000-0000000000a2', '{"role":"merchant","full_name":"Bia Outra","trade_name":"Outra Loja"}');
select provision_user('00000000-0000-0000-0000-0000000000c1', '{"role":"courier","full_name":"Caio Motoboy"}');
select provision_user('00000000-0000-0000-0000-0000000000c2', '{"role":"courier","full_name":"Davi Motoboy"}');
select pg_temp.expect_error($$select provision_user('00000000-0000-0000-0000-0000000000f1', '{"role":"admin","full_name":"Intruso"}')$$, 'invalid_role');

-- ===== Superadmin (POST /admin/setup valida SUPERADMIN_EMAIL + código e chama provision_admin)
select pg_temp.ok(not superadmin_exists(), 'antes do primeiro acesso não há superadmin');
select provision_admin('00000000-0000-0000-0000-0000000000f1', 'Super Admin', true, '{}');
select pg_temp.ok(superadmin_exists(), 'primeiro acesso cria o superadmin com acesso total');
select pg_temp.ok((select role from profiles where id = '00000000-0000-0000-0000-0000000000f1') = 'admin', 'perfil com papel admin');

-- ===== Convite e permissões
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.ok((select is_superadmin from my_admin()), 'my_admin informa superadmin');
select admin_create_invite('ops@novo.dev', 'Operador', array['couriers', 'deliveries'], false, 'hash-1') as inv \gset
select pg_temp.expect_error($$select admin_create_invite('loja@teste.dev', 'Ana', array['finance'], false, 'hash-x')$$, 'email_in_use');
select pg_temp.expect_error($$select admin_create_invite('sem@teste.dev', 'Sem Área', array[]::text[], false, 'hash-y')$$, 'invalid_permissions');
select pg_temp.expect_error($$select admin_update_member(auth_uid(), array[]::text[], false, true)$$, 'cannot_demote_self');
select admin_renew_invite(:'inv', 'hash-2');
select pg_temp.ok((select token_hash from admin_invites where id = :'inv') = 'hash-2', 'convite renovado com novo link');
select pg_temp.as_user(null);
-- aceite do convite (POST /admin/invites/accept): usa as permissões gravadas no convite
select provision_admin('00000000-0000-0000-0000-0000000000f2', full_name, is_superadmin, permissions, invited_by) from admin_invites where id = :'inv';
update admin_invites set accepted_at = now() where id = :'inv';
select pg_temp.ok((select permissions from admin_members where user_id = '00000000-0000-0000-0000-0000000000f2') = array['couriers', 'deliveries'], 'membro entra com as áreas do convite');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2');
select pg_temp.ok(has_admin_perm('couriers') and not has_admin_perm('finance'), 'operador tem só as áreas liberadas');
select pg_temp.expect_error($$select admin_update_pricing(900, 2000, 200, 1500)$$, 'forbidden_permission');
select pg_temp.expect_error($$select admin_create_invite('x@teste.dev', 'Xx Yy', array['finance'], false, 'h')$$, 'forbidden_permission');
select pg_temp.expect_error($$select admin_set_blocked('00000000-0000-0000-0000-0000000000a2', true, 'teste')$$, 'forbidden_permission');
select pg_temp.expect_error($$select admin_dashboard()$$, 'forbidden_permission');
select pg_temp.expect_error($$select admin_courier_decision('00000000-0000-0000-0000-0000000000c2', 'rejected', '')$$, 'reason_required');
select admin_courier_decision('00000000-0000-0000-0000-0000000000c2', 'rejected', 'Foto da CNH ilegível');
select pg_temp.ok((select approval_status from couriers where id = '00000000-0000-0000-0000-0000000000c2') = 'rejected', 'operador reprova motoboy com motivo');
select pg_temp.ok((select count(*) from audit_logs where action = 'admin.courier_decision' and actor_id = '00000000-0000-0000-0000-0000000000f2') = 1, 'decisão registrada na auditoria com o autor');
select admin_courier_decision('00000000-0000-0000-0000-0000000000c1', 'approved');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.expect_error($$select admin_dashboard()$$, 'forbidden_permission');
select pg_temp.ok(not has_admin_perm('dashboard'), 'lojista não tem nenhuma permissão administrativa');

-- ===== Promoções
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select admin_save_promotion('{"code":"bemvindo","title":"Primeira entrega","discount_type":"percent","discount_value":5000,"max_uses":1}'::jsonb);
select admin_save_promotion('{"code":"DESC2","title":"R$ 2 off","discount_type":"fixed","discount_value":200}'::jsonb);
select pg_temp.expect_error($$select admin_save_promotion('{"code":"DESC2","title":"dup","discount_type":"fixed","discount_value":100}'::jsonb)$$, 'promotion_code_taken');

create or replace function pg_temp.quote() returns uuid language plpgsql as $$
declare q uuid; ps record;
begin
  select * into ps from pricing_settings where active;
  insert into delivery_quotes(merchant_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, distance_m, duration_s, pricing_settings_id, pricing_snapshot, total_cents, platform_fee_cents, courier_payout_cents)
  values ('00000000-0000-0000-0000-0000000000a1', -12.545, -55.711, -12.58, -55.73, 8000, 900, ps.id, to_jsonb(ps), 2000, 300, 1700) returning id into q;
  return q;
end $$;
create or replace function pg_temp.deliver_from(q uuid) returns uuid language plpgsql as $$
declare d uuid;
begin
  insert into deliveries(merchant_id, quote_id, pickup_name, pickup_address, pickup_lat, pickup_lng, recipient_name, recipient_phone,
    dropoff_address, dropoff_number, dropoff_district, dropoff_lat, dropoff_lng, package_category, package_size, distance_m, duration_s,
    price_total_cents, platform_fee_cents, courier_payout_cents, pricing_snapshot, payment_method, promotion_id, discount_cents)
  select merchant_id, id, 'Padaria Teste', 'Av. Blumenau, 100', pickup_lat, pickup_lng, 'Cliente', '65988887777', 'Rua X', '1', 'Centro',
    dropoff_lat, dropoff_lng, 'food', 'small', distance_m, duration_s, total_cents, platform_fee_cents, courier_payout_cents, pricing_snapshot, 'pix',
    promotion_id, discount_cents
  from delivery_quotes where id = q returning id into d;
  return d;
end $$;

select pg_temp.quote() as q1 \gset
select quote_apply_promotion(:'q1', 'BEMVINDO');
select pg_temp.ok((select total_cents = 1700 and platform_fee_cents = 0 and courier_payout_cents = 1700 and discount_cents = 300 from delivery_quotes where id = :'q1'),
  '50% limitado à comissão: lojista paga R$ 17,00 e o motoboy recebe o valor cheio');
select pg_temp.deliver_from(:'q1') as pd1 \gset
select pg_temp.quote() as q2 \gset
select pg_temp.expect_error(format('select quote_apply_promotion(%L, %L)', :'q2', 'BEMVINDO'), 'promotion_exhausted');
select quote_apply_promotion(:'q2', 'desc2');
select pg_temp.ok((select total_cents = 1800 and platform_fee_cents = 100 and courier_payout_cents = 1700 from delivery_quotes where id = :'q2'), 'cupom fixo de R$ 2,00 aplicado');
select pg_temp.expect_error(format('select quote_apply_promotion(%L, %L)', :'q2', 'DESC2'), 'promotion_already_applied');
select pg_temp.expect_error(format('select quote_apply_promotion(%L, %L)', pg_temp.quote(), 'NAOEXISTE'), 'promotion_not_found');
update delivery_quotes set promotion_id = (select id from promotions where code = 'BEMVINDO'), discount_cents = 300 where id = :'q2';
select pg_temp.expect_error(format('select pg_temp.deliver_from(%L)', :'q2'), 'promotion_exhausted');

-- ===== Banners
select admin_save_banner('{"title":"Frete grátis na 1ª entrega","audience":"merchants","link_url":"/lojista?nova=1"}'::jsonb);
select admin_save_banner('{"title":"Bônus de fim de semana","audience":"couriers"}'::jsonb);
select admin_save_banner('{"title":"Conheça a GO","audience":"landing"}'::jsonb);
select admin_save_banner('{"title":"Expirado","audience":"all","starts_at":"2020-01-01","ends_at":"2020-02-01"}'::jsonb);
select pg_temp.expect_error($$select admin_save_banner('{"title":"x","audience":"all","link_url":"javascript:alert(1)"}'::jsonb)$$, 'banners_link_url_check');
select pg_temp.expect_error($$select admin_save_banner('{"title":"x","audience":"all","image_path":"nao/existe.jpg"}'::jsonb)$$, 'file_not_found');
select pg_temp.ok((select count(*) from visible_banners('merchant')) = 1, 'lojista vê só o banner ativo de lojistas');
select pg_temp.ok((select title from visible_banners('courier')) = 'Bônus de fim de semana', 'motoboy vê só o banner de motoboys');
select pg_temp.ok((select title from visible_banners('anon')) = 'Conheça a GO', 'landing vê só o banner público');

-- ===== Bloqueio, aviso, indicadores, tarifa, configurações, cancelamento
select pg_temp.expect_error($$select admin_set_blocked('00000000-0000-0000-0000-0000000000a2', true, '')$$, 'reason_required');
insert into refresh_tokens(user_id, token_hash, expires_at) values ('00000000-0000-0000-0000-0000000000a2', 'rt-a2', now() + interval '1 day');
select admin_set_blocked('00000000-0000-0000-0000-0000000000a2', true, 'Fraude em pagamentos');
select pg_temp.ok((select revoked_at is not null from refresh_tokens where token_hash = 'rt-a2'), 'bloqueio derruba as sessões abertas');
select pg_temp.expect_error($$select admin_set_blocked(auth_uid(), true, 'x')$$, 'cannot_block_self');
-- 0030: público "couriers" é só motoboy APROVADO (c1 aprovado, c2 reprovado)
select pg_temp.ok(admin_broadcast('couriers', 'Chuva forte hoje', 'Pilote com cuidado.') = 1, 'aviso enviado só ao motoboy aprovado');
select pg_temp.ok((admin_dashboard()->>'merchants_total')::int = 2 and jsonb_array_length(admin_dashboard()->'series') = 14, 'indicadores com série de 14 dias');
select admin_update_pricing(900, 2000, 250, 1500, 'reajuste');
select pg_temp.ok((select count(*) from pricing_settings where active) = 1 and (select base_fare_cents from pricing_settings where active) = 900, 'nova tarifa ativa, anterior preservada');
select pg_temp.expect_error($$select admin_update_setting('terms_version', '"x"')$$, 'invalid_setting');
select admin_update_setting('offer_ttl_s', '25');
select pg_temp.ok(setting_int('offer_ttl_s', 20) = 25, 'configuração alterada pelo painel');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
select pg_temp.expect_error($$select merchant_retry_search(gen_random_uuid())$$, 'account_blocked');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2');
select admin_cancel_delivery(:'pd1', 'Pedido duplicado');
select pg_temp.ok((select status from deliveries where id = :'pd1') = 'cancelled', 'equipe cancela entrega com motivo');
select pg_temp.ok(promotion_uses((select id from promotions where code = 'BEMVINDO')) = 0, 'entrega cancelada libera o uso do cupom');

-- ===== Publicação de versão
select pg_temp.ok((select published_version from app_releases where id = 1) = '1.0.0', 'versão publicada inicial semeada');
select pg_temp.ok('releases' = any(public.admin_permission_list())
  and not ('promotions' = any(public.admin_permission_list()))
  and not ('banners' = any(public.admin_permission_list())), 'permissões: releases entra, promoções/banners saem');
select pg_temp.expect_error($$update app_releases set preview_version = '1.1' where id = 1$$, 'app_releases_preview_version_check');

-- ===== Convite de superadmin: quem tem 'team' (sem ser super) não renova/revoga
-- (renovar devolve o link: seria aceitar o convite e virar superadmin)
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select admin_update_member('00000000-0000-0000-0000-0000000000f2', array['couriers', 'deliveries', 'team'], false, true);
select admin_create_invite('novo-super@teste.dev', 'Novo Super', array[]::text[], true, 'hash-super') as sinv \gset
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2');
select pg_temp.expect_error(format($$select admin_renew_invite(%L, 'hash-roubado')$$, :'sinv'), 'forbidden_permission');
select pg_temp.expect_error(format($$select admin_revoke_invite(%L)$$, :'sinv'), 'forbidden_permission');
select pg_temp.ok((select token_hash from admin_invites where id = :'sinv') = 'hash-super', 'convite de superadmin intacto após tentativa da equipe');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select admin_renew_invite(:'sinv', 'hash-super-2');
select pg_temp.ok((select token_hash from admin_invites where id = :'sinv') = 'hash-super-2', 'superadmin renova o próprio convite de superadmin');
select pg_temp.ok((select session_version from users where id = '00000000-0000-0000-0000-0000000000f1') = 0, 'session_version nasce em 0');

\echo '✔ admin_test concluído'
