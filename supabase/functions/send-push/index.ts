// Disparado por Database Webhook (INSERT em public.notifications). Envia Web Push (VAPID).
import webpush from 'npm:web-push@3.6.7';
import { env, handler, HttpError, json, requireEnv, safeEqual, serviceClient } from '../_shared/http.ts';

Deno.serve(handler(async (req) => {
  const secret = env('PUSH_WEBHOOK_SECRET');
  if (!secret || !safeEqual(req.headers.get('x-webhook-secret') ?? '', secret)) throw new HttpError(401, 'unauthorized');
  requireEnv(['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT'], 'Notificações push');
  webpush.setVapidDetails(env('VAPID_SUBJECT')!, env('VAPID_PUBLIC_KEY')!, env('VAPID_PRIVATE_KEY')!);

  const body = await req.json();
  const n = body.record ?? body; // formato do Database Webhook do Supabase
  if (!n?.user_id) throw new HttpError(400, 'invalid_payload');
  const db = serviceClient();
  const { data: subs } = await db.from('push_subscriptions').select('*').eq('user_id', n.user_id);
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: n.title, body: n.body, type: n.type, data: n.data ?? {}, id: n.id }),
        { TTL: n.type === 'new_offer' ? 20 : 3600, urgency: n.type === 'new_offer' ? 'high' : 'normal' },
      );
      sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await db.from('push_subscriptions').delete().eq('id', s.id);
    }
  }
  if (n.id) await db.from('notifications').update({ pushed_at: new Date().toISOString() }).eq('id', n.id);
  return json(req, { sent });
}));
