-- Saque do motoboy recusado pelo gateway (ex.: Woovi com Pix Out
-- bloqueado em 2026-12-16): o dinheiro ficou na subconta, mas os
-- créditos seguiam consumidos pela alocação e o saldo sacável
-- aparecia zerado. Libera as alocações dos saques em erro já
-- existentes; daqui pra frente o servidor libera na recusa e o
-- retry do Admin re-aloca atomicamente antes de chamar o gateway.
update public.woovi_delivery_credits c
   set amount_cents = c.amount_cents + a.amount_cents,
       status = 'creditado',
       withdrawal_id = case when c.withdrawal_id = a.withdrawal_id
                            then null else c.withdrawal_id end,
       updated_at = now()
  from public.woovi_withdrawal_allocations a
  join public.woovi_withdrawals w on w.id = a.withdrawal_id
 where a.delivery_id = c.delivery_id
   and w.kind = 'courier'
   and w.status = 'erro';

delete from public.woovi_withdrawal_allocations a
 using public.woovi_withdrawals w
 where w.id = a.withdrawal_id
   and w.kind = 'courier'
   and w.status = 'erro';
