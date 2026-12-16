// Rolagem contínua da central de notificações + deslizar para excluir.
// Lógica pura, testável sem tela.

export interface FeedItem { id: string; read_at: string | null }

/** Junta a próxima leva sem duplicar (tempo real pode ter trazido alguma). */
export function mergeNotificationPage<T extends FeedItem>(current: T[], page: T[]): T[] {
  const seen = new Set(current.map((n) => n.id));
  return [...current, ...page.filter((n) => !seen.has(n.id))];
}

/** Largura do botão Excluir escondido atrás da linha. */
export const SWIPE_DELETE_WIDTH = 88;
/** Deslizou mais que isso, o botão fica aberto; menos, volta fechado. */
export const SWIPE_OPEN_THRESHOLD = 40;

export function clampSwipe(dx: number): number {
  return Math.max(-SWIPE_DELETE_WIDTH, Math.min(0, dx));
}

/** Posição final ao soltar: aberto (-88) ou fechado (0). */
export function swipeSnap(dx: number): number {
  return dx <= -SWIPE_OPEN_THRESHOLD ? -SWIPE_DELETE_WIDTH : 0;
}

/** Badge depois de excluir: só cai se a excluída estava não lida. */
export function unreadAfterDelete(unread: number, item: FeedItem | undefined): number {
  return item && !item.read_at ? Math.max(0, unread - 1) : unread;
}
