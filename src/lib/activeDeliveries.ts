// Entregas em andamento do motoboy: aceitas e ainda não concluídas.
// Ficam sempre no topo da aba Entregas para ele reabrir a corrida
// (endereço/rota/botões) sem depender da notificação.
export const COURIER_ACTIVE_STATUSES = [
  'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning',
] as const;

export interface ActiveRow {
  status: string;
  created_at: string;
  queue_position?: number | null;
}

export function isCourierActive(status: string): boolean {
  return (COURIER_ACTIVE_STATUSES as readonly string[]).includes(status);
}

/** Filtra as em andamento e ordena pela fila (queue_position quando
 * existir; senão, pela ordem de criação — a mais antiga é a da vez). */
export function pickActiveDeliveries<T extends ActiveRow>(rows: T[]): T[] {
  return rows
    .filter((r) => isCourierActive(r.status))
    .sort((a, b) => {
      const qa = a.queue_position ?? Number.MAX_SAFE_INTEGER;
      const qb = b.queue_position ?? Number.MAX_SAFE_INTEGER;
      if (qa !== qb) return qa - qb;
      return a.created_at.localeCompare(b.created_at);
    });
}
