-- Fachada da loja + "o que a loja vende" (pedido do Zill, 2026-12-16):
-- o Admin vê a foto da fachada e o que a loja vende antes dos documentos,
-- na aprovação. Lojas já aprovadas/legacy NÃO são derrubadas: a fachada só
-- é exigida em novas análises (envio de documentos) e o texto pode ser
-- preenchido depois, no perfil.
alter table public.merchants add column what_sells text;

-- Fachada entra como 5º arquivo dos documentos da loja (bucket privado
-- merchant-documents, mesma privacidade dos demais documentos).
alter table public.merchant_documents drop constraint merchant_documents_doc_type_check;
alter table public.merchant_documents add constraint merchant_documents_doc_type_check
  check (doc_type in ('registration','cnpj','address','identity','storefront'));

-- Cadastro novo já grava o que a loja vende (provision_user de 0002 +
-- what_sells; restante idêntico).
create or replace function public.provision_user(p_user_id uuid, p_metadata jsonb) returns void
language plpgsql set search_path = public as $$
declare
  m jsonb := coalesce(p_metadata, '{}'::jsonb);
  v_role public.user_role;
  v_terms text;
  v_email text;
begin
  if m->>'role' not in ('merchant', 'courier') then
    raise exception 'invalid_role';
  end if;
  v_role := (m->>'role')::public.user_role;
  select email into v_email from public.users where id = p_user_id;
  if v_email is null then raise exception 'user_not_found'; end if;
  insert into public.profiles(id, role, full_name, cpf, phone, email, birth_date)
  values (p_user_id, v_role, trim(m->>'full_name'), nullif(m->>'cpf', ''), nullif(m->>'phone', ''), v_email,
          nullif(m->>'birth_date', '')::date);
  if v_role = 'merchant' then
    insert into public.merchants(id, trade_name, legal_name, cnpj, segment, business_phone, what_sells)
    values (p_user_id, coalesce(nullif(trim(m->>'trade_name'), ''), trim(m->>'full_name')), nullif(trim(m->>'legal_name'), ''),
            nullif(m->>'cnpj', ''), nullif(m->>'segment', ''), nullif(m->>'business_phone', ''),
            nullif(trim(m->>'what_sells'), ''));
    -- endereço de coleta informado no cadastro (ajustado no mapa)
    if m ? 'address' and (m->'address'->>'lat') is not null then
      insert into public.merchant_addresses(merchant_id, cep, street, number, district, city, state, complement, reference, lat, lng, is_default)
      values (p_user_id, regexp_replace(m->'address'->>'cep', '\D', '', 'g'), m->'address'->>'street', m->'address'->>'number',
              m->'address'->>'district', m->'address'->>'city', upper(m->'address'->>'state'),
              nullif(m->'address'->>'complement', ''), nullif(m->'address'->>'reference', ''),
              (m->'address'->>'lat')::float8, (m->'address'->>'lng')::float8, true);
      update public.merchants set onboarding_completed = true where id = p_user_id;
    end if;
  else
    insert into public.couriers(id) values (p_user_id);
    insert into public.wallets(courier_id) values (p_user_id);
  end if;
  v_terms := m->>'terms_version';
  if v_terms is not null then
    insert into public.terms_acceptances(user_id, document, version, user_agent) values
      (p_user_id, 'terms', v_terms, m->>'user_agent'), (p_user_id, 'privacy', v_terms, m->>'user_agent');
  end if;
end $$;
