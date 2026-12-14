import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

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

if (import.meta.env.PROD) {
  let notified = false;
  async function checkVersion() {
    if (notified || document.hidden || !navigator.onLine) return;
    try {
      const res = await fetch('/go-version.json', { cache: 'no-store' });
      if (!res.ok) return;
      const { id } = await res.json();
      if (!id || id === import.meta.env.GO_BUILD || notified) return;
      notified = true;
      const button = document.createElement('button');
      button.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-[100] rounded-xl bg-brand-orange px-4 py-3 text-sm font-bold text-white shadow-lg';
      button.textContent = 'Nova versão disponível · Recarregar';
      button.onclick = () => location.reload();
      document.body.append(button);
    } catch { /* Tentar novamente ao reconectar. */ }
  }
  setInterval(checkVersion, 120000);
  window.addEventListener('online', checkVersion);
  document.addEventListener('visibilitychange', checkVersion);
}

window.addEventListener('beforeinstallprompt', event => event.preventDefault());
