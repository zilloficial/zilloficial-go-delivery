-- Saque manual zera a carteira na solicitação (decisão do dono
-- 2026-12-18): ao solicitar, o bruto sai do saldo disponível na hora
-- e fica aguardando a transferência da equipe (prazo de até 3 horas
-- exibido ao motoboy). Recusar/cancelar devolve o valor à carteira;
-- aprovar não debita de novo. wallet_debited_at marca as solicitações
-- já debitadas — as aguardando antigas (null) seguem o caminho
-- anterior: debitam só na aprovação.
set search_path = public;

alter table public.manual_withdraw_requests
  add column if not exists wallet_debited_at timestamptz;

comment on column public.manual_withdraw_requests.wallet_debited_at is
  'Quando o bruto saiu da carteira do motoboy (na solicitacao). Null = solicitacao antiga, debita na aprovacao.';
