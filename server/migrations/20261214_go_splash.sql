create table public.go_splash (
  singleton boolean primary key default true check (singleton),
  images jsonb not null,
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
alter table public.files drop constraint if exists files_bucket_check;
alter table public.files add constraint files_bucket_check check (bucket in ('avatars','merchant-logos','courier-documents','delivery-proofs','banners','splash'));
