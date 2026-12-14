# Deploy

## 1. Supabase (backend)

1. Crie o projeto em supabase.com (região São Paulo).
2. Ative as extensões **postgis**, **pg_cron** e **pg_net** (Database → Extensions).
3. Aplique o banco e publique as funções:
   ```bash
   supabase link --project-ref SEU_REF
   supabase db push
   supabase functions deploy
   supabase secrets set --env-file .env.functions   # variáveis da seção EDGE FUNCTIONS do .env.example
   ```
   Ou use o workflow **Supabase deploy** do GitHub Actions com os secrets `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF` e `SUPABASE_DB_PASSWORD`.
4. **Auth → URL Configuration**: Site URL = seu domínio. Em Redirect URLs, adicione `https://SEU-DOMINIO/entrar` e `https://SEU-DOMINIO/nova-senha`. Mantenha a confirmação de e-mail ativada e configure um SMTP próprio (Auth → SMTP) para produção.
5. **Database Webhook para push**: Database → Webhooks → *notifications* → INSERT → HTTP POST para `https://SEU-REF.supabase.co/functions/v1/send-push`, com header `x-webhook-secret: <PUSH_WEBHOOK_SECRET>`.
6. **Agendamentos**: a migration já agenda `dispatch_tick` (a cada 5 s) e `release_matured_earnings` (a cada 10 min) via pg_cron. Para estornos e repasses, rode no SQL Editor:
   ```sql
   select cron.schedule('go-refunds', '*/5 * * * *', $$
     select net.http_post('https://SEU-REF.supabase.co/functions/v1/cron-jobs?task=refunds',
       headers := '{"x-cron-secret":"SEU_CRON_SECRET"}'::jsonb) $$);
   select cron.schedule('go-payouts', '0 12 * * 1', $$   -- segunda-feira 08h (Cuiabá)
     select net.http_post('https://SEU-REF.supabase.co/functions/v1/cron-jobs?task=payouts',
       headers := '{"x-cron-secret":"SEU_CRON_SECRET"}'::jsonb) $$);
   ```

## 2. Frontend

É um site estático (pasta `dist`) com rotas de SPA.

- **Vercel**: importe o repositório. O `vercel.json` já faz o rewrite das rotas. Cadastre `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_GOOGLE_MAPS_API_KEY` e `VITE_GOOGLE_MAP_ID`.
- **Netlify**: o `public/_redirects` já cuida das rotas.
- **Hostinger / Apache**: envie o conteúdo de `dist/` e use o `public/.htaccess` incluso.

Depois do deploy, adicione o domínio em `APP_ALLOWED_ORIGINS` (secret das funções) e nas restrições de referrer da chave do Google Maps.

## 3. Asaas

1. Comece em **sandbox** (`ASAAS_ENVIRONMENT=sandbox`, chave `$aact_hmlg_...`).
2. Webhook: URL `.../functions/v1/asaas-webhook`, token igual a `ASAAS_WEBHOOK_TOKEN`, eventos de cobrança (`PAYMENT_*`) e transferência (`TRANSFER_*`).
3. Valide o fluxo completo no sandbox: Pix confirmado → busca → entrega → estorno de cancelamento.
4. Para o modelo de intermediação com split/subcontas, confirme com o Asaas a modalidade da conta. A arquitetura atual concentra o recebimento na conta GO Delivery e repassa via Pix (`/transfers`); toda movimentação fica no razão `financial_transactions`.
5. Troque para `production` com a chave `$aact_prod_...` e um novo webhook.
