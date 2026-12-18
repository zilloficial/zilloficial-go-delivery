// Lote de entregas múltiplas (regra do Zill, 2026-12-17): entregador que
// sai com várias entregas do mesmo lojista recebe referente a cada uma —
// soma os valores (8 + 12 + 15 = 35; 3 × 8 = 24). Os créditos ficam
// reservados pelo total desde a confirmação, mas o débito do lojista e o
// crédito ao entregador acontecem UMA vez, ao confirmar a última entrega
// do lote. Cancelada por desvio/prazo sai do total; devolvida entra.

export interface BatchItem {
  code: string;
  status: string;
  price_total_cents: number;
  courier_payout_cents: number;
}

export const BATCH_ACTIVE_STATUSES = [
  'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning',
] as const;

export function batchTotals(items: BatchItem[]): {
  count: number; totalCents: number; payoutTotalCents: number; payableCount: number;
} {
  const payable = items.filter((i) => i.status !== 'cancelled');
  return {
    count: items.length,
    payableCount: payable.length,
    totalCents: payable.reduce((s, i) => s + i.price_total_cents, 0),
    payoutTotalCents: payable.reduce((s, i) => s + i.courier_payout_cents, 0),
  };
}

/** Só acerta quando não resta entrega ativa do lote (a última confirmou). */
export function shouldSettleBatch(items: BatchItem[]): boolean {
  return !items.some((i) => (BATCH_ACTIVE_STATUSES as readonly string[]).includes(i.status));
}

export function batchSummaryText(items: BatchItem[]): string {
  const payable = items.filter((i) => i.status !== 'cancelled');
  return payable.map((i) => (i.price_total_cents / 100).toFixed(2).replace('.', ',')).join(' + ');
}
