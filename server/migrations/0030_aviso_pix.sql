-- Aviso do Admin para motoboys + Pix de repasse (2026-12-15).
-- admin_broadcast ganha destino interno (link) e seleção de motoboys;
-- público "couriers" passa a ser só motoboys APROVADOS (antes: qualquer
-- perfil courier, inclusive cadastro incompleto/reprovado).
drop function if exists public.admin_broadcast(text, text, text);

create or replace function public.admin_broadcast(
  p_audience text, p_title text, p_body text,
  p_link text default null, p_courier_ids uuid[] default null
) returns int
language plpgsql set search_path = public as $$
declare v_n int;
begin
  perform public.require_admin('broadcast');
  if p_audience not in ('merchants', 'couriers', 'all') then raise exception 'invalid_audience'; end if;
  if char_length(coalesce(p_title, '')) < 3 or char_length(coalesce(p_body, '')) < 3 then raise exception 'message_required'; end if;
  -- Destino só interno do app (nunca URL externa vinda do aviso).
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
                       'link', p_link, 'selected', coalesce(array_length(p_courier_ids, 1), 0)));
  return v_n;
end $$;
