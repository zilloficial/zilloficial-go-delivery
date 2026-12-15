import { apiUrl, deviceHeaders } from './lib/api';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

const root = createRoot(document.getElementById('root')!);
let mounted = false;
let denied = false;
async function checkAccess() {
  if (document.hidden) return;
  try {
    if (apiUrl) {
      const res = await fetch(apiUrl + '/access/check', { headers: deviceHeaders, cache: 'no-store', signal: AbortSignal.timeout(6000) });
      if (res.status === 403 && (await res.json()).error === 'access_banned') {
        denied = true; mounted = false;
        root.render(<main className="grid min-h-dvh place-items-center bg-black p-8 text-center text-white">
          <div><h1 className="text-xl font-bold">Acesso bloqueado</h1><p>Entre em contato com o suporte GO.</p></div>
        </main>);
        return;
      }
      if (res.ok) denied = false;
    }
  } catch { /* Preserva a tela offline e qualquer bloqueio já recebido. */ }
  if (!denied && !mounted) {
    root.render(<StrictMode><App /></StrictMode>);
    mounted = true;
  }
}
void checkAccess();
setInterval(checkAccess, 30000);
window.addEventListener('online', checkAccess);
document.addEventListener('visibilitychange', checkAccess);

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
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
    setInterval(() => reg.update().catch(() => undefined), 60 * 60 * 1000);
  });
}

window.addEventListener('beforeinstallprompt', event => event.preventDefault());

// Chunk antigo após deploy (preload falhou): recarrega uma vez buscando a
// versão nova, com trava anti-loop — nunca tela branca ao trocar de aba.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  void import('./lib/recovery').then((m) => m.autoReloadOnce());
});
