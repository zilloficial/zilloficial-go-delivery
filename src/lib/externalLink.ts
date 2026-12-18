/**
 * Links externos a partir do app instalado (PWA standalone no iPhone).
 *
 * Causa da "tela branca do navegador" ao sair e voltar: link com
 * target="_blank" dentro do PWA abre uma folha do Safari
 * (SFSafariViewController). Quando o link é universal (WhatsApp, Google
 * Maps, Waze), o iOS entrega para o aplicativo nativo e a folha do
 * Safari fica para trás EM BRANCO — ao voltar para a GOLEVA, o dono caía
 * nessa folha vazia ("Buscar ou digitar nome do site") em vez do app.
 *
 * Correção: no app instalado, link universal navega na própria vista
 * (location.assign): o iOS abre o aplicativo nativo direto, sem folha
 * em branco, e ao trocar de volta a GOLEVA continua na mesma tela, logado.
 * No navegador comum, mantém a aba nova (target="_blank").
 * Checkout/recibo (página web de verdade) não é link universal e
 * continua abrindo em folha/aba separada, sem perder o app.
 */
const UNIVERSAL_HOSTS = new Set([
  'wa.me',
  'api.whatsapp.com',
  'www.google.com',
  'maps.google.com',
  'waze.com',
  'www.waze.com',
]);

export function isStandalone(): boolean {
  try {
    return window.matchMedia('(display-mode: standalone)').matches
      || (navigator as unknown as { standalone?: boolean }).standalone === true;
  } catch { return false; }
}

/** Link que o iOS entrega para outro aplicativo (WhatsApp, Maps, Waze). */
export function isUniversalLink(href: string, origin = window.location.origin): boolean {
  try {
    const u = new URL(href, origin);
    if (u.origin === origin) return false;
    if (u.hostname === 'www.google.com') return u.pathname.startsWith('/maps');
    return UNIVERSAL_HOSTS.has(u.hostname);
  } catch { return false; }
}

/**
 * Abre link externo do jeito certo para o contexto.
 * Retorna true se tratou a abertura (quem chamou não deve navegar de novo).
 */
export function openExternal(
  href: string,
  opts: { standalone?: boolean; assign?: (url: string) => void; open?: (url: string) => void } = {},
): boolean {
  const standalone = opts.standalone ?? isStandalone();
  if (standalone && isUniversalLink(href)) {
    (opts.assign ?? ((url: string) => window.location.assign(url)))(href);
    return true;
  }
  (opts.open ?? ((url: string) => { window.open(url, '_blank', 'noopener'); }))(href);
  return true;
}

/**
 * Intercepta cliques em <a target="_blank"> de link universal dentro do
 * app instalado e troca a folha em branco do Safari pela entrega direta
 * ao aplicativo nativo. Fora do standalone, não mexe em nada.
 */
export function installExternalLinkGuard(
  doc: Document = document,
  standalone: () => boolean = isStandalone,
  assign: (url: string) => void = (url) => window.location.assign(url),
): () => void {
  const onClick = (e: MouseEvent) => {
    if (!standalone() || e.defaultPrevented || e.button !== 0) return;
    const anchor = (e.target as HTMLElement | null)?.closest?.('a[target="_blank"]') as HTMLAnchorElement | null;
    if (!anchor?.href || !isUniversalLink(anchor.href)) return;
    e.preventDefault();
    assign(anchor.href);
  };
  doc.addEventListener('click', onClick, true);
  return () => doc.removeEventListener('click', onClick, true);
}
