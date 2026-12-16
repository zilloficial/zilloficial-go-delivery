-- 2FA TOTP + trava progressiva de login (pedido do dono 2026-12-16:
-- "quebre a senha em diversos fatores", nada sensível exposto).
-- Segredo TOTP só cifrado (AES-256-GCM no servidor); códigos de
-- recuperação só como SHA-256; falhas de login sem senha/IP em claro
-- além do necessário para a trava (e-mail normalizado + IP).
create table if not exists public.user_totp (
  user_id uuid primary key references public.users(id) on delete cascade,
  secret_enc text,
  pending_secret_enc text,
  enabled_at timestamptz,
  last_used_step bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists user_recovery_codes_user_idx
  on public.user_recovery_codes(user_id) where used_at is null;

create table if not exists public.auth_failures (
  id bigint generated always as identity primary key,
  email text not null,
  ip text not null,
  failed_at timestamptz not null default now()
);
create index if not exists auth_failures_email_idx
  on public.auth_failures(email, failed_at desc);
create index if not exists auth_failures_ip_idx
  on public.auth_failures(ip, failed_at desc);

-- Listagem da auditoria ordena por data; sem índice vira scan crescente.
create index if not exists audit_logs_created_idx
  on public.audit_logs(created_at desc);
