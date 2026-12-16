import { asaas, centsToValue } from './asaas';
import { asaasConfigured } from './config';
import { one, query, tx } from './db';

/** Envia ao Asaas os estornos pendentes — portado de _shared/refunds.ts.
 *  Seguro para reexecutar (status + provider_refund_id). Sem Asaas, não faz nada. */
export async function processRefunds(deliveryId?: string): Promise<number> {
  if (!asaasConfigured()) return 0;
  // Processing antigo sem id do provedor: pode ter sido aceito antes da
  // queda do processo. Não repetir às cegas (risco de estorno dobrado);
  // marca para conferência manual no provedor.
  await tx(null, (db) => query(db,
    `update public.refunds set error = 'stale_processing_manual_check'
      where status = 'processing' and provider_refund_id is null
        and updated_at < now() - interval '15 minutes'`));
  const rows = await tx(null, (db) =>
    query<{ id: string; amount_cents: number; reason: string; provider_payment_id: string | null }>(
      db,
      `select r.id, r.amount_cents, r.reason, p.provider_payment_id
       from public.refunds r join public.payments p on p.id = r.payment_id
       where r.status in ('requested', 'failed') ${deliveryId ? 'and r.delivery_id = $1' : ''}
       limit 50`,
      deliveryId ? [deliveryId] : [],
    ),
  );
  let done = 0;
  for (const r of rows) {
    // trava otimista: só um processo muda requested/failed → processing
    const locked = await tx(null, (db) =>
      one(db, `update public.refunds set status = 'processing'
               where id = $1 and status in ('requested', 'failed') returning id`, [r.id]),
    );
    if (!locked) continue;
    try {
      const res = await asaas<{ id: string }>(`/payments/${r.provider_payment_id}/refund`, {
        method: 'POST',
        body: { value: centsToValue(r.amount_cents), description: r.reason.slice(0, 200) },
      });
      // a confirmação final chega pelo webhook PAYMENT_REFUNDED
      await tx(null, (db) =>
        query(db, 'update public.refunds set provider_refund_id = $2, error = null where id = $1',
          [r.id, res.id ?? r.provider_payment_id]),
      );
      done++;
    } catch (e) {
      await tx(null, (db) =>
        query(db, `update public.refunds set status = 'failed', error = $2 where id = $1`,
          [r.id, 'provider_error']),
      );
    }
  }
  return done;
}
