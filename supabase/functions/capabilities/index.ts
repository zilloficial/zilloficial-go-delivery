// Informa ao app quais integrações estão configuradas (somente booleanos, nunca segredos)
import { env, handler, json } from '../_shared/http.ts';
import { asaasConfigured, asaasEnvironment } from '../_shared/asaas.ts';

Deno.serve(handler(async (req) => {
  return json(req, {
    routes: !!env('GOOGLE_ROUTES_API_KEY'),
    payments: asaasConfigured(),
    payments_environment: asaasEnvironment(),
    payouts: asaasConfigured() && env('PAYOUTS_ENABLED') === 'true',
    push: !!env('VAPID_PUBLIC_KEY') && !!env('VAPID_PRIVATE_KEY'),
    vapid_public_key: env('VAPID_PUBLIC_KEY') ?? null,
    delivery_code: !!env('WHATSAPP_TOKEN') && !!env('WHATSAPP_PHONE_NUMBER_ID') && !!env('WHATSAPP_CODE_TEMPLATE'),
    identity_verification: !!env('VERIFICATION_API_URL') && !!env('VERIFICATION_API_KEY'),
  });
}));
