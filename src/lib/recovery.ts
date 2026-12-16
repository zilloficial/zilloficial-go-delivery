/**
 * Recuperação de tela branca / build antigo em cache.
 *
 * Causa clássica: as telas são chunks lazy; depois de um deploy, a aba
 * aberta pede o chunk antigo (hash velho), recebe 404 e, sem error
 * boundary, o React desmonta tudo — tela branca até atualizar na mão.
 *
 * A recuperação limpa os caches do service worker, pede atualização do
 * SW e recarrega UMA vez buscando a versão nova (o HTML é network-first
 * no service worker). A trava por horário impede loop: se já recarregou
 * há pouco e quebrou de novo, mostra a tela de erro com botão manual
 * (que força a mesma limpeza) em vez de recarregar sem parar. A tela
 * "Algo travou" é só o último recurso.
 */
export const RELOAD_KEY = 'go:auto-reload-at';
export const RELOAD_COOLDOWN_MS = 30_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? '');
  return /chunk|dynamically imported module|importing a module script failed|failed to fetch.*\.js|loading css chunk|rendered more hooks|rendered fewer hooks|failed to load module script|mime type.*text\/html|expected a javascript/i.test(msg);
}

export function shouldAutoReload(lastAt: number | null, now: number): boolean {
  if (lastAt == null || !Number.isFinite(lastAt)) return true;
  return now - lastAt > RELOAD_COOLDOWN_MS;
}

/** Limpa caches do app shell e acorda o SW novo, sem desregistrar (push). */
export async function clearAppCaches(): Promise<void> {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch { /* sem Cache Storage: segue para o reload */ }
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(async (r) => {
        await r.update().catch(() => undefined);
        r.waiting?.postMessage({ type: 'SKIP_WAITING' });
      }));
    }
  } catch { /* SW indisponível: segue para o reload */ }
}

/**
 * Recarrega buscando a versão nova, limpando o cache antes.
 * false se a trava anti-loop barrar (aí quem chama mostra a tela de erro).
 * `force` ignora a trava — botão manual da tela de erro.
 */
export async function autoReloadOnce(now = Date.now(), force = false): Promise<boolean> {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY)) || null;
    if (!force && !shouldAutoReload(last, now)) return false;
    sessionStorage.setItem(RELOAD_KEY, String(now));
  } catch { /* sessionStorage indisponível: recarrega mesmo assim */ }
  await clearAppCaches();
  // replace com cache-bust: reload() comum pode servir o HTML velho do
  // cache HTTP/PWA e cair no mesmo chunk quebrado (loop de "Algo travou").
  const url = new URL(window.location.href);
  url.searchParams.set('go-reload', String(now));
  window.location.replace(url.toString());
  return true;
}
