/**
 * "Adicionar entrega na mesma rota" (regra do Zill, 2026-12-17): o lojista
 * pode acrescentar uma entrega nova para o entregador que já aceitou uma
 * dele, desde que o destino novo fique na mesma rota — ou seja, o trecho
 * adicional que a rota combinada (coleta → destinos na melhor ordem) ganha
 * em relação à rota já cobrada é pequeno.
 *
 * Tolerância padrão: até 1 km a mais OU 20% da rota original, o que for
 * maior (configurável no Admin › Dinâmica). Preço da adicionada: tabela de
 * distância aplicada ao TRECHO ADICIONAL (com o mínimo da tabela) — o
 * lojista não paga duas vezes o trecho que já pagou, e o entregador recebe
 * pelo desvio real, nunca roda de graça.
 */

export interface SameRouteInput {
  /** Rota já cobrada: coleta → destino atual (metros). */
  baseDistanceM: number;
  /** Coleta → destino novo → destino atual (metros). */
  viaNewFirstM: number;
  /** Coleta → destino atual → destino novo (metros). */
  viaAnchorFirstM: number;
  /** Tolerância absoluta de trecho adicional (metros). */
  maxExtraM: number;
  /** Tolerância percentual da rota original (ex.: 20 = 20%). */
  maxExtraPct: number;
}

export interface SameRouteResult {
  sameRoute: boolean;
  /** Trecho adicional da melhor ordem (metros, nunca negativo). */
  extraM: number;
  /** Quanto de trecho adicional é tolerado nesta rota (metros). */
  allowedExtraM: number;
  /** Distância da rota combinada na melhor ordem (metros). */
  combinedDistanceM: number;
  /** Onde a adicionada entra em relação à entrega atual. */
  insertion: 'before_anchor' | 'after_anchor';
}

export const SAME_ROUTE_DEFAULTS = { maxExtraM: 1000, maxExtraPct: 20 };

export function evaluateSameRoute(input: SameRouteInput): SameRouteResult {
  const base = Math.max(0, Math.round(input.baseDistanceM));
  const viaNewFirst = Math.max(0, Math.round(input.viaNewFirstM));
  const viaAnchorFirst = Math.max(0, Math.round(input.viaAnchorFirstM));
  const insertion = viaNewFirst <= viaAnchorFirst ? 'before_anchor' : 'after_anchor';
  const combinedDistanceM = Math.min(viaNewFirst, viaAnchorFirst);
  const extraM = Math.max(0, combinedDistanceM - base);
  const allowedExtraM = Math.max(
    Math.max(0, Math.round(input.maxExtraM)),
    Math.round((base * Math.max(0, input.maxExtraPct)) / 100),
  );
  return {
    sameRoute: extraM <= allowedExtraM,
    extraM,
    allowedExtraM,
    combinedDistanceM,
    insertion,
  };
}

/**
 * Ordem planejada da fila do entregador com a adicionada inserida antes ou
 * depois da entrega âncora. Quem já está com o relógio correndo não é
 * movido de lugar na prática: o relógio/desvio seguem a perna iniciada
 * (leg_started_at), a posição aqui é a ordem de entrega planejada.
 */
export function insertIntoQueue(
  activeIdsInOrder: string[],
  anchorId: string,
  newId: string,
  insertion: 'before_anchor' | 'after_anchor',
): string[] {
  const ids = activeIdsInOrder.filter((id) => id !== newId);
  const anchorIdx = ids.indexOf(anchorId);
  if (anchorIdx < 0) return [...ids, newId];
  const at = insertion === 'before_anchor' ? anchorIdx : anchorIdx + 1;
  return [...ids.slice(0, at), newId, ...ids.slice(at)];
}
