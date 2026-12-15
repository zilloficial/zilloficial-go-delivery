import type { FastifyInstance } from 'fastify';
import { capabilities } from '../config';
import { one, pool } from '../db';
import { vapidPublicKey } from '../push';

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

  app.get('/pricing', async () => {
    const pricing = await one(
      pool,
      `select base_fare_cents, included_distance_m, per_km_cents, platform_fee_bps
       from public.pricing_settings where active`,
    );
    return { pricing };
  });

}
