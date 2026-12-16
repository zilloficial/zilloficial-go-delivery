import type { FastifyInstance } from 'fastify';
import { capabilities } from '../config';
import { one, pool, query } from '../db';
import { vapidPublicKey } from '../push';
import { effectiveCommissionBps, getMonetizationConfig, modelName } from '../monetization';

export function publicRoutes(app: FastifyInstance): void {
  app.get('/health', async (_req, reply) => {
    try {
      await pool.query('select 1');
      return { ok: true, db: true };
    } catch {
      return reply.code(503).send({ ok: false, db: false });
    }
  });

  app.get('/capabilities', async () => capabilities(await vapidPublicKey()));

  // Zonas de dinâmica ativas (desenhadas pelo Super Admin) para os mapas.
  app.get('/zones', async () => {
    const zones = await query(pool,
      `select id, name, kind, center_lat, center_lng, radius_m, polygon,
              multiplier_bps, base_fare_cents, per_km_cents,
              dispatch_radius_initial_m, color, active
       from public.dynamics_zones where active order by created_at desc`);
    return { zones };
  });

  app.get('/pricing', async () => {
    const pricing = await one(
      pool,
      `select base_fare_cents, included_distance_m, per_km_cents, tier1_km,
              tier1_per_km_cents, tier2_per_km_cents, max_fare_cents, platform_fee_bps
       from public.pricing_settings where active`,
    );
    // Monetização vigente para a landing: comissão efetiva do modelo
    // (preservada no modelo atual; 0 no assinatura/GO) e mensalidade
    // com período grátis configurável pelo admin.
    const cfg = await getMonetizationConfig(pool);
    return {
      pricing: pricing ? { ...pricing, platform_fee_bps: effectiveCommissionBps(cfg) } : pricing,
      monetization_model: modelName(cfg.model),
      courier_subscription: {
        enabled: cfg.subscriptions_enabled,
        cents: cfg.subscription_price_cents,
        trial_enabled: cfg.trial_enabled,
        trial_days: cfg.trial_days,
      },
    };
  });

}
