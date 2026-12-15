alter table public.profiles add column suspended_until timestamptz, add column banned_at timestamptz;
create index pending_suspensions on public.profiles(suspended_until) where suspended_until is not null;
create table public.go_last_access (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  ip inet not null, device_hash text, seen_at timestamptz not null default now()
);
create index go_access_ip on public.go_last_access(ip);
create index go_access_device on public.go_last_access(device_hash);

create function public.go_expire_suspensions() returns void language sql as $$
  update public.profiles set suspended_until=null, blocked_at=null, blocked_reason=null
  where suspended_until<=now() and banned_at is null and deleted_at is null;
$$;
create function public.go_denied(client_ip inet, device text) returns boolean language sql stable as $$
 select exists(select 1 from public.go_last_access a join public.profiles p on p.id=a.user_id
   where (a.ip=client_ip or a.device_hash=device) and p.banned_at is not null and p.deleted_at is null);
$$;
