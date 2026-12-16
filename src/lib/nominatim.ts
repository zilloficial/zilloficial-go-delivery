/**
 * Nominatim público (OpenStreetMap) dentro da política de uso:
 * - SEM autocomplete: quem chama busca só ao confirmar (Enter/botão).
 * - No máximo 1 requisição/segundo neste cliente (fila global).
 * - Cache de resultados (sessão) — mesma consulta não repete.
 * - Identificação: o navegador envia o Referer do app (User-Agent não é
 *   configurável no browser); a atribuição © OpenStreetMap fica no mapa.
 * Trocar de provedor = mudar NOMINATIM_URL (VITE_NOMINATIM_URL).
 */
const NOMINATIM_URL =
  (import.meta.env.VITE_NOMINATIM_URL as string | undefined) || 'https://nominatim.openstreetmap.org';

const cache = new Map<string, unknown>();
let lastAt = 0;
let queue: Promise<unknown> = Promise.resolve();

export function nominatimCacheSize(): number { return cache.size; }
export function clearNominatimCache(): void { cache.clear(); }

/** GET serializado (≥1,1 s entre chamadas) com cache por URL. */
export function nominatimGet<T>(path: string, params: URLSearchParams, signal?: AbortSignal): Promise<T | null> {
  const url = `${NOMINATIM_URL}${path}?${params}`;
  if (cache.has(url)) return Promise.resolve(cache.get(url) as T);
  const run = async (): Promise<T | null> => {
    if (cache.has(url)) return cache.get(url) as T;
    const wait = Math.max(0, lastAt + 1100 - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    lastAt = Date.now();
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const data = (await res.json()) as T;
    cache.set(url, data);
    return data;
  };
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}
