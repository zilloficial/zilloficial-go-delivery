import webpush from 'web-push';
import { env } from './config';
import { query, tx } from './db';

/** Web Push (VAPID) — substitui a Edge Function send-push: disparado pelo
 *  LISTEN/NOTIFY quando uma linha entra em notifications (ver events.ts).
 *
 *  Sem cadastro manual: se VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY não estiverem
 *  no ambiente, o servidor gera o par uma única vez e guarda em
 *  public.server_secrets (nunca exposta em API/log), reutilizando nas
 *  próximas subidas. Variáveis de ambiente, se existirem, têm prioridade. */
let vapidPromise: Promise<string | null> | null = null;

/** Provedores de Web Push conhecidos. Endpoint fora daqui é recusado no
 *  cadastro e ignorado no envio: sem isso, qualquer conta (cadastro é
 *  aberto) registrava uma URL interna/arbitrária e o servidor fazia POST
 *  nela a cada notificação (SSRF). */
const PUSH_HOSTS = [
  'fcm.googleapis.com', // Chrome/Android/Brave/Opera
  'updates.push.services.mozilla.com', // Firefox
];
const PUSH_HOST_SUFFIXES = [
  '.push.services.mozilla.com',
  '.push.apple.com', // Safari
  '.notify.windows.com', // Edge/WNS
];
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

async function resolveVapid(): Promise<string | null> {
  const subject = env('VAPID_SUBJECT') ?? 'mailto:contato@levaedelivery.com.br';
  const envPub = env('VAPID_PUBLIC_KEY');
  const envPriv = env('VAPID_PRIVATE_KEY');
  if (envPub && envPriv) {
    webpush.setVapidDetails(subject, envPub, envPriv);
    return envPub;
  }
  const stored = await tx(null, async (db) => {
    const rows = await query<{ key: string; value: string }>(
      db, `select key, value from public.server_secrets
            where key in ('vapid_public_key', 'vapid_private_key')`,
    );
    const found = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (found.vapid_public_key && found.vapid_private_key) return found;
    const pair = webpush.generateVAPIDKeys();
    // on conflict do nothing: se outra instância gerou primeiro, vale a dela.
    await query(db, `insert into public.server_secrets(key, value) values
                       ('vapid_public_key', $1), ('vapid_private_key', $2)
                     on conflict (key) do nothing`, [pair.publicKey, pair.privateKey]);
    const after = await query<{ key: string; value: string }>(
      db, `select key, value from public.server_secrets
            where key in ('vapid_public_key', 'vapid_private_key')`,
    );
    return Object.fromEntries(after.map((r) => [r.key, r.value]));
  });
  if (!stored.vapid_public_key || !stored.vapid_private_key) return null;
  webpush.setVapidDetails(subject, stored.vapid_public_key, stored.vapid_private_key);
  return stored.vapid_public_key;
}

/** Chave pública VAPID (gera e guarda o par na primeira vez). Null se o
 *  banco estiver indisponível — tenta de novo na próxima chamada. */
export function vapidPublicKey(): Promise<string | null> {
  if (!vapidPromise) {
    vapidPromise = resolveVapid().catch(() => { vapidPromise = null; return null; });
  }
  return vapidPromise;
}

async function ensureConfigured(): Promise<boolean> {
  return (await vapidPublicKey()) !== null;
}

/** Tela certa ao tocar na notificação, conforme o papel de quem recebe.
 *  Espelhado no front em notificationLink (src/lib/notificationLink.ts). */
export function pushUrl(type: string, role: string | null, data: unknown): string {
  const deliveryId = (data as { delivery_id?: string } | null)?.delivery_id;
  if (type === 'occurrence') {
    const oid = (data as { occurrence_id?: string } | null)?.occurrence_id;
    const base = role === 'courier' ? '/entregador/ocorrencias'
      : role === 'merchant' ? '/lojista/ocorrencias' : '/admin/ocorrencias';
    return oid ? `${base}?ocorrencia=${oid}` : base;
  }
  if (type === 'new_offer') return '/entregador/entregas?aba=pendentes';
  if (type.startsWith('delivery_')) {
    if (!deliveryId) return role === 'courier' ? '/entregador/entregas' : '/lojista/entregas';
    return role === 'courier' ? `/entregador/entrega/${deliveryId}` : `/lojista/entregas/${deliveryId}`;
  }
  // Mensalidade vencida/vencendo/cobrança/nível: direto em regularizar.
  if (type.startsWith('subscription_')) return '/entregador/assinatura';
  if (type === 'payout_done' || type === 'payout_closed' || type === 'challenge_completed') {
    return '/entregador/ganhos';
  }
  if (type === 'support_message') {
    if (role === 'courier') return '/entregador/suporte';
    if (role === 'merchant') return '/lojista/suporte';
    return '/admin/suporte';
  }
  if (type === 'pix_change_request') return '/admin/pix';
  if (type === 'pix_change_decision') return '/entregador/perfil';
  if (type === 'recharge_confirmed') return '/lojista/financeiro';
  if (type === 'account_update') return role === 'courier' ? '/entregador/perfil' : '/lojista/perfil';
  if (type === 'broadcast') {
    const link = (data as { link?: string } | null)?.link;
    if (link && /^\/(entregador|lojista)(\/|\?|$)/.test(link)) return link;
    return role === 'courier' ? '/entregador/notificacoes' : '/lojista/notificacoes';
  }
  if (role === 'courier') return '/entregador';
  if (role === 'merchant') return '/lojista';
  return '/app';
}

export async function sendPushForNotification(notificationId: string): Promise<number> {
  if (!(await ensureConfigured())) return 0;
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
    if (!isAllowedPushEndpoint(s.endpoint)) continue; // linha legada/fora da allowlist
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: data.n.title, body: data.n.body, type: data.n.type, data: data.n.data ?? {}, id: data.n.id, url: pushUrl(data.n.type, data.n.role, data.n.data) }),
        // Chamado de corrida e eventos da entrega: urgência alta para acordar
        // o aparelho mesmo com a tela bloqueada. TTL da oferta cobre a janela
        // de aceite; depois disso o chamado não interessa mais.
        {
          TTL: data.n.type === 'new_offer' ? 90 : 3600,
          urgency: data.n.type === 'new_offer' || data.n.type.startsWith('delivery_') ? 'high' : 'normal',
        },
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
