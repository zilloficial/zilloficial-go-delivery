begin;
do $$
declare uid uuid;
begin
  insert into public.users(email,password_hash) values ('access-test@go.invalid','x') returning id into uid;
  perform public.provision_user(uid,'{"role":"courier","full_name":"Teste GO","cpf":"12345678901"}');
  insert into public.go_last_access(user_id,ip,device_hash) values(uid,'192.0.2.1','test');
  update public.profiles set blocked_at=now(),suspended_until=now()+interval '1 hour' where id=uid;
  perform public.go_expire_suspensions();
  if not exists(select 1 from public.profiles where id=uid and blocked_at is not null) then raise exception 'early unlock'; end if;
  if public.go_denied('192.0.2.1','test') then raise exception 'suspension banned network'; end if;
  update public.profiles set suspended_until=now()-interval '1 second' where id=uid;
  perform public.go_expire_suspensions();
  if exists(select 1 from public.profiles where id=uid and blocked_at is not null) then raise exception 'late unlock'; end if;
  update public.profiles set banned_at=now(),blocked_at=now() where id=uid;
  if not public.go_denied('192.0.2.1',null) or not public.go_denied('192.0.2.2','test') or public.go_denied('192.0.2.3','other') then raise exception 'ban scope'; end if;
  update public.profiles set deleted_at=now() where id=uid;
  update public.users set deleted_at=now() where id=uid;
  if public.go_denied('192.0.2.1','test') then raise exception 'ban after deletion'; end if;
  insert into public.users(email,password_hash) values ('access-test@go.invalid','x') returning id into uid;
  perform public.provision_user(uid,'{"role":"courier","full_name":"Novo cadastro","cpf":"12345678901"}');
end $$;
rollback;
