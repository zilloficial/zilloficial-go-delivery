# Credenciais externas pendentes

Sem estas credenciais, cada recurso abaixo aparece **indisponível** no app. A função `capabilities` informa ao frontend o que está ativo, e nada é simulado.

| # | Serviço | Variáveis | Onde obter | O que libera |
|---|---|---|---|---|
| 1 | **Supabase** (obrigatório) | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | supabase.com → Project Settings → API | Todo o app (login, banco, realtime) |
| 2 | **Google Maps (navegador)** | `VITE_GOOGLE_MAPS_API_KEY`, `VITE_GOOGLE_MAP_ID` | Google Cloud Console: ativar *Maps JavaScript API*, *Places API (New)* e *Geocoding API*; criar um Map ID (Map Management) | Mapas, busca de endereço, marcadores |
| 3 | **Google Routes (servidor)** | `GOOGLE_ROUTES_API_KEY` | Google Cloud: ativar *Routes API*; chave restrita só a essa API | Cotação com distância real (**sem ela não há como solicitar entregas**) |
| 4 | **Asaas** | `ASAAS_ENVIRONMENT`, `ASAAS_API_KEY`, `ASAAS_WEBHOOK_TOKEN` | asaas.com → Integrações → Chave de API. Configure o webhook para `https://SEU-PROJETO.supabase.co/functions/v1/asaas-webhook` com o mesmo token (32+ caracteres), eventos de Cobrança e Transferência | Pagamento Pix/cartão, estornos |
| 5 | **Repasses Pix (Asaas)** | `PAYOUTS_ENABLED=true` | Conta Asaas aprovada para transferências; valide a regra de autorização de saques | Repasse semanal automático |
| 6 | **Web Push** | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_WEBHOOK_SECRET` | `npx web-push generate-vapid-keys` | Notificações com o app fechado |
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
