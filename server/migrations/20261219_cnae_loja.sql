-- CNAE da loja (2026-12-16): CNPJ com CNAE principal de entregador não
-- cadastra loja (bloqueio no servidor, consulta BrasilAPI). Aqui só guarda
-- o resultado da consulta pro Admin conferir na aprovação:
-- cnae_status: 'ok' | 'flagged' (secundário de entregador) | 'unknown'
-- (consulta falhou; conferir manualmente). Lojas existentes não mudam.
alter table public.merchants add column cnae_primary text;
alter table public.merchants add column cnae_primary_desc text;
alter table public.merchants add column cnae_secondary jsonb;
alter table public.merchants add column cnae_status text;
alter table public.merchants add column cnae_checked_at timestamptz;
