-- Solicitação de alteração de Pix visível pro dono: fila no Admin,
-- chave atual/nova registradas (exibição sempre mascarada), decisão
-- aprovar/rejeitar com nota. Status 'resolved' antigo = aprovada/aplicada.
alter table public.pix_change_requests
  add column if not exists current_key text,
  add column if not exists requested_key text,
  add column if not exists requested_holder text,
  add column if not exists resolution_note text;

alter table public.pix_change_requests
  drop constraint if exists pix_change_requests_status_check;
alter table public.pix_change_requests
  add constraint pix_change_requests_status_check
  check (status in ('pending', 'resolved', 'rejected'));

create index if not exists pix_change_requests_status_idx
  on public.pix_change_requests (status, created_at desc);
