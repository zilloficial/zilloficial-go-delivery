import webpush from 'web-push';
import { env } from './config';
import { query, tx } from './db';

/** Web Push (VAPID) — substitui a Edge Function send-push: disparado pelo
 *  LISTEN/NOTIFY quando uma linha entra em notifications (ver events.ts). */
let configured = false;
function ensureConfigured(): boolean {
  if (configured) return true;
  const pub = env('VAPID_PUBLIC_KEY');
  const priv = env('VAPID_PRIVATE_KEY');
  if (!pub || !priv) return false;
  webpush.setVapidDetails(env('VAPID_SUBJECT') ?? 'mailto:contato@levaedelivery.com.br', pub, priv);
  configured = true;
  return true;
}

/** Tela certa ao tocar na notificação, conforme o papel de quem recebe. */
export function pushUrl(type: string, role: string | null, data: unknown): string {
  const deliveryId = (data as { delivery_id?: string } | null)?.delivery_id;
  if (type === 'new_offer') return '/entregador';
  if (type.startsWith('delivery_') && deliveryId) {
    return role === 'courier' ? `/entregador/entrega/${deliveryId}` : `/lojista/entregas/${deliveryId}`;
  }
  if (type === 'payout_done') return '/entregador/ganhos';
  if (role === 'courier') return '/entregador';
  if (role === 'merchant') return '/lojista';
  return '/app';
}

export async function sendPushForNotification(notificationId: string): Promise<number> {
  if (!ensureConfigured()) return 0;
  const data = await tx(null, async (db) => {
    const n = await query<{ id: string; user_id: string; type: string; title: string; body: string; data: unknown; role: string | null }>(
      db, `select n.id, n.user_id, n.type, n.title, n.body, n.data, p.role::text as role
             from public.notifications n left join public.profiles p on p.id = n.user_id
            where n.id = $1`, [notificationId],
    );
    if (!n[0]) return null;
    const subs = await query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
      db, 'select id, endpoint, p256dh, auth from public.push_subscriptions where user_id = $1', [n[0].user_id],
    );
    return { n: n[0], subs };
  });
  if (!data) return 0;
  let sent = 0;
  for (const s of data.subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: data.n.title, body: data.n.body, type: data.n.type, data: data.n.data ?? {}, id: data.n.id, url: pushUrl(data.n.type, data.n.role, data.n.data) }),
        { TTL: data.n.type === 'new_offer' ? 20 : 3600, urgency: data.n.type === 'new_offer' ? 'high' : 'normal' },
      );
      sent++;
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await tx(null, (db) => query(db, 'delete from public.push_subscriptions where id = $1', [s.id]));
      }
    }
  }
  await tx(null, (db) =>
    query(db, 'update public.notifications set pushed_at = now() where id = $1', [notificationId]),
  );
  return sent;
}
