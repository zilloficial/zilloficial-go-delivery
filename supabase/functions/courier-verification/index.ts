// Integração com serviço de verificação de identidade/documentos (ex.: idwall, Unico, BigID).
//   POST /courier-verification            (motoboy autenticado) → envia documentos ao provedor
//   POST /courier-verification?callback=1 (provedor, assinado HMAC-SHA256) → aplica o resultado
// Nada é aprovado automaticamente sem a resposta do provedor (ou da equipe via SQL com service role).
import { env, handler, HttpError, json, pgError, rateLimit, requireEnv, requireUser, safeEqual, serviceClient } from '../_shared/http.ts';

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(handler(async (req) => {
  if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  requireEnv(['VERIFICATION_API_URL', 'VERIFICATION_API_KEY', 'VERIFICATION_WEBHOOK_SECRET'], 'Verificação de identidade');
  const db = serviceClient();

  if (new URL(req.url).searchParams.get('callback')) {
    const raw = await req.text();
    const expected = await hmac(env('VERIFICATION_WEBHOOK_SECRET')!, raw);
    if (!safeEqual(req.headers.get('x-signature') ?? '', expected)) throw new HttpError(401, 'invalid_signature');
    const r = JSON.parse(raw) as { reference: string; courier_id: string; result: 'approved' | 'rejected' | 'in_review'; reason?: string };
    if (!['approved', 'rejected', 'in_review'].includes(r.result)) throw new HttpError(400, 'invalid_result');
    const { error } = await db.rpc('set_courier_approval', {
      p_courier: r.courier_id, p_status: r.result, p_notes: r.reason ?? null, p_provider: 'external', p_reference: r.reference,
    });
    pgError(error);
    return json(req, { ok: true });
  }

  const user = await requireUser(req, 'courier');
  await rateLimit(`verify:${user.id}`, 2);
  const { data: courier } = await db.from('couriers').select('approval_status').eq('id', user.id).single();
  if (courier?.approval_status !== 'in_review') throw new HttpError(400, 'not_in_review', 'Envie o cadastro para análise primeiro');

  const { data: profile } = await db.from('profiles').select('full_name, cpf, birth_date').eq('id', user.id).single();
  const { data: docs } = await db.from('courier_documents').select('doc_type, storage_path, cnh_expires_at').eq('courier_id', user.id);
  const files: Record<string, string> = {};
  for (const d of docs ?? []) {
    const { data: signed } = await db.storage.from('courier-documents').createSignedUrl(d.storage_path, 3600);
    if (signed) files[d.doc_type] = signed.signedUrl;
  }
  const callback = `${env('SUPABASE_URL')}/functions/v1/courier-verification?callback=1`;
  const res = await fetch(env('VERIFICATION_API_URL')!, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('VERIFICATION_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ courier_id: user.id, name: profile?.full_name, cpf: profile?.cpf, birth_date: profile?.birth_date, documents: files, callback_url: callback }),
  });
  if (!res.ok) throw new HttpError(502, 'verification_provider_error');
  const out = await res.json().catch(() => ({}));
  await db.from('couriers').update({ verification_provider: 'external', verification_reference: out.reference ?? out.id ?? null }).eq('id', user.id);
  return json(req, { submitted: true });
}));
