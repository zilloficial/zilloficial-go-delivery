import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** Carrega public/sw.js com um `self` falso e devolve o handler de clique. */
function loadNotificationClick(origin = 'https://godelivery.shardweb.app') {
  const code = readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');
  const handlers: Record<string, (e: unknown) => void> = {};
  const navigated: string[] = [];
  const opened: string[] = [];
  const client = { navigate: (u: string) => { navigated.push(u); }, focus: vi.fn() };
  const selfMock = {
    location: { origin },
    addEventListener: (name: string, fn: (e: unknown) => void) => { handlers[name] = fn; },
    clients: {
      matchAll: async () => [client],
      openWindow: async (u: string) => { opened.push(u); },
      claim: async () => undefined,
    },
    registration: { showNotification: vi.fn() },
    skipWaiting: vi.fn(),
  };
  new Function('self', 'caches', code)(selfMock, { open: vi.fn(), keys: vi.fn(), match: vi.fn() });
  return async (data: Record<string, unknown>) => {
    let waited: Promise<unknown> = Promise.resolve();
    handlers.notificationclick({
      notification: { close: vi.fn(), data },
      waitUntil: (p: Promise<unknown>) => { waited = p; },
    });
    await waited;
    return navigated[navigated.length - 1] ?? opened[opened.length - 1];
  };
}

describe('sw.js notificationclick — origem validada', () => {
  it('URL externa do payload cai no fallback /app', async () => {
    const click = loadNotificationClick();
    expect(await click({ url: '//evil.example/phish' })).toBe('/app');
    expect(await click({ url: 'https://evil.example/phish' })).toBe('/app');
    expect(await click({ url: 'javascript:alert(1)' })).toBe('/app');
    expect(await click({ url: '/\\evil.example' })).not.toContain('evil.example');
  });

  it('caminho da própria origem é preservado (com query/hash)', async () => {
    const click = loadNotificationClick();
    expect(await click({ url: '/entregador?aba=1#topo' })).toBe('/entregador?aba=1#topo');
    expect(await click({ type: 'new_offer' })).toBe('/entregador/entregas?aba=pendentes');
  });

  it('delivery_id vai codificado na query', async () => {
    const click = loadNotificationClick();
    const url = await click({ type: 'delivery_accepted', data: { delivery_id: 'a&b=1' } });
    expect(url).toBe('/app?entrega=a%26b%3D1');
  });
});

describe('sw.js fetch — sem tela branca nem cache envenenado', () => {
  function loadFetch() {
    const code = readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');
    const handlers: Record<string, (e: unknown) => void> = {};
    const puts: string[] = [];
    const cache = {
      match: async (k: string) => (k === '/index.html' ? new Response('<html><div id="root">shell</div></html>') : undefined),
      put: async (k: unknown) => { puts.push(String((k as Request)?.url ?? k)); },
      addAll: async () => undefined,
    };
    const selfMock = {
      location: { origin: 'https://godelivery.shardweb.app' },
      addEventListener: (name: string, fn: (e: unknown) => void) => { handlers[name] = fn; },
      clients: { matchAll: async () => [], openWindow: async () => undefined, claim: async () => undefined },
      registration: { showNotification: vi.fn() },
      skipWaiting: vi.fn(),
    };
    new Function('self', 'caches', code)(selfMock, {
      open: async () => cache, keys: async () => [], match: async () => undefined,
    });
    return { handlers, puts };
  }

  it('navegação com rede pendurada serve o shell em cache após o prazo', async () => {
    vi.useFakeTimers();
    const { handlers } = loadFetch();
    vi.stubGlobal('fetch', () => new Promise(() => undefined)); // rede nunca responde
    let responded: Promise<Response> | undefined;
    handlers.fetch({
      request: { method: 'GET', mode: 'navigate', url: 'https://godelivery.shardweb.app/entregador' },
      respondWith: (p: Promise<Response>) => { responded = p; },
    });
    await vi.advanceTimersByTimeAsync(3600);
    const res = await responded!;
    expect(await res.text()).toContain('shell');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('página de erro da hospedagem (HTTP 200) não envenena o shell nem aparece', async () => {
    const { handlers, puts } = loadFetch();
    vi.stubGlobal('fetch', async () => new Response('<html><body>502 Bad Gateway</body></html>', {
      status: 200, headers: { 'content-type': 'text/html' },
    }));
    let responded: Promise<Response> | undefined;
    handlers.fetch({
      request: { method: 'GET', mode: 'navigate', url: 'https://godelivery.shardweb.app/entregador' },
      respondWith: (p: Promise<Response>) => { responded = p; },
    });
    const res = await responded!;
    expect(await res.text()).toContain('shell'); // serve o app em cache
    expect(puts).toEqual([]); // e não cacheia a página de erro
    vi.unstubAllGlobals();
  });

  it('não cacheia HTML no lugar de chunk JS (fallback SPA após deploy)', async () => {
    const { handlers, puts } = loadFetch();
    vi.stubGlobal('fetch', async () => new Response('<html>spa</html>', {
      status: 200, headers: { 'content-type': 'text/html' },
    }));
    let responded: Promise<Response> | undefined;
    handlers.fetch({
      request: { method: 'GET', mode: 'cors', url: 'https://godelivery.shardweb.app/assets/index-velho.js' },
      respondWith: (p: Promise<Response>) => { responded = p; },
    });
    await responded!;
    expect(puts).toEqual([]);
    vi.unstubAllGlobals();
  });
});
