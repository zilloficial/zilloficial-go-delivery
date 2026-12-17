/**
 * Ciclo da chamada de corrida na tela do motoboy (pedido do dono
 * 2026-12-16): a tela de chamada aparece junto com o primeiro toque,
 * fica o tempo normal de tela, depois some e fica só o ponto/badge com
 * quantas corridas pendentes existem; passados 10 s, se ninguém aceitou,
 * a chamada volta a aparecer na tela com toque, repetindo enquanto a
 * corrida estiver pendente para ele.
 *
 * Causa do atraso antigo (toque primeiro, tela 5–7 s depois): o toque
 * disparava pela corrida pendente (my_pending_deliveries, raio máximo de
 * 10 km, aparece assim que o lojista solicita), mas o cartão só era
 * montado a partir da oferta com timer — e a oferta só é criada quando
 * o raio escalonado do despacho alcança o motoboy (3 km na hora, 6 km
 * aos 5 s, 10 km aos 10 s, com dispatch_tick a cada 2 s). Agora o
 * cartão nasce da própria corrida pendente, no mesmo instante do toque;
 * a oferta, quando chega, só confirma o mesmo cartão.
 */

/** Tempo normal de tela da chamada (mesma janela do timer da oferta). */
export const CALL_SCREEN_MS = 20_000;
/** Espera com só o badge antes de a chamada voltar à tela com toque. */
export const CALL_REALERT_MS = 10_000;

export type CallPhase = 'showing' | 'waiting';

/**
 * Fase do ciclo a partir de quando a chamada apareceu pela primeira vez:
 * 20 s na tela tocando, 10 s só o badge, e repete. Sem corrida pendente
 * elegível quem chama nem entra no ciclo.
 */
export function callPhase(startedAt: number, now: number = Date.now()): CallPhase {
  const cycle = CALL_SCREEN_MS + CALL_REALERT_MS;
  const elapsed = Math.max(0, now - startedAt) % cycle;
  return elapsed < CALL_SCREEN_MS ? 'showing' : 'waiting';
}

/** Segundos restantes da janela de tela atual (contagem do cartão). */
export function callScreenSecondsLeft(startedAt: number, now: number = Date.now()): number {
  const cycle = CALL_SCREEN_MS + CALL_REALERT_MS;
  const elapsed = Math.max(0, now - startedAt) % cycle;
  if (elapsed >= CALL_SCREEN_MS) return 0;
  return Math.max(0, Math.ceil((CALL_SCREEN_MS - elapsed) / 1000));
}

/** Segundos até o re-alerta voltar à tela (fase só-badge). */
export function callRealertSecondsLeft(startedAt: number, now: number = Date.now()): number {
  const cycle = CALL_SCREEN_MS + CALL_REALERT_MS;
  const elapsed = Math.max(0, now - startedAt) % cycle;
  if (elapsed < CALL_SCREEN_MS) return 0;
  return Math.max(0, Math.ceil((cycle - elapsed) / 1000));
}

/**
 * Corridas que ainda chamam este motoboy: pendentes menos as que ele
 * recusou explicitamente. Recusa nunca reabre a chamada nem conta no
 * badge, mesmo se a lista do servidor ainda trouxer a corrida por um
 * ciclo de polling.
 */
export function eligiblePending<T extends { delivery_id: string }>(
  pending: T[],
  rejectedIds: ReadonlySet<string>,
): T[] {
  return pending.filter((p) => !rejectedIds.has(p.delivery_id));
}

/** Texto do ponto/badge de pendentes. */
export function pendingBadgeLabel(count: number): string {
  return count === 1 ? '1 corrida pendente' : `${count} corridas pendentes`;
}
