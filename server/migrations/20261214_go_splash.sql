create table public.go_splash (
  singleton boolean primary key default true check (singleton),
  images jsonb not null,
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
