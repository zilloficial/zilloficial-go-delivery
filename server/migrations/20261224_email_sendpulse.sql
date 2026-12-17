-- E-mail transacional SendPulse (2026-12-16): confirmação de e-mail no
-- cadastro. Token guardado só como hash, validade curta, uso único —
-- mesmo desenho de password_reset_tokens.
create table if not exists public.email_confirmation_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  token_hash text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists email_confirmation_tokens_user_idx
  on public.email_confirmation_tokens (user_id);
create unique index if not exists email_confirmation_tokens_hash_idx
  on public.email_confirmation_tokens (token_hash);
