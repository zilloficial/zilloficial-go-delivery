import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.45.4';
import { asaas, centsToValue } from './asaas.ts';

/** Envia ao Asaas os estornos pendentes. Seguro para reexecutar (status + provider_refund_id). */
export async function processRefunds(db: SupabaseClient, deliveryId?: string): Promise<number> {
  let q = db.from('refunds').select('id, payment_id, amount_cents, reason, payments(provider_payment_id)').in('status', ['requested', 'failed']).limit(50);
  if (deliveryId) q = q.eq('delivery_id', deliveryId);
  const { data: rows } = await q;
  let done = 0;
  for (const r of rows ?? []) {
    // trava otimista: só um processo muda requested → processing
    const { data: locked } = await db.from('refunds').update({ status: 'processing' }).eq('id', r.id).in('status', ['requested', 'failed']).select('id').maybeSingle();
    if (!locked) continue;
    try {
      // deno-lint-ignore no-explicit-any
      const providerId = (r as any).payments?.provider_payment_id;
      const res = await asaas<{ id: string }>(`/payments/${providerId}/refund`, {
        method: 'POST', body: { value: centsToValue(r.amount_cents), description: r.reason.slice(0, 200) },
      });
      // a confirmação final chega pelo webhook PAYMENT_REFUNDED
      await db.from('refunds').update({ provider_refund_id: res.id ?? providerId, error: null }).eq('id', r.id);
      done++;
    } catch (e) {
      await db.from('refunds').update({ status: 'failed', error: (e as Error).message }).eq('id', r.id);
    }
  }
  return done;
}
