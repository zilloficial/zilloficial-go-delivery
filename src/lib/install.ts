/** Instalação do PWA no clique de cadastro (lojista/entregador).
 *  Regra do Zill (2026-12-17): ao clicar para se cadastrar, oferecer
 *  instalar o app na hora, facilitando ao máximo, sem bloquear o
 *  cadastro. Recusa vale só para a sessão: no próximo acesso oferece
 *  de novo. Já instalado (standalone) nunca vê o aviso. */

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

declare global {
  interface Window {
    __goInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

export type InstallPlatform = 'ios' | 'android' | 'outro';

export function installPlatform(ua: string): InstallPlatform {
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  // iPad moderno se apresenta como Mac, mas tem toque.
  if (/macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1) return 'ios';
  if (/android/i.test(ua)) return 'android';
  return 'outro';
}

export function isStandalone(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches
      || (navigator as unknown as { standalone?: boolean }).standalone === true;
  } catch { return false; }
}

const SESSION_REFUSED_KEY = 'go-install-signup-refused';

export function installRefusedThisSession(): boolean {
  try { return sessionStorage.getItem(SESSION_REFUSED_KEY) === '1'; } catch { return false; }
}

export function rememberInstallRefusal(): void {
  try { sessionStorage.setItem(SESSION_REFUSED_KEY, '1'); } catch { /* sem storage */ }
}

/** Só os cliques de cadastro (lojista/entregador) disparam o aviso. */
export function isSignupPath(pathname: string): boolean {
  return pathname === '/cadastro/lojista' || pathname === '/cadastro/entregador';
}

export function shouldOfferInstall(opts: {
  standalone: boolean;
  refusedThisSession: boolean;
}): boolean {
  return !opts.standalone && !opts.refusedThisSession;
}

/** Captura o evento o quanto antes (main.tsx chama isto): o Chrome
 *  dispara beforeinstallprompt uma vez só, e quem monta depois
 *  perderia o prompt nativo de um toque. */
export function captureInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    window.__goInstallPrompt = event as BeforeInstallPromptEvent;
    window.dispatchEvent(new Event('go-install-prompt-ready'));
  });
  window.addEventListener('appinstalled', () => {
    window.__goInstallPrompt = null;
    window.dispatchEvent(new Event('go-app-installed'));
  });
}

export function capturedInstallPrompt(): BeforeInstallPromptEvent | null {
  return window.__goInstallPrompt ?? null;
}
