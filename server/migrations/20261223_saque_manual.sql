-- Dois gateways (decisão do dono 2026-12-16): com a InfinitePay
-- selecionada (Woovi bloqueada), o motoboy solicita o saque no app e
-- o Admin aprova depois de mandar o Pix manual (aprovar = já pagou).
-- Taxa de R$ 1,00 do gateway também no manual (decisão do dono
-- 2026-12-16 19:43): desconta em todo saque, qualquer gateway.
-- amount_cents = bruto debitado; fee_cents = taxa; Pix = bruto - taxa.
-- A solicitação reserva o valor (não entra em outra solicitação nem
-- no fechamento semanal) até aprovar/recusar/cancelar — um valor,
-- um caminho, mesmo trocando o gateway selecionado no meio.
set search_path = public;

create table if not exists public.manual_withdraw_requests (
  id uuid primary key default gen_random_uuid(),
  courier_id uuid not null references public.couriers(id),
  amount_cents bigint not null check (amount_cents > 0),
  fee_cents bigint not null default 100 check (fee_cents >= 0),
  status text not null default 'aguardando'
    check (status in ('aguardando', 'aprovado', 'recusado', 'cancelado')),
  pix_key_snapshot text,
  idempotency_key text not null unique,
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references public.profiles(id),
  decision_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists manual_withdraw_status_idx
  on public.manual_withdraw_requests (status, requested_at);
create index if not exists manual_withdraw_courier_idx
  on public.manual_withdraw_requests (courier_id, status, requested_at desc);

comment on table public.manual_withdraw_requests is
  'Saque manual (InfinitePay): Admin aprova apos enviar o Pix liquido (bruto - taxa do gateway).';
