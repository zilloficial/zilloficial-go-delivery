import { apiUrl, deviceHeaders } from './lib/api';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { installExternalLinkGuard } from './lib/externalLink';
import { captureInstallPrompt } from './lib/install';

const root = createRoot(document.getElementById('root')!);
let denied = false;
// Monta JÁ, sem esperar o /access/check: antes a tela ficava branca por
// até 6 s (timeout da checagem) ao abrir/voltar ao app com rede lenta.
// A checagem roda em paralelo e só troca a tela se houver bloqueio real.
root.render(<StrictMode><App /></StrictMode>);
async function checkAccess() {
  if (document.hidden || !apiUrl) return;
  try {
    const res = await fetch(apiUrl + '/access/check', { headers: deviceHeaders, cache: 'no-store', signal: AbortSignal.timeout(6000) });
    if (res.status === 403 && (await res.json()).error === 'access_banned') {
      denied = true;
      root.render(<main className="grid min-h-dvh place-items-center bg-black p-8 text-center text-white">
        <div><h1 className="text-xl font-bold">Acesso bloqueado</h1><p>Entre em contato com o suporte GOLEVA.</p></div>
      </main>);
    } else if (res.ok && denied) {
      denied = false;
      root.render(<StrictMode><App /></StrictMode>);
    }
  } catch { /* Preserva a tela offline e qualquer bloqueio já recebido. */ }
}
void checkAccess();
setInterval(checkAccess, 30000);
window.addEventListener('online', checkAccess);

// Voltou ao app (trocou de app, foi às configurações de localização,
// desbloqueou a tela): avisa as telas para retomarem dados/mapa na hora,
// sem refresh manual. pageshow cobre a restauração do bfcache do iOS,
// em que timers e o canvas WebGL voltam congelados/em branco.
let lastResumeAt = 0;
export function emitResume() {
  const now = Date.now();
  if (now - lastResumeAt < 1000) return; // focus+visibility disparam juntos
  lastResumeAt = now;
  window.dispatchEvent(new CustomEvent('go:resume'));
  void checkAccess();
  // Voltou e a raiz está vazia/só com o splash (app morto em segundo
  // plano, restauração quebrada): recarrega uma vez em vez de deixar o
  // dono numa tela branca. A trava anti-loop mora no recovery.
  const rootEl = document.getElementById('root');
  if (rootEl && (!rootEl.firstElementChild || rootEl.querySelector('#go-boot'))) {
    void import('./lib/recovery').then((m) => m.autoReloadOnce());
  }
}
// Link universal (WhatsApp/Maps/Waze) no app instalado: entrega direto ao
// aplicativo nativo, sem a folha em branco do Safari ao voltar.
installExternalLinkGuard();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') emitResume();
});
window.addEventListener('pageshow', (e) => { if (e.persisted) emitResume(); });
window.addEventListener('focus', emitResume);

// Service worker: cache do app (sem dados sensíveis), tela offline, push e atualização de versão
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', async () => {
    const reg = await navigator.serviceWorker.register('/sw.js');
    const announce = (sw: ServiceWorker | null) => sw && window.dispatchEvent(new CustomEvent('go:sw-update', { detail: sw }));
    if (reg.waiting && navigator.serviceWorker.controller) announce(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      sw?.addEventListener('statechange', () => { if (sw.state === 'installed' && navigator.serviceWorker.controller) announce(sw); });
    });
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      const url = new URL(window.location.href);
      url.searchParams.set('go-reload', String(Date.now()));
      window.location.replace(url.toString());
    });
    setInterval(() => reg.update().catch(() => undefined), 60 * 60 * 1000);
  });
}

captureInstallPrompt();

// Chunk antigo após deploy (preload falhou): recarrega uma vez buscando a
// versão nova, com trava anti-loop — nunca tela branca ao trocar de aba.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  void import('./lib/recovery').then((m) => m.autoReloadOnce());
});
