/**
 * Gestos do mapa: no desktop (mouse/trackpad) a rodinha rola a página ou o
 * modal — nunca dá zoom no mapa e prende a rolagem (pedido do dono,
 * 2026-12-15). Zoom no desktop fica nos botões +/− e em Ctrl+rodinha
 * (padrão Google Maps). No toque nada muda: arrastar move o mapa e a
 * pinça dá zoom.
 */
export function isFinePointer(matchMedia: (q: string) => { matches: boolean }): boolean {
  try { return matchMedia('(pointer: fine)').matches; } catch { return false; }
}

/** Rodinha pura sobre o mapa = rolar a página; Ctrl+rodinha = zoom. */
export function wheelAction(e: { ctrlKey: boolean; metaKey?: boolean }): 'page' | 'zoom' {
  return e.ctrlKey || e.metaKey ? 'zoom' : 'page';
}
