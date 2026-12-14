import type { FastifyInstance } from 'fastify';
import { optionalUser } from '../auth';
import { capabilities } from '../config';
import { one, pool, query, tx } from '../db';

export function publicRoutes(app: FastifyInstance): void {
  app.get('/health', async (_req, reply) => {
    try {
      await pool.query('select 1');
      return { ok: true, db: true };
    } catch {
      return reply.code(503).send({ ok: false, db: false });
    }
  });

  app.get('/capabilities', async () => capabilities());

  app.get('/pricing', async () => {
    const pricing = await one(
      pool,
      `select base_fare_cents, included_distance_m, per_km_cents, platform_fee_bps
       from public.pricing_settings where active`,
    );
    return { pricing };
  });

  // Banners ativos para quem está vendo (visitante, lojista ou motoboy)
  app.get('/banners', async (req) => {
    const user = await optionalUser(req);
    const viewer = !user ? 'anon' : user.role;
    const banners = await tx(user?.id ?? null, (db) => query(db, 'select id, title, subtitle, image_path, cta_label, link_url from public.visible_banners($1)', [viewer]));
    return { banners };
  });
}
