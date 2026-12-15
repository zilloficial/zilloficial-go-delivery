/**
 * Modo Prévia do Super Admin: ver as mudanças novas (atrás das feature
 * flags de useFeatureReleased) no próprio perfil, antes de clicar em
 * "Atualizar" em Admin › Versão do app. Lojista/motoboy continuam na
 * versão publicada; usuário comum nunca entra em prévia.
 *
 * A flag mora no aparelho, amarrada à conta do Super Admin e ao build
 * atual: outro usuário no mesmo aparelho não herda a prévia, e um deploy
 * novo depois de publicar não reativa a prévia sozinho (é preciso clicar
 * em "Ver prévia" de novo). Ao publicar, a prévia desliga sozinha.
 */

export interface PreviewState {
  userId: string;
  buildId: string;
}

const PREVIEW_KEY = 'go-delivery.preview';
export const PREVIEW_EVENT = 'go-delivery:preview-change';

export function parsePreview(raw: string | null | undefined): PreviewState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<PreviewState>;
    if (typeof v?.userId === 'string' && v.userId && typeof v?.buildId === 'string' && v.buildId)
      return { userId: v.userId, buildId: v.buildId };
  } catch { /* registro inválido: sem prévia */ }
  return null;
}

/** Prévia vale só para aquela conta, naquele build. */
export function isPreviewFor(
  state: PreviewState | null | undefined,
  userId: string | null | undefined,
  buildId: string,
): boolean {
  return !!state && !!userId && state.userId === userId && state.buildId === buildId;
}

export function readPreview(): PreviewState | null {
  try { return parsePreview(localStorage.getItem(PREVIEW_KEY)); } catch { return null; }
}

function emit() {
  try { window.dispatchEvent(new Event(PREVIEW_EVENT)); } catch { /* sem window (teste) */ }
}

export function writePreview(state: PreviewState): void {
  try { localStorage.setItem(PREVIEW_KEY, JSON.stringify(state)); } catch { /* sem storage */ }
  emit();
}

export function clearPreview(): void {
  try { localStorage.removeItem(PREVIEW_KEY); } catch { /* sem storage */ }
  emit();
}
