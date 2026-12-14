import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { one, query, tx } from '../db';
import { ApiError } from '../errors';
import { digits, pagination, parseBody } from './helpers';

export function merchantRoutes(app: FastifyInstance): void {
  app.get('/merchant/me', { preHandler: requireAuth('merchant') }, async (req) => {
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      const merchant = await one(db, 'select * from public.merchants where id = $1', [uid]);
      const profile = await one(db, 'select * from public.profiles where id = $1', [uid]);
      const address = await one(db, 'select * from public.merchant_default_address()');
      return { merchant, profile, address };
    });
  });

  // Whitelist espelhando os grants de coluna originais (asaas_customer_id fora).
  app.patch('/merchant/me', { preHandler: requireAuth('merchant') }, async (req) => {
    const b = parseBody(z.object({
      trade_name: z.string().trim().min(2).max(120).optional(),
      legal_name: z.string().trim().max(200).nullable().optional(),
      cnpj: z.string().transform(digits).pipe(z.string().regex(/^\d{14}$/)).nullable().optional(),
      segment: z.string().trim().max(120).nullable().optional(),
      logo_path: z.string().max(300).nullable().optional(),
      business_phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).nullable().optional(),
    }), req);
    if (b.logo_path && !b.logo_path.startsWith(`${req.user!.id}/`)) {
      throw new ApiError(400, 'invalid_path', 'Logo inválida.');
    }
    const merchant = await tx(req.user!.id, (db) =>
      one(db,
        `update public.merchants set
           trade_name = coalesce($2, trade_name),
           legal_name = case when $3::boolean then $4 else legal_name end,
           cnpj = case when $5::boolean then $6 else cnpj end,
           segment = case when $7::boolean then $8 else segment end,
           logo_path = case when $9::boolean then $10 else logo_path end,
           business_phone = case when $11::boolean then $12 else business_phone end
         where id = $1 returning *`,
        [req.user!.id, b.trade_name ?? null,
         b.legal_name !== undefined, b.legal_name ?? null,
         b.cnpj !== undefined, b.cnpj ?? null,
         b.segment !== undefined, b.segment ?? null,
         b.logo_path !== undefined, b.logo_path ?? null,
         b.business_phone !== undefined, b.business_phone ?? null]));
    return { merchant };
  });

  app.put('/merchant/me/address', { preHandler: requireAuth('merchant') }, async (req) => {
    const b = parseBody(z.object({
      cep: z.string().transform(digits).pipe(z.string().regex(/^\d{8}$/)),
      street: z.string().min(1).max(200),
      number: z.string().min(1).max(20),
      district: z.string().min(1).max(120),
      city: z.string().min(1).max(120),
      state: z.string().regex(/^[A-Za-z]{2}$/),
      complement: z.string().max(120).optional(),
      reference: z.string().max(200).optional(),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    }), req);
    const address = await tx(req.user!.id, async (db) => {
      await query(db, 'select public.merchant_save_default_address($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [b.cep, b.street, b.number, b.district, b.city, b.state,
         b.complement ?? null, b.reference ?? null, b.lat, b.lng]);
      return one(db, 'select * from public.merchant_default_address()');
    });
    return { address };
  });

  // Só a QUANTIDADE de motoboys disponíveis, nunca posições (available_couriers_near).
  app.get('/merchant/available-couriers', { preHandler: requireAuth('merchant') }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const lat = Number(q.lat);
    const lng = Number(q.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new ApiError(400, 'invalid_points', 'Informe lat/lng válidos.');
    }
    const radius = q.radius_m ? Number(q.radius_m) : 5000;
    const row = await tx(req.user!.id, (db) =>
      one<{ count: number }>(db, 'select public.available_couriers_near($1, $2, $3) as count', [lat, lng, radius]));
    return { count: row?.count ?? 0 };
  });

  app.get('/merchant/payments', { preHandler: requireAuth('merchant') }, async (req) => {
    const { limit, offset } = pagination(req, 50);
    const payments = await tx(req.user!.id, (db) =>
      query(db,
        `select p.*, d.code as delivery_code, d.recipient_name, d.dropoff_district
         from public.payments p join public.deliveries d on d.id = p.delivery_id
         where p.merchant_id = $1 order by p.created_at desc limit $2 offset $3`,
        [req.user!.id, limit, offset]));
    return { payments };
  });
}
