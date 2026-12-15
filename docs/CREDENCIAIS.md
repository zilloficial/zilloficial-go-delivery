# Credenciais externas pendentes

Sem estas credenciais, cada recurso abaixo aparece **indisponível** no app. A função `capabilities` informa ao frontend o que está ativo, e nada é simulado.

| # | Serviço | Variáveis | Onde obter | O que libera |
|---|---|---|---|---|
| 1 | **Supabase** (obrigatório) | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | supabase.com → Project Settings → API | Todo o app (login, banco, realtime) |
| 2 | **Mapas (navegador)** | nenhuma (opcional: `VITE_OSRM_URL`, `VITE_MAP_STYLE_URL`) | MapLibre GL + OpenFreeMap/OpenStreetMap, busca via Nominatim — sem chave | Mapas, busca de endereço, marcadores, rota no mapa |
| 3 | **OSRM (servidor)** | nenhuma (opcional: `OSRM_URL`, `OSRM_PROFILE`; reserva: `GOOGLE_ROUTES_API_KEY`) | Padrão: servidor público do OSRM. Próprio: osrm-backend com extrato OSM da região, apontar `OSRM_URL` | Cotação com distância/tempo/geometria reais pelas ruas |
| 4 | **Asaas** | `ASAAS_ENVIRONMENT`, `ASAAS_API_KEY`, `ASAAS_WEBHOOK_TOKEN` | asaas.com → Integrações → Chave de API. Configure o webhook para `https://SEU-PROJETO.supabase.co/functions/v1/asaas-webhook` com o mesmo token (32+ caracteres), eventos de Cobrança e Transferência | Pagamento Pix/cartão, estornos |
| 5 | **Repasses Pix (Asaas)** | `PAYOUTS_ENABLED=true` | Conta Asaas aprovada para transferências; valide a regra de autorização de saques | Repasse semanal automático |
| 6 | **Web Push** | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Na pasta `server/`: `npm run vapid` e cole as 3 variáveis no app `godelivery-api` na Shard (nunca no repo/chat) | Notificações com o app fechado (nova oferta, aceite/chegada/entrega, cadastro aprovado) |
| 7 | **WhatsApp Cloud API** | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_CODE_TEMPLATE` | Meta for Developers → WhatsApp → template de **autenticação** com `{{1}}` | Código de 4 dígitos ao destinatário |
| 8 | **Verificação de identidade** | `VERIFICATION_API_URL`, `VERIFICATION_API_KEY`, `VERIFICATION_WEBHOOK_SECRET` | Provedor escolhido (idwall, Unico, BigID…) | Análise automática de documentos |
| 9 | **Tarefas agendadas** | `CRON_SECRET` | Gere uma string aleatória longa | Reprocessamento de estornos e repasses |

## Enquanto não houver provedor de verificação

A aprovação de motoboys **nunca é automática**. Sem provedor, a equipe aprova após conferir os documentos no Storage (bucket privado `courier-documents`), pelo SQL Editor do Supabase:

```sql
select public.set_courier_approval('UUID_DO_MOTOBOY', 'approved', null, 'manual', 'conferido por Fulano');
-- ou 'rejected', 'Motivo exibido ao motoboy'
```

## Alterar tarifas (sem painel administrativo)

```sql
begin;
update public.pricing_settings set active = false where active;
insert into public.pricing_settings (base_fare_cents, included_distance_m, per_km_cents, platform_fee_bps, notes)
values (850, 2000, 220, 1500, 'Reajuste jan/2027');
commit;
```
Entregas já contratadas mantêm a tarifa gravada no momento da contratação.
