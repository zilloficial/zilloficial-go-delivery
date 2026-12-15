alter table public.app_releases add column previous_version text, add column previous_notes text, add column previous_build_id text;
alter table public.couriers add column previous_approval public.approval_status;
alter table public.courier_documents add column new_review boolean not null default false;
alter table public.files drop constraint files_bucket_check;
alter table public.files add constraint files_bucket_check check (bucket in ('avatars','merchant-logos','courier-documents','delivery-proofs','banners','splash','merchant-documents'));
create table public.merchant_documents (
  merchant_id uuid references public.merchants(id) on delete cascade,
  doc_type text not null check (doc_type in ('registration','cnpj','address','identity')),
  storage_path text not null unique,
  primary key (merchant_id, doc_type)
);
alter table public.merchants add column document_status text not null default 'legacy'
  check (document_status in ('legacy','pending','in_review','approved','rejected')),
  add column document_notes text;
create function public.go_documents_live() returns boolean language sql stable as $$
  select coalesce((select string_to_array(published_version,'.')::int[] >= array[1,3,0] from public.app_releases where id=1),false);
$$;
alter table public.merchants alter column document_status set default
  case when public.go_documents_live() then 'pending' else 'legacy' end;
create function public.go_reset_docs() returns trigger language plpgsql as $$
begin
  if old.document_status <> 'legacy' and old.cnpj is distinct from new.cnpj then
    new.document_status:='pending'; new.document_notes:=null;
  end if;
  return new;
end $$;
create trigger merchant_cnpj_docs before update of cnpj on public.merchants for each row execute function public.go_reset_docs();
create function public.go_address_docs() returns trigger language plpgsql as $$
begin
  if new.is_default then
    update public.merchants set document_status='pending',document_notes=null
    where id=new.merchant_id and document_status in ('approved','in_review');
  end if;
  return new;
end $$;
create trigger merchant_address_docs after insert or update on public.merchant_addresses for each row execute function public.go_address_docs();

alter table public.courier_documents alter column new_review set default public.go_documents_live();
create or replace function public.courier_has_valid_cnh(p_courier uuid) returns boolean
language sql stable set search_path=public as $$
  select coalesce((select cnh_expires_at >= (now() at time zone 'America/Cuiaba')::date
    from public.courier_documents where courier_id=p_courier and doc_type='cnh' and (new_review or not public.go_documents_live()) order by created_at desc,id desc limit 1),false);
$$;
create function public.go_check_courier_docs() returns trigger language plpgsql as $$
begin
  if new.approval_status in ('in_review','approved') and public.go_documents_live() then
    if not public.courier_has_valid_cnh(new.id) then raise exception 'cnh_expired'; end if;
    if (select count(distinct d.doc_type) from public.courier_documents d join public.files f
        on f.path=d.storage_path and f.owner_id=d.courier_id and f.bucket='courier-documents'
        where d.courier_id=new.id and d.new_review and (d.doc_type<>'selfie' or f.mime like 'image/%'))<>3
      then raise exception 'missing_documents'; end if;
    if new.approval_status='approved' and old.approval_status<>'in_review' then raise exception 'not_in_review'; end if;
  end if;
  if new.approval_status in ('approved','rejected') then new.previous_approval:=null; end if;
  return new;
end $$;
create trigger courier_review_docs before update of approval_status on public.couriers for each row execute function public.go_check_courier_docs();
alter table public.merchants add column document_revision uuid default gen_random_uuid();

create function public.go_release_change() returns trigger language plpgsql as $$
declare
  old_v int[]:=string_to_array(old.published_version,'.')::int[];
  new_v int[]:=string_to_array(new.published_version,'.')::int[];
begin
  if new_v>old_v then
    new.previous_build_id:=old.published_build_id; new.previous_version:=old.published_version; new.previous_notes:=old.published_notes;
  else
    new.previous_build_id:=null; new.previous_version:=null; new.previous_notes:=null;
  end if;
  if old_v<array[1,3,0] and new_v>=array[1,3,0] then
    update public.merchants set document_status='pending', document_notes=null;
    update public.courier_documents set new_review=false where new_review;
    update public.couriers set previous_approval=approval_status,approval_status='pending',
      approval_notes=null,verification_reference=null,is_online=false;
    update public.courier_sessions set ended_at=now() where ended_at is null;
    update public.delivery_offers set status='expired',responded_at=now() where status='pending';
  end if;
  return new;
end $$;
create trigger go_release_before before update of published_version on public.app_releases
for each row when (old.published_version is distinct from new.published_version) execute function public.go_release_change();

create function public.go_release_restore() returns trigger language plpgsql as $$
begin
  if string_to_array(old.published_version,'.')::int[]>=array[1,3,0] and not public.go_documents_live() then
    update public.merchants set document_status='legacy',document_notes=null;
    update public.couriers set approval_status=previous_approval, previous_approval=null
      where previous_approval is not null;
  end if;
  return new;
end $$;
create trigger go_release_after after update of published_version on public.app_releases
for each row execute function public.go_release_restore();
create table public.go_merchant_entry (like public.go_splash including all);
