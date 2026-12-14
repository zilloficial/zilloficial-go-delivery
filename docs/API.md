# API

Base das Edge Functions: `https://SEU-REF.supabase.co/functions/v1/<nome>`.
Chamadas autenticadas enviam `Authorization: Bearer <access_token do usuário>` e `apikey: <anon key>`.
Erros retornam `{ "error": "codigo", "message": "texto" }`.

## Edge Functions

| Função | Quem chama | Entrada | Saída |
|---|---|---|---|
| `capabilities` (GET) | app, sem login | — | booleans das integrações configuradas + chave VAPID pública |
| `login` (POST) | app, sem login | `{ email, password }` | `{ access_token, refresh_token }`. Limite: 5/min por e-mail, 20/min por IP |
| `quote-delivery` (POST) | lojista | `{ pickup:{lat,lng}, dropoff:{lat,lng} }` | `{ quote:{ id, distance_m, duration_s, route_polyline, total_cents, expires_at } }` (válida por 15 min) |
| `create-delivery` (POST) | lojista | `{ quote_id, pickup, recipient, dropoff, package, proof_method, payment_method }` | `{ delivery_id, payment }`. Repetir com a mesma cotação devolve a mesma entrega |
| `cancel-delivery` (POST) | lojista | `{ delivery_id, reason }` | `{ cancelled, refund: none\|requested\|sent }` |
| `send-delivery-code` (POST) | motoboy | `{ delivery_id }` | `{ sent, to_masked }` (o código nunca volta ao app) |
| `asaas-webhook` (POST) | Asaas | evento Asaas + header `asaas-access-token` | idempotente por `id` do evento |
| `send-push` (POST) | Database Webhook | registro de `notifications` + header `x-webhook-secret` | `{ sent }` |
| `cron-jobs?task=refunds\|payouts` (POST) | pg_cron/pg_net | header `x-cron-secret` | resumo |
| `courier-verification` (POST) | motoboy / provedor | motoboy: `{}`; provedor (`?callback=1`): `{ reference, courier_id, result, reason }` assinado em `x-signature` (HMAC-SHA256 hex do corpo) | `{ submitted }` / `{ ok }` |
| `delete-account` (POST) | usuário | `{ confirm: "EXCLUIR" }` | `{ deleted }` |

### Contrato com o provedor de verificação
A função envia `POST VERIFICATION_API_URL` com `{ courier_id, name, cpf, birth_date, documents:{cnh, vehicle_document, selfie} (URLs assinadas, 1 h), callback_url }`. O provedor devolve o resultado no `callback_url`. Para idwall/Unico/BigID, adapte o mapeamento do corpo nesta função.

## Funções SQL (RPC) expostas ao app

Todas validam `auth.uid()` e o perfil no servidor.

**Motoboy**: `courier_update_payout_info`, `courier_submit_for_review`, `courier_set_online`, `courier_update_location`, `my_pending_offers`, `accept_delivery_offer`, `reject_delivery_offer`, `courier_advance`, `confirm_delivery_with_code`, `confirm_delivery_with_photo`, `courier_release_delivery`, `courier_report_incident`, `courier_today_stats`.

**Lojista**: `available_couriers_near` (só a contagem), `merchant_default_address`, `merchant_save_default_address`, `merchant_cancel_delivery`, `merchant_retry_search`, `merchant_confirm_return`, `delivery_courier_info`.

**Ambos**: `delivery_points`, `mark_notifications_read`, `my_role`.

**Internas (service role, revogadas do app)**: `set_courier_approval`, `dispatch_delivery`, `dispatch_tick`, `start_search`, `apply_payment_event`, `settle_delivery`, `finalize_delivery`, `issue_delivery_code`, `request_refund_if_paid`, `release_matured_earnings`, `reserve_payout`, `fail_payout`, `hit_rate_limit`.

## Estados da entrega

`awaiting_payment → searching → courier_assigned → arrived_pickup → picked_up → arrived_dropoff → delivered`

Desvios: `payment_failed`, `no_courier` (nova busca sem nova cobrança), `cancelled` (até a chegada na coleta, com estorno automático), `returning → returned` (destinatário ausente ou endereço incorreto após a coleta).
Cada passo é registrado em `delivery_status_history` com data e hora reais.
