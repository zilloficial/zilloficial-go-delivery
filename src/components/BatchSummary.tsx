import { brl } from '@/lib/format';

export interface BatchInfo {
  id: string;
  total_cents: number;
  payout_total_cents: number;
  settled: boolean;
  items: {
    id: string; code: string; status: string; queue_position: number | null;
    price_total_cents: number; courier_payout_cents: number;
    batch_deferred_at: string | null; batch_settled_at: string | null;
  }[];
}

const STATUS_LABEL: Record<string, string> = {
  courier_assigned: 'aceita', arrived_pickup: 'na coleta', picked_up: 'coletada',
  arrived_dropoff: 'no destino', returning: 'devolvendo', delivered: 'entregue',
  returned: 'devolvida', cancelled: 'cancelada',
};

/** Lote de entregas múltiplas: cada valor + total em destaque.
 *  Lojista: total reservado, débito único na última. Motoboy: total a receber no fim. */
export function BatchSummary({ batch, audience }: { batch: BatchInfo; audience: 'merchant' | 'courier' }) {
  const payable = batch.items.filter((i) => i.status !== 'cancelled' || i.batch_deferred_at);
  const values = payable.map((i) => brl(i.price_total_cents)).join(' + ');
  return (
    <div className="mb-4 rounded-3xl bg-brand-black p-5 text-white">
      <p className="text-sm text-white/60">
        {audience === 'merchant'
          ? `Lote de ${payable.length} entregas · total reservado dos seus créditos`
          : `Lote de ${payable.length} entregas · total que você recebe no fim`}
      </p>
      <p className="font-display text-4xl font-extrabold">
        {brl(audience === 'merchant' ? batch.total_cents : batch.payout_total_cents)}
      </p>
      <p className="mt-1 text-sm text-white/70">{values} = {brl(batch.total_cents)}</p>
      <ul className="mt-3 space-y-1 text-sm">
        {batch.items.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3">
            <span className={i.status === 'cancelled' && !i.batch_deferred_at ? 'text-white/40 line-through' : ''}>
              {i.queue_position ? `${i.queue_position}ª · ` : ''}{i.code} · {STATUS_LABEL[i.status] ?? i.status}
            </span>
            <span className="font-bold">{brl(i.price_total_cents)}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-white/60">
        {batch.settled
          ? audience === 'merchant'
            ? 'Acerto único já debitado dos seus créditos.'
            : 'Acerto único já creditado para você.'
          : audience === 'merchant'
            ? 'Valor reservado: o débito acontece uma única vez, ao confirmar a última entrega do lote.'
            : 'Você recebe o total de uma vez, ao confirmar a última entrega do lote.'}
      </p>
    </div>
  );
}
