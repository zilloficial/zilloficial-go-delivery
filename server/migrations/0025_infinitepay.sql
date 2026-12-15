-- =====================================================================
-- InfinitePay (Checkout Integrado) — recebimento da recarga do lojista
-- e da mensalidade do entregador (etapa A).
--
-- - Toggles do Admin na config versionada de monetização (geral, recargas
--   e assinatura), padrão ligado. Desligado = não gera link novo; link já
--   gerado paga e o webhook credita normalmente.
-- - Colunas do checkout/confirmação em merchant_recharges e
--   subscription_payments: URL do link guardada antes de responder ao
--   front (a API não consulta link por order_nsu), validade, método real
--   de captura (pix/credit_card), valor efetivamente pago (pode ser
--   maior que o original no parcelado com taxa repassada) e os ids do
--   provedor (transaction_nsu/invoice_slug).
-- - Idempotência: transaction_nsu único por tabela onde não nulo — a
--   mesma transação não credita duas cobranças do mesmo tipo. A trava
--   entre tipos (recarga x assinatura) é conferida na confirmação.
-- Handle/API Key NÃO ficam no banco: só no ambiente do servidor.
-- =====================================================================
set search_path = public;

alter table public.monetization_config
  add column if not exists infinitepay_enabled boolean not null default true,
  add column if not exists infinitepay_recharges_enabled boolean not null default true,
  add column if not exists infinitepay_subscription_enabled boolean not null default true;

alter table public.merchant_recharges
  add column if not exists checkout_url text,
  add column if not exists expires_at timestamptz,
  add column if not exists capture_method text,
  add column if not exists paid_amount_cents bigint
    check (paid_amount_cents is null or paid_amount_cents >= 0),
  add column if not exists provider_transaction_nsu text,
  add column if not exists provider_invoice_slug text;

alter table public.subscription_payments
  add column if not exists checkout_url text,
  add column if not exists expires_at timestamptz,
  add column if not exists capture_method text,
  add column if not exists paid_amount_cents bigint
    check (paid_amount_cents is null or paid_amount_cents >= 0),
  add column if not exists provider_transaction_nsu text,
  add column if not exists provider_invoice_slug text;

create unique index if not exists merchant_recharges_provider_txn_uniq
  on public.merchant_recharges(provider_transaction_nsu)
  where provider_transaction_nsu is not null;
create unique index if not exists subscription_payments_provider_txn_uniq
  on public.subscription_payments(provider_transaction_nsu)
  where provider_transaction_nsu is not null;

comment on column public.merchant_recharges.checkout_url is
  'Link de pagamento InfinitePay (order_nsu = id da recarga); guardado na criação.';
comment on column public.merchant_recharges.paid_amount_cents is
  'Valor efetivamente pago; pode superar total_cents (taxa do cartão repassada).';
comment on column public.subscription_payments.checkout_url is
  'Link de pagamento InfinitePay (order_nsu = id da cobrança); guardado na criação.';
comment on column public.subscription_payments.paid_amount_cents is
  'Valor efetivamente pago; pode superar amount_cents (taxa do cartão repassada).';
