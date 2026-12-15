-- =====================================================================
-- GO Delivery — Sessão revogável + convite de equipe protegido.
--
-- 1) users.session_version: vai no access token (claim sv) e é conferido
--    em loadUser a cada requisição. Trocar a senha (reset/setup) incrementa
--    a versão, então access tokens emitidos antes morrem na hora — antes
--    só o refresh era revogado e o access valia até o TTL de 1 h.
-- 2) admin_renew_invite/admin_revoke_invite: renovar devolve um link novo
--    a quem renova. Sem esta trava, um membro com permissão 'team' (não
--    superadmin) renovava um convite pendente de superadmin (ou com
--    'team') e aceitava ele mesmo — escalação que admin_create_invite já
--    proibia na criação. Mesma regra nos dois lados.
-- =====================================================================
set search_path = public;

alter table public.users add column if not exists session_version int not null default 0;

create or replace function public.admin_renew_invite(p_invite uuid, p_token_hash text) returns void
language plpgsql set search_path = public as $$
declare v_inv public.admin_invites;
begin
  perform public.require_admin('team');
  select * into v_inv from public.admin_invites where id = p_invite and accepted_at is null for update;
  if not found then raise exception 'invite_not_found'; end if;
  if (v_inv.is_superadmin or 'team' = any(v_inv.permissions)) and not public.is_superadmin() then
    raise exception 'forbidden_permission: superadmin';
  end if;
  update public.admin_invites set token_hash = p_token_hash, expires_at = now() + interval '7 days'
  where id = p_invite;
  perform public.audit('admin.renew_invite', 'admin_invites', p_invite::text);
end $$;

create or replace function public.admin_revoke_invite(p_invite uuid) returns void
language plpgsql set search_path = public as $$
declare v_inv public.admin_invites;
begin
  perform public.require_admin('team');
  select * into v_inv from public.admin_invites where id = p_invite and accepted_at is null for update;
  if found and (v_inv.is_superadmin or 'team' = any(v_inv.permissions)) and not public.is_superadmin() then
    raise exception 'forbidden_permission: superadmin';
  end if;
  delete from public.admin_invites where id = p_invite and accepted_at is null;
  perform public.audit('admin.revoke_invite', 'admin_invites', p_invite::text);
end $$;
