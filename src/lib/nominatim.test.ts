import { describe, expect, it, vi, beforeEach } from 'vitest';
import { clearNominatimCache, nominatimCacheSize, nominatimGet } from './nominatim';

describe('nominatimGet (política do servidor público)', () => {
  beforeEach(() => { clearNominatimCache(); vi.restoreAllMocks(); });

  it('cacheia: mesma consulta não repete a requisição', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => [{ lat: '-12.5' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const p = new URLSearchParams({ q: 'Sorriso MT' });
    await nominatimGet('/search', p);
    await nominatimGet('/search', p);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(nominatimCacheSize()).toBe(1);
  });

  it('serializa chamadas distintas (fila, sem rajada)', async () => {
    const order: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      order.push(url);
      return { ok: true, json: async () => [] };
    }));
    await Promise.all([
      nominatimGet('/search', new URLSearchParams({ q: 'a' })),
      nominatimGet('/search', new URLSearchParams({ q: 'b' })),
    ]);
    expect(order[0]).toContain('q=a');
    expect(order[1]).toContain('q=b');
  });
});
