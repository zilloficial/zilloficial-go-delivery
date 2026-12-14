// Login com limitação de tentativas no servidor (por e-mail e por IP)
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';
import { clientIp, env, handler, HttpError, json, rateLimit } from '../_shared/http.ts';

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const { email, password } = await req.json().catch(() => ({}));
  if (typeof email !== 'string' || typeof password !== 'string' || !email.includes('@') || password.length < 8) {
    throw new HttpError(400, 'invalid_credentials', 'E-mail ou senha inválidos');
  }
  const normalized = email.trim().toLowerCase();
  await rateLimit(`login:email:${normalized}`, 5);
  await rateLimit(`login:ip:${clientIp(req)}`, 20);

  const anon = createClient(env('SUPABASE_URL')!, env('SUPABASE_ANON_KEY')!, { auth: { persistSession: false } });
  const { data, error } = await anon.auth.signInWithPassword({ email: normalized, password });
  if (error) {
    if (/confirm/i.test(error.message)) throw new HttpError(403, 'email_not_confirmed', 'Confirme seu e-mail antes de entrar.');
    throw new HttpError(401, 'invalid_credentials', 'E-mail ou senha incorretos');
  }
  return json(req, {
    access_token: data.session?.access_token,
    refresh_token: data.session?.refresh_token,
  });
}));
