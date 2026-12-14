#!/usr/bin/env bash
# Dois motoboys aceitam a MESMA entrega ao mesmo tempo, em conexões separadas.
# Esperado: exatamente um aceite; o outro recebe erro.
set -uo pipefail
PORT="$1"
export PGOPTIONS="-c search_path=public,extensions"
PSQL="psql -h /tmp -p $PORT -U postgres -d go_test -qtA"
C1=00000000-0000-0000-0000-0000000000c1
C2=00000000-0000-0000-0000-0000000000c2

$PSQL <<'SQL' >/dev/null
update couriers set is_online = true;
update courier_locations set recorded_at = now();
-- libera os motoboys de entregas ativas anteriores
update deliveries set status = 'delivered' where status in ('courier_assigned','arrived_pickup','picked_up','arrived_dropoff');
update delivery_offers set status = 'expired' where status = 'pending';
SQL

for round in 1 2 3 4 5; do
  D=$($PSQL -c "
    with ps as (select * from pricing_settings where active),
    q as (insert into delivery_quotes(merchant_id, pickup_location, dropoff_location, distance_m, duration_s, pricing_settings_id, pricing_snapshot, total_cents, platform_fee_cents, courier_payout_cents)
      select '00000000-0000-0000-0000-0000000000a1', st_setsrid(st_makepoint(-55.7110,-12.5450),4326)::geography, st_setsrid(st_makepoint(-55.73,-12.58),4326)::geography, 3000, 400, ps.id, to_jsonb(ps), 1000, 150, 850 from ps returning *)
    insert into deliveries(merchant_id, quote_id, pickup_name, pickup_address, pickup_location, recipient_name, recipient_phone, dropoff_address, dropoff_number, dropoff_district, dropoff_location, package_category, package_size, distance_m, duration_s, price_total_cents, platform_fee_cents, courier_payout_cents, pricing_snapshot, payment_method, status, search_round, search_started_at)
    select merchant_id, id, 'Padaria Teste', 'Av. Blumenau, 100', pickup_location, 'Cliente', '65988887777', 'Rua X', '1', 'Centro', dropoff_location, 'food', 'small', distance_m, duration_s, total_cents, platform_fee_cents, courier_payout_cents, pricing_snapshot, 'pix', 'searching', 1, now() from q returning id;" | head -1)
  $PSQL -c "select dispatch_delivery('$D');" >/dev/null
  O1=$($PSQL -c "select id from delivery_offers where delivery_id='$D' and courier_id='$C1'")
  O2=$($PSQL -c "select id from delivery_offers where delivery_id='$D' and courier_id='$C2'")
  if [ -z "$O1" ] || [ -z "$O2" ]; then echo "FALHOU: ofertas não criadas na rodada $round"; exit 1; fi

  accept() { # $1 courier  $2 offer
    $PSQL -c "begin; select set_config('request.jwt.claim.sub','$1',true); set local role authenticated; select pg_sleep(0.3); select accept_delivery_offer('$2'); commit;" 2>&1
  }
  accept "$C1" "$O1" > /tmp/acc1 & P1=$!
  accept "$C2" "$O2" > /tmp/acc2 & P2=$!
  wait $P1 $P2
  WINNERS=$($PSQL -c "select count(*) from delivery_offers where delivery_id='$D' and status='accepted'")
  ASSIGNED=$($PSQL -c "select count(*) from deliveries where id='$D' and courier_id is not null")
  ERRS=$(cat /tmp/acc1 /tmp/acc2 | grep -c -E 'already_taken|offer_expired' || true)
  if [ "$WINNERS" != "1" ] || [ "$ASSIGNED" != "1" ] || [ "$ERRS" != "1" ]; then
    echo "FALHOU rodada $round: aceitos=$WINNERS atribuída=$ASSIGNED erros=$ERRS"; cat /tmp/acc1 /tmp/acc2; exit 1
  fi
  echo "ok - rodada $round: um único aceite, o outro motoboy recebeu recusa"
  $PSQL -c "update deliveries set status='delivered' where id='$D';" >/dev/null
done
