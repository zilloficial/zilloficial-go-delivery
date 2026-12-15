-- 0023 criou admin_update_pricing com 8 parâmetros (defaults nos novos), mas
-- "create or replace" com assinatura diferente NÃO substitui a antiga de
-- 5 parâmetros: as duas coexistiam e chamadas com 4/5 argumentos ficavam
-- ambíguas ("function admin_update_pricing(...) is not unique"), quebrando
-- o teste de banco do CI. Remove a assinatura antiga; a nova cobre todos os
-- chamadores (defaults de tier1/tier2).
drop function if exists public.admin_update_pricing(int, int, int, int, text);

-- set_courier_approval: 's record' sem atribuição quebrava reprovação/análise
-- (record "s" is not assigned yet ao montar o texto da notificação).
-- Variável tipada nasce com campos nulos e cobre os três status.
create or replace function public.set_courier_approval(
  p_courier uuid, p_status public.approval_status, p_notes text default null,
  p_provider text default null, p_reference text default null) returns void
language plpgsql set search_path = public as $$
declare s public.courier_subscriptions; v_body text;
begin
  update public.couriers set approval_status = p_status, approval_notes = p_notes,
    approved_at = case when p_status = 'approved' then now() else null end,
    verification_provider = coalesce(p_provider, verification_provider),
    verification_reference = coalesce(p_reference, verification_reference),
    is_online = case when p_status = 'approved' then is_online else false end
  where id = p_courier;
  update public.courier_documents set status = p_status where courier_id = p_courier;
  if p_status = 'approved' then
    select * into s from public.ensure_courier_subscription(p_courier);
  end if;
  v_body := case p_status
    when 'approved' then
      case when s.trial_ends_at is not null and s.trial_ends_at > now()
        then 'Você já pode ficar online e receber entregas no seu período gratuito.'
        when s.courier_id is not null and s.status = 'awaiting_payment'
        then 'Para receber entregas, regularize sua mensalidade no aplicativo.'
        else 'Você já pode ficar online e receber entregas.' end
    when 'rejected' then coalesce(p_notes, 'Revise seus documentos e envie novamente.')
    else 'Estamos verificando seus documentos.' end;
  perform public.notify_user(p_courier, 'account_update',
    case p_status when 'approved' then 'Cadastro aprovado!'
      when 'rejected' then 'Cadastro não aprovado' else 'Cadastro em análise' end,
    v_body);
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (null, 'courier.approval', 'couriers', p_courier::text,
          jsonb_build_object('status', p_status, 'provider', p_provider));
end $$;

