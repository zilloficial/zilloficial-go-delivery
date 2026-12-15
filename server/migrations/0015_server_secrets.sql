-- Segredos só do servidor (ex.: par de chaves VAPID do Web Push gerado
-- automaticamente na primeira subida). NUNCA expor em API, painel ou log:
-- diferente de app_settings, esta tabela não é lida por nenhuma rota.
create table if not exists public.server_secrets (
  key text primary key,
  value text not null,
  created_at timestamptz not null default now()
);
