# GO Delivery — backend próprio

API Node 20 + TypeScript + Fastify + PostgreSQL puro (sem Supabase, sem
PostGIS/pgcrypto, sem ORM). Substitui Supabase Auth/PostgREST/RLS/Storage/
Realtime/Edge Functions/pg_cron, reaproveitando a lógica de negócio das
migrations e Edge Functions originais (`../supabase/`).

## Como rodar

```bash
cd server
npm install
cp .env.example .env   # preencha DATABASE_URL e JWT_SECRET (obrigatórias)
npm run build
DATABASE_URL=... JWT_SECRET=... npm start   # ou exporte as variáveis
```

Na subida a API aplica as migrations pendentes de `migrations/` (tabela
`schema_migrations`, idempotente, com advisory lock) e inicia workers e o
listener de eventos. Não há passo manual de banco. `npm run typecheck`
valida os tipos.

> **Uploads**: os arquivos vão para `UPLOAD_DIR` (disco local). Na Shard
> Cloud, confirme que esse diretório é persistente entre deploys/restarts;
> se não for, os metadados em `files` sobrevivem mas os bytes não.

## Decisões de adaptação

| Supabase | Backend próprio |
|---|---|
| `auth.users` + trigger `handle_new_user` | tabela `users` (senha bcrypt) + `provision_user(id, metadata)` chamada no signup |
| `auth.uid()` + RLS/policies | JWT próprio (HS256, 1 h) + refresh rotativo hasheado; transação por requisição com `SET LOCAL app.user_id`; `auth_uid()`/`require_role()` nas funções SQL; autorização e whitelists de campos na API |
| PostGIS `geography(Point)`, `ST_DWithin`, KNN | pares `lat`/`lng` + `haversine_m()` em SQL (raios de dispatch 2–10 km) |
| pgcrypto `crypt()` no código de entrega | código gerado e hasheado com bcrypt no Node; SQL guarda só o hash e as regras de limite/expiração |
| Storage + URLs assinadas | tabela `files` + disco local; mesmos buckets/limites/MIME/regras de pasta; leitura por Bearer ou token curto HMAC (`POST /files/token`); `merchant-logos` público |
| Realtime | **LISTEN/NOTIFY** (triggers em `migrations/0003_events.sql`, payload mínimo de ids/status) → SSE `GET /events` por usuário; o cliente refaz a leitura pela API |
| Edge Functions | rotas REST abaixo (mesmos códigos de erro de `src/lib/errors.ts`, formato `{error, message}`) |
| pg_cron + `cron-jobs` | workers internos: `dispatch_tick` 5 s, `release_matured_earnings` 10 min, estornos 5 min (só com Asaas), repasses semanais checados de hora em hora (só com `PAYOUTS_ENABLED=true`) |
| `send-push` (Database Webhook) | o listener de `notifications` dispara Web Push (VAPID) direto |

Integrações são opcionais por variável de ambiente e reportadas em
`GET /capabilities` (só booleanos): sem `GOOGLE_ROUTES_API_KEY` a cotação usa
estimativa documentada (haversine × 1,3 de fator viário, duração a 30 km/h
médios) e `route_source: "estimate"`; sem Asaas a entrega é criada com
`payment.status = "pending"` e aguarda pagamento; sem WhatsApp o
`proof_method: "code"` é recusado na criação (como no original); sem
provedor de verificação, `POST /courier/me/verification` responde 501.

**E-mail (TODO SMTP)**: sem servidor de e-mail na v1, a conta nasce com
`email_confirmed_at` preenchido e o `forgot-password` gera o token
(hasheado, 1 h) mas não envia — só loga que gerou, nunca o token. Ao ligar
SMTP: enviar confirmação/redefinição e definir `REQUIRE_EMAIL_CONFIRMATION=true`.

## Rotas

- Público: `GET /health`, `GET /capabilities`, `GET /pricing`
- Auth: `POST /auth/signup|login|refresh|logout|forgot-password|reset-password`
  (login com rate limit 5/min por e-mail e 20/min por IP, tabela `rate_limits`)
- Conta: `GET|PATCH|DELETE /me` (exclusão LGPD com `{confirm:"EXCLUIR"}`),
  `GET /notifications`, `POST /notifications/read-all`, `POST|DELETE /push-subscriptions`
- Lojista: `GET|PATCH /merchant/me`, `PUT /merchant/me/address`,
  `GET /merchant/available-couriers?lat&lng`, `GET /merchant/payments`
- Motoboy: `GET /courier/me`, `PUT /courier/me/vehicle|payout-info`,
  `GET|POST /courier/me/documents`, `POST /courier/me/submit-for-review|verification|online|location`,
  `GET /courier/me/today-stats|earnings`, `GET /courier/offers`,
  `POST /courier/offers/:id/accept|reject`
- Entregas: `POST /deliveries/quote`, `POST|GET /deliveries`, `GET /deliveries/:id`
  (detalhe + pontos + pagamento + histórico + `courier_info` + comprovante),
  `POST /deliveries/:id/cancel|retry-search|confirm-return|advance|send-code|confirm-code|confirm-photo|release|incident`
- Webhooks: `POST /webhooks/asaas` (header `asaas-access-token`, idempotente),
  `POST /webhooks/verification` (HMAC-SHA256 em `x-signature`)
- Arquivos: `POST /uploads/:bucket` (multipart), `GET /files/:bucket/*`,
  `POST /files/token`
- Realtime: `GET /events` (SSE, Bearer) — `notification.created`,
  `delivery.updated`, `offer.created|updated`, `wallet.updated`,
  `payment.updated`, `delivery.location.updated`

## Estrutura

```
migrations/   0001_schema.sql · 0002_functions.sql · 0003_events.sql
src/          index (boot/CORS/erros) · config · db (pool/tx/migrations) ·
              auth (JWT/bcrypt/refresh) · pricing · geo (Routes/estimativa) ·
              asaas · refunds · push · events (LISTEN→SSE) · uploads · workers
src/routes/   public · auth · account · merchant · courier · deliveries ·
              webhooks · files · events
```
