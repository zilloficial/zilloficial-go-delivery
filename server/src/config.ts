import path from 'node:path';

/** Variável de ambiente não-vazia, ou undefined (espelha env() das Edge Functions). */
export function env(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== '' ? v.trim() : undefined;
}

function required(name: string): string {
  const v = env(name);
  if (!v) throw new Error(`Variável de ambiente obrigatória ausente: ${name} (ver server/.env.example)`);
  return v;
}

export const config = {
  port: Number(env('PORT') ?? 3000),
  host: env('HOST') ?? '0.0.0.0',
  databaseUrl: required('DATABASE_URL'),
  databasePoolMax: Number(env('DATABASE_POOL_MAX') ?? 10),
  jwtSecret: required('JWT_SECRET'),
  allowedOrigins: (env('APP_ALLOWED_ORIGINS') ?? '*').split(',').map((s) => s.trim()).filter(Boolean),
  uploadDir: path.resolve(env('UPLOAD_DIR') ?? path.join(__dirname, '..', 'uploads')),
  publicBaseUrl: env('PUBLIC_BASE_URL')?.replace(/\/$/, ''),
  // TODO(SMTP): sem servidor de e-mail na v1, a conta já nasce confirmada.
  // Ao ligar SMTP, defina REQUIRE_EMAIL_CONFIRMATION=true e envie o e-mail
  // de confirmação no signup (e o link no forgot-password).
  requireEmailConfirmation: env('REQUIRE_EMAIL_CONFIRMATION') === 'true',
  publicAppUrl: (env('PUBLIC_APP_URL') ?? 'https://godelivery.shardweb.app').replace(/\/$/, ''),
  superadminEmail: env('SUPERADMIN_EMAIL') ?? '',
  superadminSetupCode: env('SUPERADMIN_SETUP_CODE') ?? '',
};

export function asaasEnvironment(): 'sandbox' | 'production' {
  return env('ASAAS_ENVIRONMENT') === 'production' ? 'production' : 'sandbox';
}

export function asaasConfigured(): boolean {
  return !!env('ASAAS_API_KEY') && !!env('ASAAS_WEBHOOK_TOKEN');
}

export function whatsappConfigured(): boolean {
  return !!env('WHATSAPP_TOKEN') && !!env('WHATSAPP_PHONE_NUMBER_ID') && !!env('WHATSAPP_CODE_TEMPLATE');
}

export function verificationConfigured(): boolean {
  return !!env('VERIFICATION_API_URL') && !!env('VERIFICATION_API_KEY') && !!env('VERIFICATION_WEBHOOK_SECRET');
}

/** Booleanos das integrações configuradas (nunca segredos) — GET /capabilities. */
export function capabilities() {
  return {
    routes: osrmConfigured() || !!env('GOOGLE_ROUTES_API_KEY'),
    payments: asaasConfigured(),
    payments_environment: asaasEnvironment(),
    payouts: asaasConfigured() && env('PAYOUTS_ENABLED') === 'true',
    push: !!env('VAPID_PUBLIC_KEY') && !!env('VAPID_PRIVATE_KEY'),
    vapid_public_key: env('VAPID_PUBLIC_KEY') ?? null,
    delivery_code: whatsappConfigured(),
    identity_verification: verificationConfigured(),
  };
}

/**
 * OSRM (motor de rotas). Padrão: servidor público do projeto, funciona já.
 * Para hospedar o próprio (osrm-backend), aponte OSRM_URL para ele — ex.:
 * OSRM_URL=https://osrm.seudominio.com.br/route/v1 — sem mudar código.
 * OSRM_URL=off desliga e volta para Google (se houver chave) ou estimativa.
 */
export function osrmUrl(): string | undefined {
  const v = env('OSRM_URL');
  if (v && v.toLowerCase() === 'off') return undefined;
  return (v ?? 'https://router.project-osrm.org/route/v1').replace(/\/$/, '');
}
export function osrmProfile(): string {
  return env('OSRM_PROFILE') ?? 'driving';
}
export function osrmConfigured(): boolean {
  return !!osrmUrl();
}
