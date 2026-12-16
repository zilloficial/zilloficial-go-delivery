-- Canal de suporte com chat ao vivo dentro do app (pedido do dono
-- 2026-12-16): lojista e motoboy falam direto com a plataforma; quem
-- atende é o plantonista cadastrado pelo super admin (permissão
-- 'support' da equipe, reaproveitando admin_members/convites).
-- Uma conversa aberta por usuário; encerrada vira histórico e a próxima
-- mensagem abre uma nova. Privacidade é na API: conversa só do dono e
-- de quem tem a permissão de suporte.
set search_path = public;

-- Permissão nova da equipe: plantão de suporte.
create or replace function public.admin_permission_list() returns text[]
language sql immutable as $$
  select array['dashboard','couriers','merchants','deliveries','finance','pricing','broadcast','settings','audit','team','releases','support'];
$$;

create table public.support_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  user_role text not null check (user_role in ('merchant', 'courier')),
  status text not null default 'waiting' check (status in ('waiting', 'active', 'closed')),
  assigned_to uuid references public.profiles(id),
  last_message_at timestamptz not null default now(),
  user_last_read_at timestamptz,
  support_last_read_at timestamptz,
  closed_at timestamptz,
  closed_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'closed') = (closed_at is not null))
);
-- Uma conversa aberta por usuário (a fila é por pessoa, não por assunto).
create unique index support_conversations_one_open
  on public.support_conversations (user_id) where status <> 'closed';
create index support_conversations_queue_idx
  on public.support_conversations (status, last_message_at desc);
create trigger support_conversations_touch before update on public.support_conversations
  for each row execute function public.touch_updated_at();

create table public.support_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.support_conversations(id) on delete cascade,
  sender_id uuid references public.profiles(id),
  sender_kind text not null check (sender_kind in ('user', 'support', 'system')),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index support_messages_conversation_idx
  on public.support_messages (conversation_id, created_at, id);

-- Tempo real: mensagem nova emite no canal go_events (a API traduz para
-- SSE só para o dono da conversa e para quem tem permissão de suporte;
-- payload mínimo, sem o texto da mensagem).
create or replace function public.notify_support_message() returns trigger
language plpgsql set search_path = public as $$
declare v_user uuid; v_status text;
begin
  select user_id, status into v_user, v_status
    from public.support_conversations where id = new.conversation_id;
  perform pg_notify('go_events', jsonb_build_object(
    'table', 'support_messages',
    'op', tg_op,
    'id', new.conversation_id,
    'user_id', v_user,
    'status', v_status,
    'type', new.sender_kind
  )::text);
  return new;
end $$;
create trigger support_messages_notify after insert on public.support_messages
  for each row execute function public.notify_support_message();

-- Horário de suporte configurável no Admin (America/Cuiaba). Fora dele a
-- conversa entra na fila com aviso honesto, sem prometer resposta imediata.
insert into public.app_settings(key, value) values
  ('support_hours', '{"enabled":true,"days":[1,2,3,4,5,6],"start":"08:00","end":"18:00"}'::jsonb)
on conflict (key) do nothing;
