-- Badge de atualizações: contagem de verdade.
-- published_seq sobe a cada publicação (publish, publish-next e rollback):
-- o aparelho guarda a última sequência aplicada e o badge mostra quantas
-- publicações faltam aplicar nele.
alter table public.app_releases
  add column if not exists published_seq bigint not null default 0;

-- Builds implantados que o painel do Super Admin já viu desde a última
-- publicação: o badge da aba "Versão do app" conta quantos deploys novos
-- aguardam o clique em Atualizar. Limpa a cada publicação.
create table if not exists public.app_builds_seen (
  build_id text primary key,
  first_seen_at timestamptz not null default now()
);
