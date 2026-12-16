-- Comunidade separada por papel + avaliações (pedido do dono 2026-12-16).
--
-- Comunidade: mural de ideias/sugestões EXCLUSIVO por papel — lojista só
-- vê lojista, motoboy só vê motoboy. A trava é do servidor (audience vem
-- do papel do token, nunca do cliente); Admin modera as duas.
-- Avaliar o app/empresa: uma avaliação editável por usuário (estrelas +
-- comentário), visível só para o Admin (aba Avaliações).
-- Avaliação mútua pós-entrega: lojista avalia motoboy e motoboy avalia
-- lojista, só entre as partes da entrega concluída/devolvida. O avaliado
-- vê apenas a própria média/contagem (sem quem avaliou nem comentários)
-- para não virar retaliação; o Admin vê tudo.
set search_path = public;

create table if not exists public.community_posts (
  id uuid primary key default gen_random_uuid(),
  audience text not null check (audience in ('merchant', 'courier')),
  author_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 120),
  body text not null check (char_length(body) between 3 and 2000),
  hidden_at timestamptz,
  hidden_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists community_posts_audience_idx
  on public.community_posts (audience, created_at desc) where hidden_at is null;

create table if not exists public.community_post_likes (
  post_id uuid not null references public.community_posts(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

create table if not exists public.community_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.community_posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  -- Resposta oficial da equipe GO (só Admin cria com is_go).
  is_go boolean not null default false,
  hidden_at timestamptz,
  hidden_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists community_comments_post_idx
  on public.community_comments (post_id, created_at) where hidden_at is null;

-- Uma avaliação do app por usuário, editável (upsert mantém a última).
create table if not exists public.app_ratings (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  role text not null check (role in ('merchant', 'courier')),
  stars int not null check (stars between 1 and 5),
  comment text check (comment is null or char_length(comment) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Avaliação mútua: uma por entrega e por avaliador, editável.
create table if not exists public.delivery_ratings (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  rater_id uuid not null references public.profiles(id) on delete cascade,
  ratee_id uuid not null references public.profiles(id) on delete cascade,
  rater_role text not null check (rater_role in ('merchant', 'courier')),
  stars int not null check (stars between 1 and 5),
  comment text check (comment is null or char_length(comment) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (delivery_id, rater_id),
  check (rater_id <> ratee_id)
);
create index if not exists delivery_ratings_ratee_idx
  on public.delivery_ratings (ratee_id, created_at desc);
