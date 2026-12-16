-- Modelos de aviso do Admin (2026-12-15): admin_broadcast registra o
-- modelo usado na auditoria. A trava de público (modelo de motoboy nunca
-- para lojista e vice-versa) é validada no servidor antes da chamada.
create or replace function public.admin_broadcast(
  p_audience text, p_title text, p_body text,
  p_link text default null, p_courier_ids uuid[] default null,
  p_template text default null
) returns int
language plpgsql set search_path = public as $$
declare v_n int;
begin
  perform public.require_admin('broadcast');
  if p_audience not in ('merchants', 'couriers', 'all') then raise exception 'invalid_audience'; end if;
  if char_length(coalesce(p_title, '')) < 3 or char_length(coalesce(p_body, '')) < 3 then raise exception 'message_required'; end if;
  if p_link is not null and p_link !~ '^/(entregador|lojista)(/|\?|$)' then raise exception 'invalid_link'; end if;
  insert into public.notifications(user_id, type, title, body, data)
  select p.id, 'broadcast', left(p_title, 80), left(p_body, 500),
         case when p_link is null then '{}'::jsonb else jsonb_build_object('link', p_link) end
  from public.profiles p
  left join public.couriers c on c.id = p.id
  where p.deleted_at is null and p.blocked_at is null
    and (
      (p_audience = 'merchants' and p.role = 'merchant')
      or (p_audience in ('couriers', 'all') and p.role = 'courier'
          and c.approval_status = 'approved'
          and (p_courier_ids is null or p.id = any(p_courier_ids)))
      or (p_audience = 'all' and p.role = 'merchant')
    );
  get diagnostics v_n = row_count;
  perform public.audit('admin.broadcast', 'notifications', null,
    jsonb_build_object('audience', p_audience, 'title', p_title, 'recipients', v_n,
                       'link', p_link, 'template', p_template,
                       'selected', coalesce(array_length(p_courier_ids, 1), 0)));
  return v_n;
end $$;
