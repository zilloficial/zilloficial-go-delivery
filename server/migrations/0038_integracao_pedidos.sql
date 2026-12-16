-- Integração com sistemas de pedidos do lojista (base genérica, sem
-- fornecedor específico): chave de API por lojista (guardada com hash,
-- mostrada uma vez), pedidos recebidos pré-preenchidos aguardando o
-- lojista chamar o entregador (ou chamada automática se ele ativar),
-- importação de NF-e/NFC-e por XML/chave que o lojista já tem (sem
-- consulta à SEFAZ com certificado) e webhook de status assinado.
create table if not exists public.merchant_integrations (
  merchant_id uuid primary key references public.merchants(id) on delete cascade,
  key_hash text,
  key_prefix text,
  webhook_url text,
  -- Segredo do webhook: precisa ficar legível no servidor para assinar
  -- (HMAC) cada envio; nunca é devolvido pela API depois de gerado.
  webhook_secret text,
  auto_call boolean not null default false,
  key_created_at timestamptz,
  key_revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.integrated_orders (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id) on delete cascade,
  external_order_id text not null check (char_length(external_order_id) between 1 and 120),
  source text not null default 'api' check (source in ('api','nfe_xml','nfce_xml','access_key')),
  status text not null default 'waiting' check (status in ('waiting','called','discarded','failed')),
  customer_name text,
  customer_phone text check (customer_phone is null or customer_phone ~ '^\d{10,13}$'),
  dropoff_address text,
  dropoff_number text,
  dropoff_complement text,
  dropoff_district text,
  dropoff_city text,
  dropoff_state text,
  dropoff_reference text,
  dropoff_lat double precision check (dropoff_lat is null or dropoff_lat between -90 and 90),
  dropoff_lng double precision check (dropoff_lng is null or dropoff_lng between -180 and 180),
  total_cents bigint check (total_cents is null or total_cents >= 0),
  items jsonb not null default '[]'::jsonb,
  items_summary text,
  invoice_number text,
  invoice_key text check (invoice_key is null or invoice_key ~ '^\d{44}$'),
  category text not null default 'food' check (category in ('food','documents','medicine','small_parcel','other')),
  notes text,
  delivery_id uuid references public.deliveries(id) on delete set null,
  last_webhook_event text,
  call_error text,
  raw jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Idempotência: reenvio do mesmo pedido pelo sistema do lojista
  -- devolve o pedido existente, nunca duplica.
  unique (merchant_id, external_order_id)
);
create index if not exists integrated_orders_merchant_idx
  on public.integrated_orders (merchant_id, status, created_at desc);
create index if not exists integrated_orders_delivery_idx
  on public.integrated_orders (delivery_id) where delivery_id is not null;

create table if not exists public.integration_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references public.merchants(id) on delete cascade,
  integrated_order_id uuid not null references public.integrated_orders(id) on delete cascade,
  delivery_id uuid references public.deliveries(id) on delete set null,
  event text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (integrated_order_id, event)
);
create index if not exists integration_webhook_pending_idx
  on public.integration_webhook_deliveries (status, next_attempt_at)
  where status = 'pending';
