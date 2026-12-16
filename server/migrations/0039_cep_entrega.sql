-- CEP de entrega do pedido integrado (vem do cupom/cadastro do cliente
-- pela ponte MySQL) e da entrega criada a partir dele.
alter table public.integrated_orders add column if not exists dropoff_zip_code text;
alter table public.deliveries add column if not exists dropoff_zip_code text;
