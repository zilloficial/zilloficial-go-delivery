// Tarefas agendadas protegidas por CRON_SECRET (chamadas pelo pg_cron via pg_net ou por um agendador externo)
//   POST /cron-jobs?task=refunds   → reenvia estornos pendentes
//   POST /cron-jobs?task=payouts   → repasse semanal via Pix (Asaas /transfers)
import { env, handler, HttpError, json, safeEqual, serviceClient } from '../_shared/http.ts';
import { asaas, centsToValue } from '../_shared/asaas.ts';
import { processRefunds } from '../_shared/refunds.ts';

const PIX_TYPES: Record<string, string> = { cpf: 'CPF', cnpj: 'CNPJ', email: 'EMAIL', phone: 'PHONE', evp: 'EVP' };

Deno.serve(handler(async (req) => {
  const secret = env('CRON_SECRET');
  if (!secret || !safeEqual(req.headers.get('x-cron-secret') ?? '', secret)) throw new HttpError(401, 'unauthorized');
  const task = new URL(req.url).searchParams.get('task');
  const db = serviceClient();

  if (task === 'refunds') return json(req, { processed: await processRefunds(db) });

  if (task === 'payouts') {
    if (env('PAYOUTS_ENABLED') !== 'true') throw new HttpError(503, 'integration_not_configured', 'Repasses desativados (PAYOUTS_ENABLED)');
    // período: semana anterior (segunda a domingo)
    const now = new Date();
    const dow = (now.getUTCDay() + 6) % 7;
    const thisMonday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - dow));
    const start = new Date(thisMonday.getTime() - 7 * 86400000).toISOString().slice(0, 10);
    const end = new Date(thisMonday.getTime() - 86400000).toISOString().slice(0, 10);

    const { data: wallets } = await db.from('wallets').select('courier_id').gt('available_cents', 0);
    const results: Array<{ courier: string; status: string }> = [];
    for (const w of wallets ?? []) {
      const { data: payoutId, error } = await db.rpc('reserve_payout', { p_courier: w.courier_id, p_period_start: start, p_period_end: end });
      if (error || !payoutId) { results.push({ courier: w.courier_id, status: error ? 'error' : 'skipped' }); continue; }
      const { data: payout } = await db.from('payouts').select('*').eq('id', payoutId).single();
      const { data: courier } = await db.from('couriers').select('pix_key, pix_key_type').eq('id', w.courier_id).single();
      try {
        const t = await asaas<{ id: string }>('/transfers', {
          method: 'POST',
          body: {
            value: centsToValue(payout.amount_cents),
            operationType: 'PIX',
            pixAddressKey: courier!.pix_key,
            pixAddressKeyType: PIX_TYPES[courier!.pix_key_type],
            description: `GO Delivery repasse ${start} a ${end}`,
            externalReference: payout.id,
          },
        });
        await db.from('payouts').update({ provider_transfer_id: t.id }).eq('id', payout.id);
        results.push({ courier: w.courier_id, status: 'sent' });
      } catch (e) {
        await db.rpc('fail_payout', { p_payout: payout.id, p_error: (e as Error).message });
        results.push({ courier: w.courier_id, status: 'failed' });
      }
    }
    return json(req, { period: { start, end }, results });
  }
  throw new HttpError(400, 'unknown_task');
}));
