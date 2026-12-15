-- Chave Pix do motoboy: obrigatoriamente o CPF do cadastro, titular = nome do
-- cadastro. Motoboy aprovado não edita sozinho: solicita, Super Admin altera.
create table if not exists public.pix_change_requests (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid not null references public.profiles(id),
  message text not null check (char_length(message) between 3 and 500),
  status text not null default 'pending' check (status in ('pending','resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles(id)
);
create index if not exists pix_change_requests_courier_idx
  on public.pix_change_requests (courier_id, status, created_at desc);
