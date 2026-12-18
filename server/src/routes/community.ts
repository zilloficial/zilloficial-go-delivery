import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import { pagination, parseBody, uuidParam } from './helpers';
import {
  audienceError, audienceForRole, averageStars, deliveryRatingTarget,
  type CommunityAudience,
} from '../community';

/**
 * Comunidade exclusiva por papel + avaliações (pedido do dono 2026-12-16).
 * O público da comunidade vem SEMPRE do papel do token: lojista só lê/post
 * na dos lojistas, motoboy só na dos motoboys. Admin modera as duas e vê
 * as avaliações (app e mútuas). O avaliado só vê a própria média.
 */
const Stars = z.number().int().min(1).max(5);
const Comment = z.string().trim().max(1000).optional();

// Nome público sem dado pessoal: loja (trade_name) ou nome do motoboy.
const AUTHOR_NAME = `case when p.role = 'merchant'
  then coalesce(m.trade_name, p.full_name) else p.full_name end`;

function ownAudience(req: FastifyRequest): CommunityAudience {
  const requested = (req.query as Record<string, string | undefined>)?.audience;
  const err = audienceError(req.user!.role, requested);
  if (err) throw new ApiError(403, 'community_forbidden', err);
  return audienceForRole(req.user!.role)!;
}

export function communityRoutes(app: FastifyInstance): void {
  const auth = { preHandler: requireAuth() };
  const admin = { preHandler: requireAuth('admin') };

  // ------------------------------------------------------------- comunidade
  app.get('/community/posts', auth, async (req) => {
    const audience = ownAudience(req);
    const { limit, offset } = pagination(req, 30, 100);
    return tx(req.user!.id, async (db) => {
      const posts = await query(db,
        `select cp.id, cp.title, cp.body, cp.created_at,
                ${AUTHOR_NAME} as author_name,
                (cp.author_id = $1) as mine,
                (select count(*)::int from public.community_post_likes l where l.post_id = cp.id) as likes,
                exists (select 1 from public.community_post_likes l
                         where l.post_id = cp.id and l.user_id = $1) as liked,
                (select count(*)::int from public.community_comments c
                  where c.post_id = cp.id and c.hidden_at is null) as comments
           from public.community_posts cp
           join public.profiles p on p.id = cp.author_id
           left join public.merchants m on m.id = cp.author_id
          where cp.audience = $2 and cp.hidden_at is null
          order by cp.created_at desc limit $3 offset $4`,
        [req.user!.id, audience, limit, offset]);
      return { audience, posts };
    });
  });

  app.post('/community/posts', auth, async (req, reply) => {
    const audience = ownAudience(req);
    const b = parseBody(z.object({
      title: z.string().trim().min(3).max(120),
      body: z.string().trim().min(3).max(2000),
    }), req);
    const post = await tx(req.user!.id, async (db) => {
      if (!(await hitRateLimit(db, `community-post:${req.user!.id}`, 10)))
        throw new ApiError(429, 'too_many_requests', 'Muitas publicações. Aguarde um minuto.');
      return one(db,
      `insert into public.community_posts(audience, author_id, title, body)
       values ($1, $2, $3, $4) returning id, title, body, created_at`,
      [audience, req.user!.id, b.title, b.body]);
    });
    return reply.code(201).send({ post });
  });

  // Post de outro público é invisível (404), não só proibido.
  async function visiblePost(req: FastifyRequest, audience: CommunityAudience) {
    const id = uuidParam(req);
    const post = await tx(req.user!.id, (db) => one<{ id: string; author_id: string }>(db,
      `select id, author_id from public.community_posts
        where id = $1 and audience = $2 and hidden_at is null`, [id, audience]));
    if (!post) throw new ApiError(404, 'post_not_found', 'Sugestão não encontrada.');
    return post;
  }

  app.post('/community/posts/:id/like', auth, async (req) => {
    const audience = ownAudience(req);
    const post = await visiblePost(req, audience);
    return tx(req.user!.id, async (db) => {
      const removed = await query(db,
        'delete from public.community_post_likes where post_id = $1 and user_id = $2 returning post_id',
        [post.id, req.user!.id]);
      if (!removed.length) {
        await query(db,
          'insert into public.community_post_likes(post_id, user_id) values ($1, $2) on conflict do nothing',
          [post.id, req.user!.id]);
      }
      const row = await one<{ likes: number }>(db,
        'select count(*)::int as likes from public.community_post_likes where post_id = $1', [post.id]);
      return { liked: !removed.length, likes: row?.likes ?? 0 };
    });
  });

  app.get('/community/posts/:id/comments', auth, async (req) => {
    const audience = ownAudience(req);
    const post = await visiblePost(req, audience);
    const comments = await tx(req.user!.id, (db) => query(db,
      `select c.id, c.body, c.is_go, c.created_at,
              case when c.is_go then 'Equipe GOLEVA' else ${AUTHOR_NAME} end as author_name,
              (c.author_id = $2) as mine
         from public.community_comments c
         join public.profiles p on p.id = c.author_id
         left join public.merchants m on m.id = c.author_id
        where c.post_id = $1 and c.hidden_at is null
        order by c.created_at asc limit 200`,
      [post.id, req.user!.id]));
    return { comments };
  });

  app.post('/community/posts/:id/comments', auth, async (req, reply) => {
    const audience = ownAudience(req);
    const post = await visiblePost(req, audience);
    const b = parseBody(z.object({ body: z.string().trim().min(1).max(1000) }), req);
    const comment = await tx(req.user!.id, async (db) => {
      if (!(await hitRateLimit(db, `community-comment:${req.user!.id}`, 30)))
        throw new ApiError(429, 'too_many_requests', 'Muitos comentários. Aguarde um minuto.');
      return one(db,
      `insert into public.community_comments(post_id, author_id, body)
       values ($1, $2, $3) returning id, body, is_go, created_at`,
      [post.id, req.user!.id, b.body]);
    });
    return reply.code(201).send({ comment });
  });

  app.delete('/community/posts/:id', auth, async (req) => {
    const audience = ownAudience(req);
    const post = await visiblePost(req, audience);
    if (post.author_id !== req.user!.id) {
      throw new ApiError(403, 'forbidden', 'Só quem publicou pode excluir a sugestão.');
    }
    await tx(req.user!.id, (db) => query(db,
      'delete from public.community_posts where id = $1 and author_id = $2',
      [post.id, req.user!.id]));
    return { ok: true };
  });

  // --------------------------------------------------------- avaliar o app
  app.get('/app-rating', auth, async (req) => {
    if (!audienceForRole(req.user!.role)) {
      throw new ApiError(403, 'forbidden', 'Avaliação do app é para lojistas e motoboys.');
    }
    const rating = await tx(req.user!.id, (db) => one(db,
      'select stars, comment, updated_at from public.app_ratings where user_id = $1',
      [req.user!.id]));
    return { rating };
  });

  app.put('/app-rating', auth, async (req) => {
    const role = audienceForRole(req.user!.role);
    if (!role) throw new ApiError(403, 'forbidden', 'Avaliação do app é para lojistas e motoboys.');
    const b = parseBody(z.object({ stars: Stars, comment: Comment }), req);
    const rating = await tx(req.user!.id, (db) => one(db,
      `insert into public.app_ratings(user_id, role, stars, comment)
       values ($1, $2, $3, $4)
       on conflict (user_id) do update
         set stars = excluded.stars, comment = excluded.comment, updated_at = now()
       returning stars, comment, updated_at`,
      [req.user!.id, role, b.stars, b.comment || null]));
    return { rating };
  });

  // ------------------------------------------------- avaliação mútua entrega
  app.get('/deliveries/:id/rating', auth, async (req) => {
    const id = uuidParam(req);
    return tx(req.user!.id, async (db) => {
      const delivery = await one<{ merchant_id: string; courier_id: string | null; status: string }>(db,
        'select merchant_id, courier_id, status from public.deliveries where id = $1', [id]);
      if (!delivery) throw new ApiError(404, 'delivery_not_found', 'Entrega não encontrada.');
      const target = deliveryRatingTarget(delivery, req.user!.id);
      if ('error' in target) return { can_rate: false, reason: target.error, rating: null };
      // Avaliação definitiva: já enviou, o formulário não volta e a nota
      // enviada não é devolvida para apagar/editar.
      const rating = await one(db,
        `select id from public.delivery_ratings
          where delivery_id = $1 and rater_id = $2`, [id, req.user!.id]);
      if (rating) return { can_rate: false, already_rated: true, rating: null };
      return { can_rate: true, already_rated: false, rating: null };
    });
  });

  app.put('/deliveries/:id/rating', auth, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ stars: Stars, comment: Comment }), req);
    return tx(req.user!.id, async (db) => {
      const delivery = await one<{ merchant_id: string; courier_id: string | null; status: string }>(db,
        'select merchant_id, courier_id, status from public.deliveries where id = $1', [id]);
      if (!delivery) throw new ApiError(404, 'delivery_not_found', 'Entrega não encontrada.');
      const target = deliveryRatingTarget(delivery, req.user!.id);
      if ('error' in target) throw new ApiError(403, 'rating_forbidden', target.error);
      // Definitiva: o primeiro envio vale. Reenvio igual é idempotente
      // (retry de rede); reenvio diferente é recusado, nunca sobrescreve.
      const rating = await one<{ stars: number; comment: string | null; updated_at: string }>(db,
        `insert into public.delivery_ratings(delivery_id, rater_id, ratee_id, rater_role, stars, comment)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (delivery_id, rater_id) do nothing
         returning stars, comment, updated_at`,
        [id, req.user!.id, target.rateeId, target.raterRole, b.stars, b.comment || null]);
      if (rating) return { rating };
      const existing = await one<{ stars: number; comment: string | null; updated_at: string }>(db,
        `select stars, comment, updated_at from public.delivery_ratings
          where delivery_id = $1 and rater_id = $2`, [id, req.user!.id]);
      if (existing && existing.stars === b.stars
        && (existing.comment ?? null) === (b.comment || null)) {
        return { rating: existing };
      }
      throw new ApiError(409, 'rating_already_sent',
        'Avaliação já enviada. Ela é definitiva e não pode ser apagada ou alterada.');
    });
  });

  // Avaliação enviada não se apaga — nem pelo autor.
  app.delete('/deliveries/:id/rating', auth, async () => {
    throw new ApiError(403, 'rating_definitive',
      'Avaliação já enviada é definitiva e não pode ser apagada ou alterada.');
  });

  // Própria média recebida: sem quem avaliou, sem comentários (anti-retaliação).
  app.get('/me/rating-summary', auth, async (req) => {
    const row = await tx(req.user!.id, (db) => one<{ total: number; count: number }>(db,
      `select coalesce(sum(stars), 0)::int as total, count(*)::int as count
         from public.delivery_ratings where ratee_id = $1`, [req.user!.id]));
    return {
      average: averageStars(row?.total ?? 0, row?.count ?? 0),
      count: row?.count ?? 0,
    };
  });

  // ------------------------------------------------------------------ Admin
  const adminTx = <T>(req: FastifyRequest, fn: (db: Parameters<Parameters<typeof tx>[1]>[0]) => Promise<T>) =>
    tx(req.user!.id, async (db) => {
      await query(db, "select public.require_admin('broadcast')");
      return fn(db);
    });

  app.get('/admin/community/posts', admin, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const audience = q.audience === 'merchant' || q.audience === 'courier' ? q.audience : null;
    const { limit, offset } = pagination(req, 50, 200);
    const posts = await adminTx(req, (db) => query(db,
      `select cp.id, cp.audience, cp.title, cp.body, cp.hidden_at, cp.created_at,
              ${AUTHOR_NAME} as author_name,
              (select count(*)::int from public.community_post_likes l where l.post_id = cp.id) as likes,
              (select count(*)::int from public.community_comments c where c.post_id = cp.id) as comments
         from public.community_posts cp
         join public.profiles p on p.id = cp.author_id
         left join public.merchants m on m.id = cp.author_id
        where ($1::text is null or cp.audience = $1)
        order by cp.created_at desc limit $2 offset $3`,
      [audience, limit, offset]));
    return { posts };
  });

  app.post('/admin/community/posts/:id/hide', admin, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ hidden: z.boolean() }), req);
    await adminTx(req, async (db) => {
      const rows = await query(db,
        `update public.community_posts
            set hidden_at = case when $2 then now() else null end,
                hidden_by = case when $2 then $3::uuid else null end,
                updated_at = now()
          where id = $1 returning id`, [id, b.hidden, req.user!.id]);
      if (!rows.length) throw new ApiError(404, 'post_not_found', 'Sugestão não encontrada.');
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, $2, 'community_posts', $3, $4::jsonb)`,
        [req.user!.id, b.hidden ? 'community.hide' : 'community.unhide', id, '{}']);
    });
    return { ok: true, hidden: b.hidden };
  });

  app.delete('/admin/community/posts/:id', admin, async (req) => {
    const id = uuidParam(req);
    await adminTx(req, async (db) => {
      const rows = await query(db,
        'delete from public.community_posts where id = $1 returning id', [id]);
      if (!rows.length) throw new ApiError(404, 'post_not_found', 'Sugestão não encontrada.');
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'community.delete', 'community_posts', $2, '{}'::jsonb)`,
        [req.user!.id, id]);
    });
    return { ok: true };
  });

  // Responder como GO no mural (comentário oficial, visível no público do post).
  app.post('/admin/community/posts/:id/reply', admin, async (req, reply) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ body: z.string().trim().min(1).max(1000) }), req);
    const comment = await adminTx(req, async (db) => {
      const post = await one(db, 'select id from public.community_posts where id = $1', [id]);
      if (!post) throw new ApiError(404, 'post_not_found', 'Sugestão não encontrada.');
      return one(db,
        `insert into public.community_comments(post_id, author_id, body, is_go)
         values ($1, $2, $3, true) returning id, body, is_go, created_at`,
        [id, req.user!.id, b.body]);
    });
    return reply.code(201).send({ comment });
  });

  app.get('/admin/app-ratings', admin, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const role = q.role === 'merchant' || q.role === 'courier' ? q.role : null;
    const { limit, offset } = pagination(req, 50, 200);
    return adminTx(req, async (db) => {
      const summary = await query<{ role: string; total: number; count: number }>(db,
        `select role, coalesce(sum(stars), 0)::int as total, count(*)::int as count
           from public.app_ratings group by role`);
      const ratings = await query(db,
        `select ar.stars, ar.comment, ar.role, ar.updated_at,
                ${AUTHOR_NAME} as author_name
           from public.app_ratings ar
           join public.profiles p on p.id = ar.user_id
           left join public.merchants m on m.id = ar.user_id
          where ($1::text is null or ar.role = $1)
          order by ar.updated_at desc limit $2 offset $3`,
        [role, limit, offset]);
      const byRole = (r: string) => {
        const s = summary.find((x) => x.role === r);
        return { average: averageStars(s?.total ?? 0, s?.count ?? 0), count: s?.count ?? 0 };
      };
      const allTotal = summary.reduce((a, s) => a + s.total, 0);
      const allCount = summary.reduce((a, s) => a + s.count, 0);
      return {
        summary: {
          all: { average: averageStars(allTotal, allCount), count: allCount },
          merchant: byRole('merchant'),
          courier: byRole('courier'),
        },
        ratings,
      };
    });
  });

  app.get('/admin/delivery-ratings', admin, async (req) => {
    const { limit, offset } = pagination(req, 50, 200);
    return adminTx(req, async (db) => {
      const ratings = await query(db,
        `select dr.id, dr.stars, dr.comment, dr.rater_role, dr.updated_at,
                d.code as delivery_code,
                case when rp.role = 'merchant' then coalesce(rm.trade_name, rp.full_name)
                     else rp.full_name end as rater_name,
                case when ep.role = 'merchant' then coalesce(em.trade_name, ep.full_name)
                     else ep.full_name end as ratee_name
           from public.delivery_ratings dr
           join public.deliveries d on d.id = dr.delivery_id
           join public.profiles rp on rp.id = dr.rater_id
           left join public.merchants rm on rm.id = dr.rater_id
           join public.profiles ep on ep.id = dr.ratee_id
           left join public.merchants em on em.id = dr.ratee_id
          order by dr.updated_at desc limit $1 offset $2`,
        [limit, offset]);
      const people = await query(db,
        `select ep.role,
                case when ep.role = 'merchant' then coalesce(em.trade_name, ep.full_name)
                     else ep.full_name end as name,
                round(avg(dr.stars)::numeric, 1)::float as average,
                count(*)::int as count
           from public.delivery_ratings dr
           join public.profiles ep on ep.id = dr.ratee_id
          left join public.merchants em on em.id = dr.ratee_id
          group by ep.id, ep.role, ep.full_name, em.trade_name
          order by average asc, count desc limit 100`);
      return { ratings, people };
    });
  });
}
