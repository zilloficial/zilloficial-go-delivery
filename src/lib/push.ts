import { apiDelete, apiPost } from './api';

function urlBase64ToUint8Array(base64: string) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** Permissão é pedida UMA vez neste aparelho: a marca fica para sempre,
 *  aceitando ou recusando. Depois só o botão discreto no Perfil. */
const PUSH_ASKED_KEY = 'go-push-asked';
export const pushAlreadyAsked = () => { try { return localStorage.getItem(PUSH_ASKED_KEY) === '1'; } catch { return false; } };
export const markPushAsked = () => { try { localStorage.setItem(PUSH_ASKED_KEY, '1'); } catch { /* sem storage */ } };
export const pushPermission = (): NotificationPermission | 'unsupported' =>
  pushSupported() ? Notification.permission : 'unsupported';

/** Interruptor do usuário (Perfil): desligado por ele não religa sozinho. */
const PUSH_OFF_KEY = 'go-push-off';
export const pushTurnedOff = () => { try { return localStorage.getItem(PUSH_OFF_KEY) === '1'; } catch { return false; } };
const setPushTurnedOff = (off: boolean) => {
  try { off ? localStorage.setItem(PUSH_OFF_KEY, '1') : localStorage.removeItem(PUSH_OFF_KEY); } catch { /* sem storage */ }
};

/** Estado real neste aparelho: permissão concedida E inscrição ativa. */
export async function pushIsOn(): Promise<boolean> {
  if (!pushSupported() || Notification.permission !== 'granted' || pushTurnedOff()) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    return (await reg.pushManager.getSubscription()) !== null;
  } catch { return false; }
}

/** Desliga de verdade: desinscreve no navegador e apaga a inscrição no servidor. */
export async function disablePush(): Promise<void> {
  setPushTurnedOff(true);
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await apiDelete('/push-subscriptions', { endpoint: sub.endpoint }).catch(() => undefined);
      await sub.unsubscribe().catch(() => false);
    }
  } catch { /* já desligado neste aparelho */ }
}

async function registerSubscription(vapidPublicKey: string): Promise<boolean> {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Chave VAPID trocada no servidor: a inscrição antiga não recebe mais nada.
  const currentKey = sub?.options.applicationServerKey;
  if (sub && currentKey) {
    const wanted = urlBase64ToUint8Array(vapidPublicKey);
    const same = currentKey.byteLength === wanted.byteLength &&
      new Uint8Array(currentKey).every((b, i) => b === wanted[i]);
    if (!same) { await sub.unsubscribe().catch(() => false); sub = null; }
  }
  sub ??= await reg.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
  });
  const j = sub.toJSON();
  await apiPost('/push-subscriptions', {
    endpoint: j.endpoint!, p256dh: j.keys!.p256dh, auth: j.keys!.auth, user_agent: navigator.userAgent.slice(0, 200),
  });
  return true;
}

/** Pede permissão (uma vez) e registra a inscrição deste aparelho. */
export async function enablePush(vapidPublicKey: string): Promise<boolean> {
  if (!pushSupported()) return false;
  markPushAsked();
  setPushTurnedOff(false);
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return false;
  try { return await registerSubscription(vapidPublicKey); } catch { return false; }
}

/** Já aceitou antes: renova a inscrição em silêncio, sem pedir de novo. */
export async function syncPushSubscription(vapidPublicKey: string): Promise<void> {
  if (pushPermission() !== 'granted' || pushTurnedOff()) return;
  try { await registerSubscription(vapidPublicKey); } catch { /* tenta na próxima abertura */ }
}

/** Alerta sonoro + vibração para nova oferta (somente se suportado/permitido). */
export function alertNewOffer() {
  try { navigator.vibrate?.([300, 120, 300, 120, 300]); } catch { /* sem suporte */ }
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    [0, 0.22, 0.44].forEach((t) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = 880 + t * 400;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.18);
      o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.2);
    });
  } catch { /* áudio bloqueado até interação */ }
}
