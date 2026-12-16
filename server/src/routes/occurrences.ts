import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { hitRateLimit, one, query, tx } from '../db';
import { maybeEnqueueWooviCredit, processWooviCredits } from '../woovi';
import { ApiError } from '../errors';
import {
  canEscalateOccurrence, canResolveOccurrence, canSeeOccurrence,
  OCCURRENCE_REASONS, REASON_LABEL, RETURN_REASONS, type OccurrenceRow,
} from '../occurrences';
import { parseBody, uuidParam } from './helpers';

const CreateBody = z.object({
  delivery_id: z.string().uuid().optional(),
  reason: z.enum(OCCURRENCE_REASONS),
  description: z.string().max(1000).optional(),
});

async function audit(db: PoolClient, actor: string, action: string, id: string, data: unknown) {
  await query(db,
    `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
     values ($1, $2, 'occurrences', $3, $4::jsonb)`,
    [actor, action, id, JSON.stringify(data ?? {})]);
}

async function notify(db: PoolClient, userId: string, title: string, body: string, occurrenceId: string, deliveryId: string | null) {
  await query(db, 'select public.notify_user($1, $2, $3, $4, $5::jsonb)',
    [userId, 'occurrence', title, body,
     JSON.stringify({ occurrence_id: occurrenceId, delivery_id: deliveryId })]);
}

/** Suporte = equipe Admin ativa (super admin incluído). */
async function notifySupport(db: PoolClient, title: string, body: string, occurrenceId: string, deliveryId: string | null) {
  const admins = await query<{ user_id: string }>(db,
    'select user_id from public.admin_members where active');
  for (const a of admins) await notify(db, a.user_id, title, body, occurrenceId, deliveryId);
}

const SELECT = `select o.*, d.code as delivery_code, d.status as delivery_status,
    pm.full_name as merchant_name, pc.full_name as courier_name,
    (select count(*) from public.occurrence_messages m where m.occurrence_id = o.id)::int as messages_count
  from public.occurrences o
  left join public.deliveries d on d.id = o.delivery_id
  left join public.profiles pm on pm.id = o.merchant_id
  left join public.profiles pc on pc.id = o.courier_id`;

export function occurrenceRoutes(app: FastifyInstance): void {
  // Abrir: motoboy sempre numa corrida dele (vai ao lojista dela);
  // lojista numa corrida dele ou avulsa (vai direto ao suporte).
  app.post('/occurrences', { preHandler: requireAuth() }, async (req, reply) => {
    const uid = req.user!.id;
    const role = req.user!.role;
    if (role !== 'courier' && role !== 'merchant') {
      throw new ApiError(403, 'forbidden', 'Só motoboy e lojista abrem ocorrência.');
    }
    const b = parseBody(CreateBody, req);
    if (role === 'courier' && !b.delivery_id) {
      throw new ApiError(422, 'delivery_required', 'Ocorrência do motoboy é sempre de uma corrida.');
    }
    const created = await tx(uid, async (db) => {
      if (!(await hitRateLimit(db, `occurrence-create:${uid}`, 10)))
        throw new ApiError(429, 'too_many_requests', 'Muitas ocorrências. Aguarde um minuto.');
      let delivery: { id: string; code: string; merchant_id: string; courier_id: string | null; status: string } | null = null;
      if (b.delivery_id) {
        delivery = await one(db,
          'select id, code, merchant_id, courier_id, status from public.deliveries where id = $1 for update',
          [b.delivery_id]);
        const mine = delivery && (role === 'courier'
          ? delivery.courier_id === uid
          : delivery.merchant_id === uid);
        if (!mine) throw new ApiError(404, 'delivery_not_found', 'Entrega não encontrada.');
      }
      const target = role === 'courier' ? 'merchant' : 'support';
      const occ = await one<OccurrenceRow>(db,
        `insert into public.occurrences(delivery_id, opened_by, opened_by_role,
           merchant_id, courier_id, target, reason, description)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
        [b.delivery_id ?? null, uid, role,
         delivery?.merchant_id ?? (role === 'merchant' ? uid : null),
         delivery?.courier_id ?? (role === 'courier' ? uid : null),
         target, b.reason, b.description?.trim() || null]);
      await audit(db, uid, 'occurrence.create', occ!.id,
        { reason: b.reason, target, delivery_id: b.delivery_id ?? null });
      // Devolução: motivo de retorno depois da coleta volta para a loja
      // (transição existente); problema de moto antes da coleta reabre busca.
      let deliveryStatus: string | null = delivery?.status ?? null;
      if (role === 'courier' && delivery
          && (RETURN_REASONS.includes(b.reason) || b.reason === 'vehicle_problem' || b.reason === 'location_failure' || b.reason === 'other')) {
        const row = await one<{ status: string }>(db,
          'select public.courier_report_incident($1, $2, $3) as status',
          [delivery.id, b.reason, b.description ?? null]);
        deliveryStatus = row?.status ?? deliveryStatus;
      }
      const label = REASON_LABEL[b.reason];
      const where = delivery ? ` na corrida ${delivery.code}` : '';
      if (target === 'merchant') {
        await notify(db, delivery!.merchant_id, 'Ocorrência do motoboy',
          `${label}${where}. Toque para ver e responder.`, occ!.id, delivery!.id);
      } else {
        await notifySupport(db, 'Nova ocorrência de lojista',
          `${label}${where}. Toque para ver na fila de ocorrências.`, occ!.id, b.delivery_id ?? null);
      }
      return { occurrence: occ, delivery_status: deliveryStatus };
    });
    return reply.code(201).send(created);
  });

  // Minhas ocorrências (motoboy/lojista) ou fila do Admin.
  app.get('/occurrences', { preHandler: requireAuth() }, async (req) => {
    const uid = req.user!.id;
    const role = req.user!.role;
    const status = (req.query as Record<string, string | undefined>).status;
    const statusFilter = status && ['open', 'escalated', 'resolved', 'closed'].includes(status)
      ? status : null;
    return tx(uid, async (db) => {
      if (role === 'admin' || role === 'superadmin') {
        await query(db, "select public.require_admin('deliveries')");
        const occurrences = await query(db,
          `${SELECT} where o.target = 'support'
             ${statusFilter ? 'and o.status = $1' : ''} order by o.created_at desc limit 100`,
          statusFilter ? [statusFilter] : []);
        return { occurrences };
      }
      const occurrences = await query(db,
        `${SELECT} where (o.opened_by = $1 or o.merchant_id = $1 or o.courier_id = $1)
           ${statusFilter ? 'and o.status = $2' : ''} order by o.created_at desc limit 100`,
        statusFilter ? [uid, statusFilter] : [uid]);
      return { occurrences };
    });
  });

  app.get('/occurrences/:id', { preHandler: requireAuth() }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    const role = req.user!.role;
    return tx(uid, async (db) => {
      if (role === 'admin' || role === 'superadmin') {
        await query(db, "select public.require_admin('deliveries')");
      }
      const occurrence = await one<OccurrenceRow>(db, `${SELECT} where o.id = $1`, [id]);
      if (!occurrence || !canSeeOccurrence(occurrence, uid, role)) {
        throw new ApiError(404, 'occurrence_not_found', 'Ocorrência não encontrada.');
      }
      const messages = await query(db,
        `select m.*, p.full_name as author_name from public.occurrence_messages m
          left join public.profiles p on p.id = m.author_id
          where m.occurrence_id = $1 order by m.created_at`, [id]);
      return { occurrence, messages };
    });
  });

  // Conversa simples na ocorrência: participantes + suporte quando escalada.
  app.post('/occurrences/:id/messages', { preHandler: requireAuth() }, async (req, reply) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    const role = req.user!.role;
    const b = parseBody(z.object({ body: z.string().trim().min(1).max(1000) }), req);
    const message = await tx(uid, async (db) => {
      if (!(await hitRateLimit(db, `occurrence-msg:${uid}`, 30)))
        throw new ApiError(429, 'too_many_requests', 'Muitas mensagens. Aguarde um minuto.');
      if (role === 'admin' || role === 'superadmin') {
        await query(db, "select public.require_admin('deliveries')");
      }
      const occ = await one<OccurrenceRow>(db,
        'select * from public.occurrences where id = $1 for update', [id]);
      if (!occ || !canSeeOccurrence(occ, uid, role)) {
        throw new ApiError(404, 'occurrence_not_found', 'Ocorrência não encontrada.');
      }
      if (occ.status === 'resolved' || occ.status === 'closed') {
        throw new ApiError(409, 'occurrence_closed', 'Esta ocorrência já foi encerrada.');
      }
      const authorRole = role === 'admin' || role === 'superadmin' ? 'admin' : role;
      const msg = await one(db,
        `insert into public.occurrence_messages(occurrence_id, author_id, author_role, body)
         values ($1, $2, $3, $4) returning *`, [id, uid, authorRole, b.body]);
      await query(db, 'update public.occurrences set updated_at = now() where id = $1', [id]);
      await audit(db, uid, 'occurrence.message', id, {});
      const others = [occ.opened_by, occ.merchant_id, occ.courier_id]
        .filter((x): x is string => !!x && x !== uid);
      for (const other of [...new Set(others)]) {
        await notify(db, other, 'Resposta na ocorrência', b.body.slice(0, 120), id, occ.delivery_id);
      }
      if (occ.target === 'support' && authorRole !== 'admin') {
        await notifySupport(db, 'Resposta na ocorrência', b.body.slice(0, 120), id, occ.delivery_id);
      }
      return msg;
    });
    return reply.code(201).send({ message });
  });

  // Lojista não resolveu: escala para o super admin/suporte com histórico.
  app.post('/occurrences/:id/escalate', { preHandler: requireAuth('merchant') }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      const occ = await one<OccurrenceRow>(db,
        'select * from public.occurrences where id = $1 for update', [id]);
      if (!occ || occ.merchant_id !== uid) {
        throw new ApiError(404, 'occurrence_not_found', 'Ocorrência não encontrada.');
      }
      if (!canEscalateOccurrence(occ, uid, 'merchant')) {
        throw new ApiError(409, 'cannot_escalate', 'Esta ocorrência não pode ser escalada agora.');
      }
      const updated = await one<OccurrenceRow>(db,
        `update public.occurrences set target = 'support', status = 'escalated',
           escalated_by = $2, escalated_at = now(), updated_at = now()
          where id = $1 returning *`, [id, uid]);
      await audit(db, uid, 'occurrence.escalate', id, {});
      await notifySupport(db, 'Ocorrência escalada pelo lojista',
        `${REASON_LABEL[occ.reason as keyof typeof REASON_LABEL] ?? 'Ocorrência'} — o lojista não resolveu e pediu o suporte.`,
        id, occ.delivery_id);
      if (occ.courier_id && occ.courier_id !== uid) {
        await notify(db, occ.courier_id, 'Ocorrência escalada',
          'O lojista passou sua ocorrência para o suporte da GO Delivery.', id, occ.delivery_id);
      }
      return { occurrence: updated };
    });
  });

  // Resolver: lojista (enquanto está com ele) ou suporte/Admin.
  app.post('/occurrences/:id/resolve', { preHandler: requireAuth() }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    const role = req.user!.role;
    return tx(uid, async (db) => {
      if (role === 'admin' || role === 'superadmin') {
        await query(db, "select public.require_admin('deliveries')");
      }
      const occ = await one<OccurrenceRow>(db,
        'select * from public.occurrences where id = $1 for update', [id]);
      if (!occ || !canSeeOccurrence(occ, uid, role)) {
        throw new ApiError(404, 'occurrence_not_found', 'Ocorrência não encontrada.');
      }
      if (!canResolveOccurrence(occ, uid, role)) {
        throw new ApiError(409, 'cannot_resolve', 'Você não pode encerrar esta ocorrência agora.');
      }
      const updated = await one<OccurrenceRow>(db,
        `update public.occurrences set status = 'resolved', resolved_by = $2,
           resolved_at = now(), updated_at = now() where id = $1 returning *`, [id, uid]);
      await audit(db, uid, 'occurrence.resolve', id, {});
      const others = [occ.opened_by, occ.merchant_id, occ.courier_id]
        .filter((x): x is string => !!x && x !== uid);
      for (const other of [...new Set(others)]) {
        await notify(db, other, 'Ocorrência resolvida',
          'A ocorrência foi encerrada. Toque para ver o histórico.', id, occ.delivery_id);
      }
      return { occurrence: updated };
    });
  });

  // Motoboy confirma a devolução na loja: encerra devolvida, debita o
  // lojista e paga o motoboy igual (sem estorno automático).
  app.post('/deliveries/:id/confirm-return-courier', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    await tx(req.user!.id, async (db) => {
      await query(db, 'select public.courier_confirm_return($1)', [id]);
      await maybeEnqueueWooviCredit(db, id).catch(() => false);
    });
    void processWooviCredits({ deliveryId: id, force: true }).catch(() => undefined);
    return { ok: true, status: 'returned' };
  });
}
