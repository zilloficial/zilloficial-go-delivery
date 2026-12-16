import { query, tx } from './db';
import { closeDueCycles } from './payouts';
import { processRefunds } from './refunds';
import { runAutoRenewals, sweepSubscriptionNotifications } from './subscription';
import { processIntegrationWebhooks } from './routes/integration';

/**
 * Workers internos (substituem pg_cron + Edge Function cron-jobs):
 *   dispatch_tick              a cada 2 s (raio abre em 5/10 s; oferta rápida)
 *   limpeza de tokens vencidos a cada 10 min (ganho entra no saldo na hora)
 *   estornos (Asaas)           a cada 5 min, só com Asaas configurado
 *   repasse semanal            checagem horária: fecha o ciclo vencido e
 *     congela o devido por motoboy (idempotente). O Pix é MANUAL, feito
 *     pelo Admin no app InfinitePay e confirmado no painel — decisão do
 *     dono, sem split/automático. Repasses antigos via Asaas em
 *     processamento continuam concluindo pelo webhook.
 *   assinaturas                a cada 10 min
 * Cada job tem trava anti-sobreposição; erros são logados, nunca derrubam a API.
 */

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

  job('dispatch_tick', 2_000, async () => {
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
    const closed = await tx(null, (db) => closeDueCycles(db));
    if (closed.length) {
      log(`repasse: ${closed.length} ciclo(s) fechado(s), `
        + `total R$ ${(closed.reduce((a, c) => a + c.amount_cents, 0) / 100).toFixed(2)} a repassar`);
    }
  });
  // Assinatura do entregador: avisos 7/3/1 dias, vencimento/vencida
  // (sem duplicar), bloqueio de vencida e renovação automática.
  job('subscriptions', 10 * 60_000, async () => {
    await tx(null, (db) => sweepSubscriptionNotifications(db));
    await runAutoRenewals(log);
  });
  // Webhook de status para o sistema de pedidos do lojista (assinado, retry).
  job('integration_webhooks', 60_000, async () => {
    await processIntegrationWebhooks();
  });
  log('workers internos ativos (dispatch 2s, limpeza 10min, estornos 5min, fechamento de repasse 1h, assinaturas 10min)');
}
