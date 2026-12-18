-- =====================================================================
-- Teto de saldo negativo do lojista (regra final do Zill, 2026-12-17):
-- o negativo máximo é R$ 8,00 (uma entrega). Se o re-débito ao aprovar
-- uma justificativa de desvio levaria o disponível para além de
-- -R$ 8,00, NÃO permite negativar: nada de débito parcial até o piso
-- nem diferença absorvida pela GO. A aprovação fica bloqueada/pendente
-- (justificativa continua 'pending', entregador ainda não recebe) até
-- o lojista recarregar o suficiente para o débito inteiro caber
-- (resultado >= -R$ 8,00). Dentro do teto, debita e fica negativo;
-- enquanto estiver negativo, outro débito só entra se continuar
-- dentro do teto.
--
-- O piso vale sobre o DISPONÍVEL (saldo - reservado): o reservado de
-- outras entregas já está comprometido e a liquidação dele não muda
-- o disponível, então o saldo total também nunca cai abaixo de
-- -R$ 8,00 por esse caminho.
--
-- Recarga desconta o negativo automaticamente (soma sobre o saldo):
-- saldo -R$ 8,00 + recarga de R$ 50,00 (R$ 45,00 em créditos) abate
-- os R$ 8,00 e o saldo final é R$ 37,00 — descrição do lançamento e
-- notificação deixam o abatimento explícito (server/src/recharge.ts).
--
-- Outros caminhos que debitam a carteira (varredura):
--  - settle_delivery (débito da reserva): a reserva nasceu financiada
--    e a liquidação não muda o disponível — não fura o teto.
--  - ajuste manual do Admin (admin_debit): recusado se o saldo cairia
--    abaixo do reservado (>= 0) — nunca negativa.
--  - estorno/chargeback de recarga (refundRecharge, TS): fora do teto
--    de propósito — é dinheiro real devolvido pelo gateway; bloquear
--    premiaria chargeback. A recarga seguinte cobre o negativo.
-- =====================================================================
set search_path = public;

-- Piso do saldo disponível de créditos do lojista: -R$ 8,00.
create or replace function public.merchant_negative_floor_cents()
returns bigint language sql immutable as $$ select -800::bigint $$;

-- Decisão do suporte com teto de negativo (substitui a da 20261227):
-- aprovar entrega cancelada só debita o lojista e paga o entregador se
-- o débito inteiro couber no teto; senão devolve
-- 'pending_negative_cap' sem debitar nada e sem pagar ainda.
create or replace function public.decide_route_justification(
  p_justification uuid, p_approve boolean, p_note text default null
) returns jsonb
language plpgsql set search_path = public as $$
declare v_admin uuid := public.require_admin('support'); j record; d record;
  v_balance bigint; v_reserved bigint; v_available_after bigint;
  v_missing bigint; v_paid boolean := false; v_deferred boolean := false;
begin
  select * into j from public.route_justifications where id = p_justification for update;
  if not found then raise exception 'justification_not_found'; end if;
  if j.status <> 'pending' then raise exception 'justification_already_decided'; end if;
  select * into d from public.deliveries where id = j.delivery_id for update;

  if not p_approve then
    update public.route_justifications
       set status = 'denied', decided_by = v_admin, decided_at = now(), decision_note = p_note
     where id = p_justification;
    perform public.notify_user(d.courier_id, 'route_justification_denied', 'Justificativa não aprovada',
      'O suporte analisou sua justificativa da entrega ' || d.code || ' e não aprovou a liberação do valor. A corrida segue como está.',
      jsonb_build_object('delivery_id', d.id, 'justification_id', j.id));
    insert into public.audit_logs(actor_id, action, entity, entity_id, data)
    values (v_admin, 'support.deny_route_justification', 'route_justifications', j.id::text,
      jsonb_build_object('delivery_id', d.id, 'code', d.code, 'note', p_note));
    return jsonb_build_object('status', 'denied', 'paid', false);
  end if;

  if d.status in ('picked_up', 'arrived_dropoff') then
    update public.deliveries
       set route_deviation_since = null, route_deviation_warned_at = null,
           route_deviation_points = 0, route_deviation_max_m = 0,
           leg_started_at = now(),
           deadline_reminded_10_at = null, deadline_reminded_5_at = null
     where id = d.id;
  elsif d.status = 'cancelled' and d.cancel_kind in ('route_deviation', 'deadline') then
    if d.batch_id is not null and d.batch_settled_at is null and exists (
      select 1 from public.deliveries o where o.batch_id = d.batch_id and o.id <> d.id
        and o.status in ('courier_assigned', 'arrived_pickup', 'picked_up',
                         'arrived_dropoff', 'returning')) then
      -- Volta para o lote (soma das múltiplas): re-reserva e espera o
      -- acerto único da última entrega; teto vale no débito final.
      if d.payment_method = 'app_credits' then
        select balance_cents into v_balance from public.merchant_credit_wallets
         where merchant_id = d.merchant_id for update;
        if coalesce(v_balance, 0) < d.price_total_cents then
          raise exception 'merchant_insufficient_credits';
        end if;
        update public.delivery_credit_reservations
           set status = 'reserved', released_at = null, settled_at = null
         where delivery_id = d.id;
        if found then
          update public.merchant_credit_wallets
             set reserved_cents = reserved_cents + d.price_total_cents, updated_at = now()
           where merchant_id = d.merchant_id;
          update public.payments set status = 'confirmed', updated_at = now()
           where delivery_id = d.id and method = 'app_credits' and status = 'refunded';
        end if;
      end if;
      update public.deliveries set batch_deferred_at = now() where id = d.id;
      v_deferred := true;
    else
    -- Reverte o estorno (só créditos do app; Pix/cartão estornado não
    -- volta por aqui — suporte trata à parte), respeitando o teto.
    if d.payment_method = 'app_credits' then
      insert into public.merchant_credit_wallets(merchant_id) values (d.merchant_id)
      on conflict (merchant_id) do nothing;
      select balance_cents, reserved_cents into v_balance, v_reserved
        from public.merchant_credit_wallets
       where merchant_id = d.merchant_id for update;
      v_available_after := (v_balance - v_reserved) - d.price_total_cents;
      v_missing := greatest(0,
        public.merchant_negative_floor_cents() - v_available_after);
      if v_missing > 0 then
        -- Passaria de -R$ 8,00: não debita nada, não paga ainda e a
        -- justificativa continua pendente até o lojista recarregar o
        -- suficiente (a recarga abate o negativo automaticamente).
        perform public.notify_user_dedup(d.merchant_id,
          'route_justification_negative_cap', 'Recarregue para liberar a entrega ' || d.code,
          'O suporte comprovou o desvio justificado (blitz/acidente) na entrega ' || d.code
          || ', mas o valor da corrida só pode ser cobrado quando seu saldo couber no limite de -R$ 8,00. '
          || 'Recarregue pelo menos R$ ' || replace(to_char(v_missing / 100.0, 'FM999990.00'), '.', ',')
          || ' em créditos para liberar o pagamento ao entregador.',
          jsonb_build_object('delivery_id', d.id, 'justification_id', j.id,
                             'missing_cents', v_missing),
          'route-justification-negative-cap:' || j.id || ':' || v_missing);
        insert into public.audit_logs(actor_id, action, entity, entity_id, data)
        values (v_admin, 'support.route_justification_blocked_negative_cap',
          'route_justifications', j.id::text,
          jsonb_build_object('delivery_id', d.id, 'code', d.code,
                             'price_total_cents', d.price_total_cents,
                             'merchant_balance_cents', v_balance,
                             'merchant_reserved_cents', v_reserved,
                             'available_after_cents', v_available_after,
                             'floor_cents', public.merchant_negative_floor_cents(),
                             'missing_cents', v_missing, 'note', p_note));
        return jsonb_build_object(
          'status', 'pending_negative_cap', 'paid', false,
          'merchant_balance_cents', v_balance,
          'merchant_available_cents', v_balance - v_reserved,
          'missing_cents', v_missing,
          'floor_cents', public.merchant_negative_floor_cents());
      end if;
      v_balance := v_balance - d.price_total_cents;
      update public.merchant_credit_wallets
         set balance_cents = v_balance, updated_at = now()
       where merchant_id = d.merchant_id;
      insert into public.merchant_credit_transactions(
        merchant_id, delivery_id, kind, amount_cents, balance_after_cents, description, idempotency_key)
      values (d.merchant_id, d.id, 'delivery_debit', -d.price_total_cents, v_balance,
              'Corrida ' || d.code || ' — desvio justificado aprovado pelo suporte',
              'credit-justification:' || d.id)
      on conflict (idempotency_key) do nothing;
      if not found then raise exception 'justification_already_paid'; end if;
    end if;
    -- Credita o entregador uma única vez (mesma chave do settle normal).
    insert into public.financial_transactions(
      courier_id, delivery_id, kind, amount_cents, bucket, available_at, released_at,
      idempotency_key, description)
    values (d.courier_id, d.id, 'courier_earning', d.courier_payout_cents, 'available',
            now(), now(), 'earning:' || d.id,
            'Entrega ' || d.code || ' — desvio justificado aprovado')
    on conflict (idempotency_key) do nothing;
    if found then
      insert into public.wallets(courier_id, available_cents)
      values (d.courier_id, d.courier_payout_cents)
      on conflict (courier_id) do update
        set available_cents = public.wallets.available_cents + d.courier_payout_cents,
            updated_at = now();
      v_paid := true;
    end if;
    update public.deliveries
       set batch_deferred_at = coalesce(batch_deferred_at, now()),
           batch_settled_at = now()
     where id = d.id and batch_id is not null;
    end if;
  else
    raise exception 'justification_not_applicable';
  end if;

  update public.route_justifications
     set status = 'approved', decided_by = v_admin, decided_at = now(), decision_note = p_note
   where id = p_justification;
  perform public.log_delivery_event(d.id, 'route_justification_approved', 'system',
    'Suporte aprovou a justificativa de desvio e liberou o valor da entrega',
    jsonb_build_object('justification_id', j.id, 'paid', v_paid, 'deferred_to_batch', v_deferred));
  perform public.notify_user(d.courier_id, 'route_justification_approved', 'Justificativa aprovada',
    'O suporte aprovou sua justificativa da entrega ' || d.code || ' e liberou o valor da entrega para você.',
    jsonb_build_object('delivery_id', d.id, 'justification_id', j.id));
  perform public.notify_user(d.merchant_id, 'route_justification_approved', 'Desvio justificado aprovado',
    'O suporte comprovou o desvio justificado (blitz/acidente) na entrega ' || d.code || ' e o valor da corrida foi cobrado dos seus créditos.'
    || case when coalesce(v_balance, 0) - coalesce(v_reserved, 0) < 0
         then ' Seu saldo ficou negativo (limite de -R$ 8,00): recarregue sua carteira para voltar a chamar motoboy — a recarga desconta o negativo automaticamente.'
         else '' end,
    jsonb_build_object('delivery_id', d.id, 'justification_id', j.id,
                       'merchant_balance_cents', v_balance));
  insert into public.audit_logs(actor_id, action, entity, entity_id, data)
  values (v_admin, 'support.approve_route_justification', 'route_justifications', j.id::text,
    jsonb_build_object('delivery_id', d.id, 'code', d.code, 'paid', v_paid, 'note', p_note));
  return jsonb_build_object('status', 'approved', 'paid', v_paid, 'merchant_balance_cents', v_balance);
end $$;
