import { asaas, centsToValue } from './asaas';
import { asaasConfigured, env } from './config';
import { one, query, tx } from './db';
import { processRefunds } from './refunds';
import { runAutoRenewals, sweepSubscriptionNotifications } from './subscription';

/**
 * Workers internos (substituem pg_cron + Edge Function cron-jobs):
 *   dispatch_tick              a cada 5 s
 *   limpeza de tokens vencidos a cada 10 min (ganho entra no saldo na hora)
 *   estornos (Asaas)           a cada 5 min, só com Asaas configurado
 *   repasses semanais (Pix)    checagem horária, só com PAYOUTS_ENABLED=true
 *     e Asaas; idempotente por período (reserve_payout), então rodar de novo
 *     na mesma semana não duplica. Período = semana anterior (seg–dom).
 * Cada job tem trava anti-sobreposição; erros são logados, nunca derrubam a API.
 */
const PIX_TYPES: Record<string, string> = { cpf: 'CPF', cnpj: 'CNPJ', email: 'EMAIL', phone: 'PHONE', evp: 'EVP' };

async function runPayouts(log: (m: string) => void): Promise<void> {
  if (!asaasConfigured() || env('PAYOUTS_ENABLED') !== 'true') return;
  const now = new Date();
  const dow = (now.getUTCDay() + 6) % 7;
  const thisMonday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - dow));
  const start = new Date(thisMonday.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  const end = new Date(thisMonday.getTime() - 86400000).toISOString().slice(0, 10);

  const wallets = await tx(null, (db) =>
    query<{ courier_id: string }>(db, 'select courier_id from public.wallets where available_cents > 0'));
  for (const w of wallets) {
    const payoutId = await tx(null, async (db) => {
      const row = await one<{ id: string | null }>(
        db, 'select public.reserve_payout($1, $2, $3) as id', [w.courier_id, start, end]);
      return row?.id ?? null;
    });
    if (!payoutId) continue;
    const detail = await tx(null, async (db) => {
      const payout = await one<{ amount_cents: number }>(db, 'select amount_cents from public.payouts where id = $1', [payoutId]);
      const courier = await one<{ pix_key: string; pix_key_type: string }>(
        db, 'select pix_key, pix_key_type from public.couriers where id = $1', [w.courier_id]);
      return { payout, courier };
    });
    try {
      const t = await asaas<{ id: string }>('/transfers', {
        method: 'POST',
        body: {
          value: centsToValue(detail.payout!.amount_cents),
          operationType: 'PIX',
          pixAddressKey: detail.courier!.pix_key,
          pixAddressKeyType: PIX_TYPES[detail.courier!.pix_key_type],
          description: `GO Delivery repasse ${start} a ${end}`,
          externalReference: payoutId,
        },
      });
      await tx(null, (db) => query(db, 'update public.payouts set provider_transfer_id = $2 where id = $1', [payoutId, t.id]));
    } catch (e) {
      log(`repasse ${payoutId} falhou: ${(e as Error).message}`);
      await tx(null, (db) => query(db, 'select public.fail_payout($1, $2)', [payoutId, (e as Error).message]));
    }
  }
}

export function startWorkers(log: (msg: string) => void): void {
  const job = (name: string, intervalMs: number, fn: () => Promise<void>) => {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await fn();
      } catch (e) {
        log(`worker ${name}: ${(e as Error).message}`);
      } finally {
        running = false;
      }
    };
    const timer = setInterval(() => void tick(), intervalMs);
    timer.unref();
    void tick();
  };

  job('dispatch_tick', 5_000, async () => {
    await tx(null, (db) => query(db, 'select public.dispatch_tick()'));
  });
  job('cleanup_tokens', 10 * 60_000, async () => {
    await tx(null, async (db) => {
      await query(db, `delete from public.refresh_tokens where expires_at < now() - interval '7 days'`);
      await query(db, `delete from public.password_reset_tokens where expires_at < now() - interval '7 days'`);
    });
  });
  job('refunds', 5 * 60_000, async () => {
    await processRefunds();
  });
  job('payouts', 60 * 60_000, async () => {
    await runPayouts(log);
  });
  // Assinatura do entregador: avisos 7/3/1 dias, vencimento/vencida
  // (sem duplicar), bloqueio de vencida e renovação automática.
  job('subscriptions', 10 * 60_000, async () => {
    await tx(null, (db) => sweepSubscriptionNotifications(db));
    await runAutoRenewals(log);
  });
  log('workers internos ativos (dispatch 5s, limpeza 10min, estornos 5min, repasses 1h, assinaturas 10min)');
}
