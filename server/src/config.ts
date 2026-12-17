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

/** Trechos típicos de valor de exemplo (.env.example, tutoriais) — nunca um segredo real. */
const PLACEHOLDER_MARKERS = [
  'troque', 'change-me', 'changeme', 'placeholder', 'example', 'exemplo',
  'seu-segredo', 'seu-codigo', 'your-secret', 'your-code', 'replace-me',
  'substitua', 'defina-um', 'segredo-longo', 'codigo-longo', 'xxx', 'todo',
];

/**
 * Segredo forte ou o servidor NÃO sobe (fail-closed): placeholder do
 * .env.example ou menos de 32 caracteres é recusado na inicialização, em vez
 * de assinar JWT / liberar o primeiro acesso do superadmin com valor
 * conhecido ou fraco. A mensagem nunca inclui o valor.
 */
export function assertStrongSecret(name: string, value: string): string {
  const lower = value.toLowerCase();
  if (value.length < 32 || PLACEHOLDER_MARKERS.some((m) => lower.includes(m))
      || /^(.)\1+$/.test(value)) {
    throw new Error(
      `${name} recusado: use um segredo aleatório de pelo menos 32 caracteres `
      + '(não o placeholder do server/.env.example).');
  }
  return value;
}

function requiredSecret(name: string): string {
  return assertStrongSecret(name, required(name));
}

/** Segredo opcional: ausente = recurso desligado; presente e fraco/placeholder = não sobe. */
function optionalSecret(name: string): string {
  const v = env(name);
  return v ? assertStrongSecret(name, v) : '';
}

/**
 * Origens do CORS. Sem APP_ALLOWED_ORIGINS, fail-closed: só o app em
 * produção — nunca '*'. Para desenvolver local, liste as origens
 * explicitamente (ex.: https://godelivery.shardweb.app,http://localhost:5173).
 */
export const DEFAULT_ALLOWED_ORIGINS = ['https://godelivery.shardweb.app'];
export function parseAllowedOrigins(raw: string | undefined): string[] {
  const list = (raw ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
  return list.length ? list : [...DEFAULT_ALLOWED_ORIGINS];
}

export const config = {
  port: Number(env('PORT') ?? 3000),
  host: env('HOST') ?? '0.0.0.0',
  databaseUrl: required('DATABASE_URL'),
  databasePoolMax: Number(env('DATABASE_POOL_MAX') ?? 10),
  jwtSecret: requiredSecret('JWT_SECRET'),
  allowedOrigins: parseAllowedOrigins(env('APP_ALLOWED_ORIGINS')),
  uploadDir: path.resolve(env('UPLOAD_DIR') ?? path.join(__dirname, '..', 'uploads')),
  publicBaseUrl: env('PUBLIC_BASE_URL')?.replace(/\/$/, ''),
  // E-mail transacional via SendPulse (server/src/mail.ts). A confirmação
  // só é exigida com REQUIRE_EMAIL_CONFIRMATION=true E SMTP configurado;
  // sem credencial, a conta nasce confirmada (nunca trava sem e-mail sair).
  requireEmailConfirmation: env('REQUIRE_EMAIL_CONFIRMATION') === 'true',
  publicAppUrl: (env('PUBLIC_APP_URL') ?? 'https://godelivery.shardweb.app').replace(/\/$/, ''),
  superadminEmail: env('SUPERADMIN_EMAIL') ?? '',
  superadminSetupCode: optionalSecret('SUPERADMIN_SETUP_CODE'),
  // IA: desligada por padrão. AI_PROVIDER=simulated só em dev/teste;
  // provedor real futuro usa chave só aqui no servidor, nunca no front.
  aiProvider: env('AI_PROVIDER') ?? '',
  aiServiceToken: optionalSecret('AI_SERVICE_TOKEN'),
};

export function asaasEnvironment(): 'sandbox' | 'production' {
  return env('ASAAS_ENVIRONMENT') === 'production' ? 'production' : 'sandbox';
}

export function asaasConfigured(): boolean {
  return !!env('ASAAS_API_KEY') && !!env('ASAAS_WEBHOOK_TOKEN');
}

/**
 * InfinitePay (Checkout Integrado) — provedor de RECEBIMENTO da recarga do
 * lojista e da mensalidade do entregador. Handle + API Key só no servidor
 * (header X-Api-Key); nunca vão para o front nem para logs/respostas.
 */
export function infinitepayHandle(): string | undefined {
  return env('INFINITEPAY_HANDLE');
}

export function infinitepayConfigured(): boolean {
  return !!env('INFINITEPAY_HANDLE') && !!env('INFINITEPAY_API_KEY');
}


/**
 * Woovi (fluxo completo do dono, 2026-12-16): recebe a recarga do
 * lojista, credita 100% do frete na subconta do motoboy ao finalizar a
 * corrida e saca no fechamento semanal. A mensalidade continua na
 * InfinitePay. Desligada por padrão: só chama a Woovi com
 * WOOVI_ENABLED=true E WOOVI_APP_ID no ambiente do servidor (e o Admin
 * ainda precisa selecionar Woovi como provedor de recarga). O AppID é o
 * header Authorization cru (sem Bearer) de uma API própria do servidor;
 * nunca vai para o front, log ou resposta.
 */
export function wooviKeyConfigured(): boolean {
  return !!env('WOOVI_APP_ID');
}

export function wooviEnabled(): boolean {
  const flag = env('WOOVI_ENABLED') ?? env('WOOVI_SUBACCOUNTS_ENABLED');
  return flag === 'true' && wooviKeyConfigured();
}

/** Nome antigo da flag (fase 1); mesmo significado. */
export function wooviSubaccountsEnabled(): boolean {
  return wooviEnabled();
}

export function verificationConfigured(): boolean {
  return !!env('VERIFICATION_API_URL') && !!env('VERIFICATION_API_KEY') && !!env('VERIFICATION_WEBHOOK_SECRET');
}

/** Booleanos das integrações configuradas (nunca segredos) — GET /capabilities.
 *  Push: a chave pública vem resolvida de push.ts (ambiente ou par gerado e
 *  guardado no banco); sem ela, cai para o que houver no ambiente. */
export function capabilities(pushPublicKey?: string | null) {
  const vapidPublicKey = pushPublicKey ?? env('VAPID_PUBLIC_KEY') ?? null;
  return {
    routes: osrmConfigured() || !!env('GOOGLE_ROUTES_API_KEY'),
    // Recebimento (recarga/assinatura) é InfinitePay; Asaas segue só para
    // fluxos legados (pagamento de entrega/repasses).
    payments: infinitepayConfigured() || asaasConfigured(),
    payments_environment: infinitepayConfigured() ? 'production' : asaasEnvironment(),
    infinitepay: infinitepayConfigured(),
    woovi_subaccounts: wooviSubaccountsEnabled(),
    payouts: asaasConfigured() && env('PAYOUTS_ENABLED') === 'true',
    push: !!vapidPublicKey,
    vapid_public_key: vapidPublicKey,
    identity_verification: verificationConfigured(),
    // Só o booleano: credencial/remetente nunca vão para a resposta.
    email: !!(env('SMTP_USER') && (env('SMTP_PASS') ?? env('SMTP_PASSWORD')) && (env('MAIL_FROM') ?? env('SMTP_FROM'))),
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
