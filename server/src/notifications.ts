// Central de notificações: rolagem contínua por cursor (created_at, id)
// e exclusão só da própria linha — broadcast cria uma linha por usuário,
// então apagar a sua nunca apaga a dos outros.

export interface NotificationCursor { createdAt: string; id: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Cursor da próxima leva; null na primeira. Inválido = null (começa do topo). */
export function parseNotificationCursor(q: Record<string, string | undefined>): NotificationCursor | null {
  const createdAt = q.before_created_at;
  const id = q.before_id;
  if (!createdAt || !id || !UUID_RE.test(id)) return null;
  const time = Date.parse(createdAt);
  if (Number.isNaN(time)) return null;
  return { createdAt: new Date(time).toISOString(), id };
}

/** Buscamos limit+1: a linha extra só diz se há mais, não vai para a tela. */
export function notificationPage<T extends { id: string; created_at: string | Date }>(
  rows: T[], limit: number,
): { notifications: T[]; has_more: boolean; next_cursor: NotificationCursor | null } {
  const hasMore = rows.length > limit;
  const notifications = hasMore ? rows.slice(0, limit) : rows;
  const last = notifications[notifications.length - 1];
  return {
    notifications,
    has_more: hasMore,
    next_cursor: hasMore && last
      ? { createdAt: new Date(last.created_at).toISOString(), id: last.id }
      : null,
  };
}
