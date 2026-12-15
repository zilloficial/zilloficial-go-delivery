/**
 * Recuperação de tela branca.
 *
 * Causa clássica: as telas são chunks lazy; depois de um deploy, a aba
 * aberta pede o chunk antigo (hash velho), recebe 404 e, sem error
 * boundary, o React desmonta tudo — tela branca até atualizar na mão.
 *
 * A recuperação recarrega UMA vez buscando a versão nova (o HTML é
 * network-first no service worker). A trava por horário impede loop:
 * se já recarregou há pouco e quebrou de novo, mostra a tela de erro
 * com botão manual em vez de recarregar sem parar.
 */
export const RELOAD_KEY = 'go:auto-reload-at';
export const RELOAD_COOLDOWN_MS = 30_000;

export function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? '');
  return /chunk|dynamically imported module|importing a module script failed|failed to fetch.*\.js|loading css chunk/i.test(msg);
}

export function shouldAutoReload(lastAt: number | null, now: number): boolean {
  if (lastAt == null || !Number.isFinite(lastAt)) return true;
  return now - lastAt > RELOAD_COOLDOWN_MS;
}

/** Recarrega buscando a versão nova; false se a trava anti-loop barrar. */
export function autoReloadOnce(now = Date.now()): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY)) || null;
    if (!shouldAutoReload(last, now)) return false;
    sessionStorage.setItem(RELOAD_KEY, String(now));
  } catch { /* sessionStorage indisponível: recarrega mesmo assim */ }
  window.location.reload();
  return true;
}
