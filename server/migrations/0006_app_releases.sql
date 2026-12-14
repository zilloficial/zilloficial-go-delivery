-- =====================================================================
-- GO Delivery — Publicação de versão do aplicativo.
-- O dono prepara uma versão (preview, só a equipe vê) e só libera para os
-- usuários ao clicar em "Publicar versão" no painel: a versão publicada é
-- o que GET /app-version devolve e o que dispara o aviso de atualização.
-- Também aposenta as permissões 'promotions'/'banners' (recurso removido;
-- as tabelas promotions/banners continuam no banco, sem rotas) e cria a
-- permissão 'releases' (área "Versão do app" do painel).
-- =====================================================================
set search_path = public;

-- ---------------------------------------------------------------------
-- Permissões: sai promoções/banners, entra releases
-- ---------------------------------------------------------------------
update public.admin_members
   set permissions = array_remove(array_remove(permissions, 'promotions'), 'banners')
 where 'promotions' = any(permissions) or 'banners' = any(permissions);
update public.admin_invites
   set permissions = array_remove(array_remove(permissions, 'promotions'), 'banners')
 where 'promotions' = any(permissions) or 'banners' = any(permissions);

create or replace function public.admin_permission_list() returns text[]
language sql immutable as $$
  select array['dashboard','couriers','merchants','deliveries','finance','pricing','broadcast','settings','audit','team','releases'];
$$;

-- ---------------------------------------------------------------------
-- Estado da versão (linha única, id = 1)
-- ---------------------------------------------------------------------
create table public.app_releases (
  id int primary key check (id = 1),
  published_version text not null check (published_version ~ '^\d+\.\d+\.\d+$'),
  published_notes text,
  published_by uuid references public.profiles(id),
  published_at timestamptz,
  preview_version text check (preview_version is null or preview_version ~ '^\d+\.\d+\.\d+$'),
  preview_notes text,
  preview_by uuid references public.profiles(id),
  preview_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger app_releases_touch before update on public.app_releases
  for each row execute function public.touch_updated_at();

-- Versão que já estava no ar quando o botão de publicar nasceu.
insert into public.app_releases (id, published_version, published_notes, published_at)
values (1, '1.0.0', 'Versão inicial publicada.', now())
on conflict (id) do nothing;
