/**
 * Encaixe (snap) do painel inferior arrastável da home do motoboy.
 * O painel segue o dedo; ao soltar, encaixa no ponto mais próximo —
 * ou no próximo ponto na direção do movimento se foi um arrasto
 * rápido (flick), mesmo soltando longe do encaixe.
 */
export type PanelSnap = 'min' | 'mid' | 'full';

/** Velocidade (px/ms) a partir da qual o soltar vira flick. */
export const PANEL_FLICK_VELOCITY = 0.45;

export interface PanelSnapHeights {
  min: number;
  mid: number;
  full: number;
}

export function clampPanelHeight(height: number, heights: PanelSnapHeights): number {
  return Math.min(heights.full, Math.max(heights.min, height));
}

/**
 * Decide o encaixe ao soltar o arrasto.
 * `velocity` em px/ms, positiva = dedo descendo (painel encolhendo).
 */
export function snapPanel(
  height: number,
  velocity: number,
  heights: PanelSnapHeights,
): PanelSnap {
  const order: PanelSnap[] = ['min', 'mid', 'full'];
  if (velocity <= -PANEL_FLICK_VELOCITY) {
    // Flick para cima: próximo encaixe acima da altura atual.
    return order.find((s) => heights[s] > height + 1) ?? 'full';
  }
  if (velocity >= PANEL_FLICK_VELOCITY) {
    // Flick para baixo: próximo encaixe abaixo da altura atual.
    return [...order].reverse().find((s) => heights[s] < height - 1) ?? 'min';
  }
  // Soltou devagar: encaixe mais próximo.
  return order.reduce((best, s) =>
    Math.abs(heights[s] - height) < Math.abs(heights[best] - height) ? s : best,
  'min' as PanelSnap);
}

/** Clique na alça (sem arrastar): alterna expandir/minimizar. */
export function nextPanelSnapOnTap(current: PanelSnap): PanelSnap {
  return current === 'full' ? 'min' : 'full';
}
