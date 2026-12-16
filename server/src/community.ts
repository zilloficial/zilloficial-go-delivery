/**
 * Comunidade por papel + avaliações (pedido do dono 2026-12-16).
 * Regras puras, testáveis sem banco:
 * - Comunidade é exclusiva por papel: o público vem do papel do token,
 *   nunca do cliente. Lojista não lê nem posta na dos motoboys e vice-versa.
 * - Avaliação do app: uma por usuário, editável, só o Admin vê.
 * - Avaliação mútua: só entre as partes de uma entrega concluída/devolvida.
 */
export type CommunityAudience = 'merchant' | 'courier';

export const audienceForRole = (role: string): CommunityAudience | null =>
  role === 'merchant' || role === 'courier' ? role : null;

/** Cliente pedindo outro público é recusado; sem pedir, vale o do papel. */
export function audienceError(role: string, requested?: string | null): string | null {
  const own = audienceForRole(role);
  if (!own) return 'A comunidade é só para lojistas e motoboys.';
  if (requested && requested !== own) {
    return own === 'merchant'
      ? 'A comunidade dos lojistas é exclusiva: você não acessa a dos motoboys.'
      : 'A comunidade dos motoboys é exclusiva: você não acessa a dos lojistas.';
  }
  return null;
}

export const validStars = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 5;

export interface DeliveryParties {
  merchant_id: string;
  courier_id: string | null;
  status: string;
}

/**
 * Quem pode avaliar quem numa entrega: só as duas partes, só depois de
 * concluída ou devolvida. Devolve o avaliado ou o motivo da recusa.
 */
export function deliveryRatingTarget(
  delivery: DeliveryParties, userId: string,
): { rateeId: string; raterRole: CommunityAudience } | { error: string } {
  if (!['delivered', 'returned'].includes(delivery.status)) {
    return { error: 'A avaliação abre quando a entrega é concluída.' };
  }
  if (!delivery.courier_id) return { error: 'Esta entrega não teve motoboy.' };
  if (userId === delivery.merchant_id) return { rateeId: delivery.courier_id, raterRole: 'merchant' };
  if (userId === delivery.courier_id) return { rateeId: delivery.merchant_id, raterRole: 'courier' };
  return { error: 'Só quem participou da entrega pode avaliar.' };
}

/** Média com uma casa, ou null sem avaliações. */
export const averageStars = (sum: number, count: number): number | null =>
  count > 0 ? Math.round((sum / count) * 10) / 10 : null;
