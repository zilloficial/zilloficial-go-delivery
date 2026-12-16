/* GO Delivery — Service Worker
 * - Cacheia SOMENTE o "app shell" (HTML, JS/CSS com hash, ícones). Nunca respostas da API/Supabase.
 * - Navegação: rede primeiro, cai para a página offline quando não há conexão.
 * - Recebe Web Push e abre a tela certa ao tocar na notificação.
 */
const VERSION = 'go-v7';
const SHELL = ['/offline.html', '/offline.js', '/boot.js', '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png', '/favicon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase, Google, Asaas: sempre rede, nunca cache

  if (req.mode === 'navigate') {
    // Rede primeiro, mas com prazo: fetch pendurado (deploy/rede lenta)
    // deixava a tela branca ao reabrir/voltar ao app. Passou de 3,5 s,
    // serve o shell em cache (app abre e se atualiza sozinho); sem
    // cache, espera a rede e só então cai na página offline.
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      // Shell só vale se for o index do app: a página de erro da
      // hospedagem durante deploy volta HTTP 200 e, cacheada como
      // shell, deixava toda abertura seguinte branca.
      const isAppShell = async (res) => {
        if (!res || !res.ok) return false;
        try { return (await res.clone().text()).includes('id="root"'); } catch { return false; }
      };
      const cached = await cache.match('/index.html');
      const shell = (await isAppShell(cached)) ? cached : undefined;
      if (cached && !shell) cache.delete('/index.html').catch(() => undefined);
      const network = fetch(req).then(async (res) => {
        if (await isAppShell(res)) cache.put('/index.html', res.clone()).catch(() => undefined);
        // Rede devolveu página que não é o app (deploy/502): se há shell
        // bom em cache, serve ele em vez da página branca de erro.
        if (shell && !(await isAppShell(res))) return shell;
        return res;
      });
      if (!shell) return network.catch(() => caches.match('/offline.html'));
      const timeout = new Promise((resolve) => setTimeout(() => resolve(shell), 3500));
      return Promise.race([network.catch(() => shell), timeout]);
    })());
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/mascote/')) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        // Nunca cachear HTML no lugar de JS/CSS: chunk antigo após deploy
        // pode receber o fallback SPA (200 text/html) e envenenar o
        // cache, quebrando toda abertura seguinte com tela branca.
        const type = res.headers.get('content-type') || '';
        const poison = /\.(?:js|css)$/.test(url.pathname) && type.includes('text/html');
        if (res.ok && !poison) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
        return res;
      })),
    );
  }
});

self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: 'GO Delivery', body: e.data && e.data.text() }; }
  // Chamado de corrida: persistente e vibratório, visível na tela bloqueada
  // até o motoboy tocar (requireInteraction onde o aparelho suporta).
  const urgent = p.type === 'new_offer';
  e.waitUntil(self.registration.showNotification(
    urgent ? '🛵 Nova entrega chamando!' : (p.title || 'GO Delivery'),
    {
      body: p.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/maskable-192.png',
      tag: urgent ? 'offer' : p.id,
      renotify: urgent,
      requireInteraction: urgent,
      silent: false,
      timestamp: Date.now(),
      vibrate: urgent ? [400, 150, 400, 150, 400, 150, 400] : [150],
      actions: urgent ? [{ action: 'open', title: 'Ver entrega' }] : [],
      data: p,
    },
  ));
});

/**
 * URL de destino da notificação, validada contra a origem do app: o payload
 * do push nunca pode mandar o toque para outro site ('//evil.com',
 * 'https://evil.com', '/\\evil.com' etc. caem no fallback). Só caminho +
 * query + hash da própria origem são aproveitados.
 */
function sameOriginPath(raw, fallback) {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    const u = new URL(raw, self.location.origin);
    if (u.origin !== self.location.origin) return fallback;
    return u.pathname + u.search + u.hash;
  } catch { return fallback; }
}

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const id = d.data && d.data.delivery_id;
  let url = sameOriginPath(d.url, '/app');
  if (url === '/app' && d.type === 'new_offer') url = '/entregador/entregas?aba=pendentes';
  else if (url === '/app' && id && String(d.type || '').startsWith('delivery_')) url = `/app?entrega=${encodeURIComponent(id)}`;
  // Tocou no push = leu: o app marca como lida ao abrir (parâmetro notif).
  if (d.id) url += (url.includes('?') ? '&' : '?') + 'notif=' + encodeURIComponent(d.id);
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('focus' in c) { c.navigate(url); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
