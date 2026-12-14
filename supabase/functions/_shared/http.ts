// Utilitários HTTP compartilhados pelas Edge Functions (Deno)
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';

const ALLOWED_ORIGINS = (Deno.env.get('APP_ALLOWED_ORIGINS') ?? '*').split(',').map((s) => s.trim());

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? '';
  const allow = ALLOWED_ORIGINS.includes('*') ? '*' : ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, idempotency-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Vary: 'Origin',
  };
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

export function env(name: string): string | undefined {
  const v = Deno.env.get(name);
  return v && v.trim() !== '' ? v : undefined;
}

export function requireEnv(names: string[], feature: string): void {
  const missing = names.filter((n) => !env(n));
  if (missing.length) {
    throw new HttpError(503, 'integration_not_configured', `${feature} indisponível: configure ${missing.join(', ')}`);
  }
}

export function serviceClient(): SupabaseClient {
  return createClient(env('SUPABASE_URL')!, env('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Cliente que age COMO o usuário da requisição (RLS e auth.uid() valem normalmente). */
export function userClient(req: Request): SupabaseClient {
  return createClient(env('SUPABASE_URL')!, env('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export interface AuthedUser {
  id: string;
  email?: string;
  role: 'merchant' | 'courier';
}

export async function requireUser(req: Request, role?: 'merchant' | 'courier'): Promise<AuthedUser> {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) throw new HttpError(401, 'not_authenticated');
  const admin = serviceClient();
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, 'not_authenticated');
  const { data: profile } = await admin.from('profiles').select('role, deleted_at').eq('id', data.user.id).single();
  if (!profile || profile.deleted_at) throw new HttpError(403, 'profile_not_found');
  if (role && profile.role !== role) throw new HttpError(403, 'forbidden_role');
  return { id: data.user.id, email: data.user.email, role: profile.role };
}

export async function rateLimit(key: string, maxPerMinute: number): Promise<void> {
  const { data, error } = await serviceClient().rpc('hit_rate_limit', { p_key: key, p_max: maxPerMinute });
  if (error) throw new HttpError(500, 'rate_limit_error', error.message);
  if (data === false) throw new HttpError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
}

export function clientIp(req: Request): string {
  return (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
}

/** Comparação em tempo constante para segredos de webhook. */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

export function handler(fn: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders(req) });
    try {
      return await fn(req);
    } catch (e) {
      if (e instanceof HttpError) return json(req, { error: e.code, message: e.message }, e.status);
      const msg = e instanceof Error ? e.message : String(e);
      // erros de regra de negócio vindos do Postgres (raise exception 'codigo')
      const known = msg.match(/^([a-z_]+)(:|$)/);
      if (known) return json(req, { error: known[1], message: msg }, 400);
      console.error(e);
      return json(req, { error: 'internal_error', message: 'Erro interno' }, 500);
    }
  };
}

export function pgError(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}
