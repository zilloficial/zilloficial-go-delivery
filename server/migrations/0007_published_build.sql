-- =====================================================================
-- GO Delivery — Detecção automática de atualização por build.
-- Guarda o identificador do build publicado (hash de conteúdo do front)
-- para o botão "Atualizar" aparecer sozinho a cada deploy novo, sem
-- ninguém precisar subir o número da versão no código.
-- =====================================================================
set search_path = public;

alter table public.app_releases
  add column if not exists published_build_id text,
  add column if not exists preview_build_id text;
