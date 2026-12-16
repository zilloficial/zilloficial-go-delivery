import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function loadApi() {
  vi.resetModules();
  vi.stubEnv('VITE_API_URL', 'https://api.exemplo.test/');
  return import('./api');
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('cliente da API própria', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('remove a barra final da base e monta a URL', async () => {
    const api = await loadApi();
    expect(api.apiUrl).toBe('https://api.exemplo.test');
    expect(api.isConfigured).toBe(true);
    expect(api.fileUrl('merchant-logos', 'abc/logo 1.jpg')).toBe(
      'https://api.exemplo.test/files/merchant-logos/abc/logo%201.jpg',
    );
  });

  it('envia Bearer e devolve o JSON', async () => {
    const api = await loadApi();
    api.setTokens({ access_token: 'tok-1', refresh_token: 'ref-1' });
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.apiGet('/me')).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.exemplo.test/me');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
  });

  it('em 401 faz refresh uma vez e repete a requisição', async () => {
    const api = await loadApi();
    api.setTokens({ access_token: 'velho', refresh_token: 'ref-1' });
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/refresh')) return jsonResponse({ access_token: 'novo', refresh_token: 'ref-2' });
      const auth = (init?.headers ?? {}) as Record<string, string>;
      return auth.Authorization === 'Bearer novo' ? jsonResponse({ ok: true }) : jsonResponse({ error: 'not_authenticated' }, 401);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.apiGet('/me')).resolves.toEqual({ ok: true });
    expect(api.getAccessToken()).toBe('novo');
    expect(api.getRefreshToken()).toBe('ref-2');
  });

  it('refresh recusado limpa os tokens e lança ApiError com o código', async () => {
    const api = await loadApi();
    api.setTokens({ access_token: 'velho', refresh_token: 'ref-x' });
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'not_authenticated', message: 'expirou' }, 401)));
    await expect(api.apiGet('/me')).rejects.toMatchObject({ code: 'not_authenticated', status: 401 });
    expect(api.hasSession()).toBe(false);
  });

  it('sessão persistente: rede fora no refresh NÃO desloga', async () => {
    const api = await loadApi();
    api.setTokens({ access_token: 'velho', refresh_token: 'ref-1' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) throw new TypeError('Failed to fetch');
      return jsonResponse({ error: 'not_authenticated' }, 401);
    }));
    await expect(api.apiGet('/me')).rejects.toMatchObject({ status: 401 });
    expect(api.hasSession()).toBe(true);
    expect(api.getRefreshToken()).toBe('ref-1');
  });

  it('sessão persistente: 502 de deploy no refresh NÃO desloga', async () => {
    const api = await loadApi();
    api.setTokens({ access_token: 'velho', refresh_token: 'ref-1' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) return jsonResponse({ error: 'bad_gateway' }, 502);
      return jsonResponse({ error: 'not_authenticated' }, 401);
    }));
    await expect(api.apiGet('/me')).rejects.toMatchObject({ status: 401 });
    expect(api.hasSession()).toBe(true);
    expect(api.getRefreshToken()).toBe('ref-1');
  });

  it('erro da API vira ApiError {code,message,status}', async () => {
    const api = await loadApi();
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'already_taken', message: 'Outro entregador aceitou primeiro.' }, 409)));
    await expect(api.apiPost('/courier/offers/1/accept')).rejects.toMatchObject({
      code: 'already_taken', message: 'Outro entregador aceitou primeiro.', status: 409,
    });
  });

  it('falha de rede vira erro amigável, nunca "Failed to fetch" cru', async () => {
    const api = await loadApi();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(api.apiGet('/admin/releases')).rejects.toMatchObject({ code: 'network_error', status: 0 });
    await expect(api.apiGet('/admin/releases')).rejects.not.toThrow('Failed to fetch');
  });

  it('unwrapList aceita lista crua e embrulhada', async () => {
    const api = await loadApi();
    expect(api.unwrapList([1, 2], 'deliveries')).toEqual([1, 2]);
    expect(api.unwrapList({ deliveries: [3] }, 'deliveries')).toEqual([3]);
    expect(api.unwrapList({ items: [4] }, 'deliveries')).toEqual([4]);
    expect(api.unwrapList(null, 'deliveries')).toEqual([]);
  });

  it('SSE: entrega eventos parseados aos assinantes', async () => {
    const api = await loadApi();
    api.setTokens({ access_token: 'tok', refresh_token: 'ref' });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode(': heartbeat\n\n'));
        controller.enqueue(enc.encode('event: offer.created\ndata: {"offer_id":"o1"}\n\n'));
        controller.enqueue(enc.encode('data: {"type":"wallet.updated","available_cents":100}\n\n'));
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));
    const events: { type: string; data: Record<string, unknown> }[] = [];
    const off = api.subscribeEvents((e) => events.push(e));
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(events[0]).toEqual({ type: 'offer.created', data: { offer_id: 'o1' } });
    expect(events[1].type).toBe('wallet.updated');
    off();
  });

  it('SSE: queda transitória não marca sem conexão e reconecta sozinho', async () => {
    vi.useFakeTimers();
    try {
      const api = await loadApi();
      api.setTokens({ access_token: 'tok', refresh_token: 'ref' });
      let calls = 0;
      vi.stubGlobal('fetch', vi.fn(async () => {
        calls += 1;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const enc = new TextEncoder();
            controller.enqueue(enc.encode(': conectado\n\n'));
            if (calls === 1) controller.close(); // proxy reciclou a conexão
            else controller.enqueue(enc.encode('event: offer.created\ndata: {"offer_id":"o2"}\n\n'));
          },
        });
        return new Response(stream, { status: 200 });
      }));
      const statuses: boolean[] = [];
      const events: string[] = [];
      const off = api.subscribeEvents((e) => events.push(e.type), (ok) => statuses.push(ok));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(events).toContain('offer.created');
      expect(statuses).not.toContain(false);
      off();
    } finally {
      vi.useRealTimers();
    }
  });

  it('SSE: falha persistente marca sem conexão só depois da carência', async () => {
    vi.useFakeTimers();
    try {
      const api = await loadApi();
      api.setTokens({ access_token: 'tok', refresh_token: 'ref' });
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
      const statuses: boolean[] = [];
      const off = api.subscribeEvents(() => undefined, (ok) => statuses.push(ok));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(statuses).not.toContain(false);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(statuses).toContain(false);
      off();
    } finally {
      vi.useRealTimers();
    }
  });

  it('SSE: cancelar todos e reassinar na hora não trava o indicador', async () => {
    vi.useFakeTimers();
    try {
      const api = await loadApi();
      api.setTokens({ access_token: 'tok', refresh_token: 'ref' });
      let calls = 0;
      vi.stubGlobal('fetch', vi.fn(async () => {
        calls += 1;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: offer.created\ndata: {"offer_id":"o3"}\n\n'));
          },
        });
        return new Response(stream, { status: 200 });
      }));
      const off1 = api.subscribeEvents(() => undefined);
      await vi.advanceTimersByTimeAsync(100);
      off1();
      const statuses: boolean[] = [];
      const events: string[] = [];
      const off2 = api.subscribeEvents((e) => events.push(e.type), (ok) => statuses.push(ok));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(events).toContain('offer.created');
      expect(statuses[statuses.length - 1]).toBe(true);
      off2();
    } finally {
      vi.useRealTimers();
    }
  });
});
