import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import { parseBody, uuidParam } from './helpers';
import {
  isWithinSupportHours, parseSupportHours, supportHoursLabel, supportWelcomeMessage,
  type SupportHours,
} from '../support';

/**
 * Canal de suporte com chat ao vivo (pedido do dono 2026-12-16).
 * Lojista e motoboy falam direto com a plataforma; atende o plantonista
 * cadastrado pelo super admin (permissão 'support' da equipe — cadastro
 * em Equipe, convite com 'support' só o super admin cria/renova/revoga).
 * Fila: aguardando -> em atendimento (plantonista assume) -> encerrada.
 * Privacidade: conversa só do dono e de quem tem a permissão de suporte;
 * super admin vê tudo (require_admin já libera superadmin em qualquer área).
 */

const MessageBody = z.object({ body: z.string().trim().min(1).max(2000) });

async function loadHours(db: PoolClient): Promise<SupportHours> {
  const row = await one<{ value: unknown }>(db,
    `select value from public.app_settings where key = 'support_hours'`);
  return parseSupportHours(row?.value);
}

const hoursPayload = (h: SupportHours) => ({
  hours: h, label: supportHoursLabel(h), within_hours: isWithinSupportHours(h),
});

/** Identificação de quem está falando: nome + loja (lojista) ou papel. */
const CONVERSATION_SELECT = `
  select c.id, c.user_id, c.user_role, c.status, c.assigned_to,
         c.last_message_at, c.created_at, c.closed_at,
         p.full_name as user_name, m.trade_name as store_name,
         ap.full_name as assigned_name,
         (select body from public.support_messages sm
           where sm.conversation_id = c.id order by sm.created_at desc, sm.id desc limit 1) as last_body,
         (select count(*)::int from public.support_messages sm
           where sm.conversation_id = c.id and sm.sender_kind = 'support'
             and (c.user_last_read_at is null or sm.created_at > c.user_last_read_at)) as user_unread,
         (select count(*)::int from public.support_messages sm
           where sm.conversation_id = c.id and sm.sender_kind = 'user'
             and (c.support_last_read_at is null or sm.created_at > c.support_last_read_at)) as support_unread
    from public.support_conversations c
    join public.profiles p on p.id = c.user_id
    left join public.merchants m on m.id = c.user_id
    left join public.profiles ap on ap.id = c.assigned_to`;

async function messagesOf(db: PoolClient, conversationId: string) {
  return query(db,
    `select sm.id, sm.sender_id, sm.sender_kind, sm.body, sm.created_at,
            p.full_name as sender_name
       from public.support_messages sm
       left join public.profiles p on p.id = sm.sender_id
      where sm.conversation_id = $1
      order by sm.created_at asc, sm.id asc
      limit 500`, [conversationId]);
}

function supportTx<T>(req: FastifyRequest, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  return tx(req.user!.id, async (db) => {
    await query(db, `select public.require_admin('support')`);
    return fn(db);
  });
}

export function supportRoutes(app: FastifyInstance): void {
  const user = { preHandler: requireAuth() };
  const admin = { preHandler: requireAuth('admin') };

  // ---------------------------------------------------------- usuário
  // Minha conversa (aberta ou a última encerrada) + histórico + horário.
  app.get('/support', user, async (req) => {
    if (req.user!.role !== 'merchant' && req.user!.role !== 'courier') {
      throw new ApiError(403, 'forbidden_role', 'O chat de suporte é para lojistas e motoboys.');
    }
    return tx(req.user!.id, async (db) => {
      const conversation = await one(db,
        `${CONVERSATION_SELECT} where c.user_id = $1
          order by (c.status <> 'closed') desc, c.last_message_at desc limit 1`,
        [req.user!.id]);
      const h = await loadHours(db);
      return {
        conversation,
        messages: conversation ? await messagesOf(db, conversation.id as string) : [],
        ...hoursPayload(h),
      };
    });
  });

  app.get('/support/unread', user, async (req) => tx(req.user!.id, async (db) => {
    const row = await one<{ unread: number }>(db,
      `select count(*)::int as unread from public.support_messages sm
         join public.support_conversations c on c.id = sm.conversation_id
        where c.user_id = $1 and sm.sender_kind = 'support'
          and (c.user_last_read_at is null or sm.created_at > c.user_last_read_at)`,
      [req.user!.id]);
    return { unread: row?.unread ?? 0 };
  }));

  app.post('/support/messages', user, async (req, reply) => {
    if (req.user!.role !== 'merchant' && req.user!.role !== 'courier') {
      throw new ApiError(403, 'forbidden_role', 'O chat de suporte é para lojistas e motoboys.');
    }
    const b = parseBody(MessageBody, req);
    const me = req.user!;
    const result = await tx(me.id, async (db) => {
      if (!(await hitRateLimit(db, `support-msg:${me.id}`, 30))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas mensagens. Aguarde um minuto e tente de novo.');
      }
      let conversation = await one<{ id: string; status: string; assigned_to: string | null }>(db,
        `select id, status, assigned_to from public.support_conversations
          where user_id = $1 and status <> 'closed' for update`, [me.id]);
      let created = false;
      if (!conversation) {
        conversation = await one(db,
          `insert into public.support_conversations(user_id, user_role)
           values ($1, $2) returning id, status, assigned_to`, [me.id, me.role]);
        created = true;
        const h = await loadHours(db);
        await query(db,
          `insert into public.support_messages(conversation_id, sender_kind, body)
           values ($1, 'system', $2)`, [conversation!.id, supportWelcomeMessage(h)]);
      }
      const message = await one(db,
        `insert into public.support_messages(conversation_id, sender_id, sender_kind, body)
         values ($1, $2, 'user', $3) returning id, sender_id, sender_kind, body, created_at`,
        [conversation!.id, me.id, b.body]);
      await query(db,
        `update public.support_conversations
            set last_message_at = now(), user_last_read_at = now()
          where id = $1`, [conversation!.id]);
      // Avisa o plantão (push + central): quem assumiu, ou todos com a
      // permissão de suporte enquanto ninguém assumiu.
      const profile = await one<{ full_name: string; trade_name: string | null }>(db,
        `select p.full_name, m.trade_name from public.profiles p
           left join public.merchants m on m.id = p.id where p.id = $1`, [me.id]);
      const who = me.role === 'merchant'
        ? `${profile?.trade_name ?? profile?.full_name} (lojista)`
        : `${profile?.full_name} (motoboy)`;
      await query(db,
        `insert into public.notifications(user_id, type, title, body, data)
         select a.user_id, 'support_message', $2, $3,
                jsonb_build_object('conversation_id', $1::text, 'link', '/admin/suporte')
           from public.admin_members a
           join public.profiles p on p.id = a.user_id
          where a.active and p.deleted_at is null and p.blocked_at is null
            and (a.is_superadmin or 'support' = any(a.permissions))
            and ($4::uuid is null or a.user_id = $4)`,
        [conversation!.id,
         created ? `Nova conversa de suporte: ${who}` : `Suporte: ${who} respondeu`,
         b.body.slice(0, 160), conversation!.assigned_to]);
      return { conversation_id: conversation!.id, created, message };
    });
    return reply.code(201).send(result);
  });

  app.post('/support/read', user, async (req) => {
    await tx(req.user!.id, (db) => query(db,
      `update public.support_conversations set user_last_read_at = now()
        where user_id = $1 and status <> 'closed'`, [req.user!.id]));
    return { ok: true };
  });

  // ------------------------------------------------- plantão (suporte)
  app.get('/admin/support/conversations', admin, async (req) => {
    const status = (req.query as { status?: string }).status;
    const filter = status === 'waiting' || status === 'active' || status === 'closed' ? status : null;
    return supportTx(req, async (db) => ({
      conversations: await query(db,
        `${CONVERSATION_SELECT}
          where ($1::text is null or c.status = $1)
          order by case c.status when 'waiting' then 0 when 'active' then 1 else 2 end,
                   c.last_message_at desc
          limit 200`, [filter]),
      counts: await one(db,
        `select count(*) filter (where status = 'waiting')::int as waiting,
                count(*) filter (where status = 'active')::int as active,
                count(*) filter (where status = 'closed')::int as closed,
                coalesce(sum((select count(*) from public.support_messages sm
                               where sm.conversation_id = c.id and sm.sender_kind = 'user'
                                 and (c.support_last_read_at is null
                                      or sm.created_at > c.support_last_read_at))), 0)::int as unread
           from public.support_conversations c where c.status <> 'closed'`),
      ...hoursPayload(await loadHours(db)),
    }));
  });

  app.get('/admin/support/conversations/:id', admin, async (req) => {
    const id = uuidParam(req);
    return supportTx(req, async (db) => {
      const conversation = await one(db, `${CONVERSATION_SELECT} where c.id = $1`, [id]);
      if (!conversation) throw new ApiError(404, 'not_found', 'Conversa não encontrada.');
      await query(db,
        `update public.support_conversations set support_last_read_at = now() where id = $1`, [id]);
      return { conversation, messages: await messagesOf(db, id) };
    });
  });

  // Assumir: fila -> em atendimento com o plantonista logado. Quem já
  // assumiu não é trocado em silêncio (só super admin transfere).
  app.post('/admin/support/conversations/:id/assign', admin, async (req) => {
    const id = uuidParam(req);
    const me = req.user!.id;
    return supportTx(req, async (db) => {
      const c = await one<{ status: string; assigned_to: string | null }>(db,
        `select status, assigned_to from public.support_conversations where id = $1 for update`, [id]);
      if (!c) throw new ApiError(404, 'not_found', 'Conversa não encontrada.');
      if (c.status === 'closed') throw new ApiError(409, 'conversation_closed', 'Esta conversa já foi encerrada.');
      if (c.assigned_to && c.assigned_to !== me
          && !await one(db, 'select 1 where public.is_superadmin()')) {
        throw new ApiError(409, 'already_assigned', 'Outro plantonista já assumiu esta conversa.');
      }
      const conversation = await one(db,
        `update public.support_conversations
            set status = 'active', assigned_to = $2, support_last_read_at = now()
          where id = $1 returning id, status, assigned_to`, [id, me]);
      return { conversation };
    });
  });

  app.post('/admin/support/conversations/:id/messages', admin, async (req, reply) => {
    const id = uuidParam(req);
    const b = parseBody(MessageBody, req);
    const me = req.user!.id;
    const result = await supportTx(req, async (db) => {
      const c = await one<{ user_id: string; status: string; assigned_to: string | null }>(db,
        `select user_id, status, assigned_to from public.support_conversations where id = $1 for update`, [id]);
      if (!c) throw new ApiError(404, 'not_found', 'Conversa não encontrada.');
      if (c.status === 'closed') throw new ApiError(409, 'conversation_closed', 'Esta conversa já foi encerrada. Reabra para responder.');
      // Responder assume a conversa se ainda estava na fila.
      await query(db,
        `update public.support_conversations
            set status = 'active',
                assigned_to = coalesce(assigned_to, $2),
                last_message_at = now(), support_last_read_at = now()
          where id = $1`, [id, me]);
      const message = await one(db,
        `insert into public.support_messages(conversation_id, sender_id, sender_kind, body)
         values ($1, $2, 'support', $3) returning id, sender_id, sender_kind, body, created_at`,
        [id, me, b.body]);
      const sender = await one<{ full_name: string }>(db,
        'select full_name from public.profiles where id = $1', [me]);
      await query(db,
        `insert into public.notifications(user_id, type, title, body, data)
         values ($1, 'support_message', $2, $3,
                 jsonb_build_object('conversation_id', $4::text))`,
        [c.user_id, `Suporte GOLEVA: ${sender?.full_name ?? 'plantonista'} respondeu`,
         b.body.slice(0, 160), id]);
      return { message };
    });
    return reply.code(201).send(result);
  });

  app.post('/admin/support/conversations/:id/close', admin, async (req) => {
    const id = uuidParam(req);
    const me = req.user!.id;
    return supportTx(req, async (db) => {
      const c = await one<{ user_id: string; status: string }>(db,
        `select user_id, status from public.support_conversations where id = $1 for update`, [id]);
      if (!c) throw new ApiError(404, 'not_found', 'Conversa não encontrada.');
      if (c.status === 'closed') return { ok: true, already_closed: true };
      await query(db,
        `insert into public.support_messages(conversation_id, sender_kind, body)
         values ($1, 'system', 'Conversa encerrada pelo suporte. Se precisar de novo, é só mandar outra mensagem por aqui.')`, [id]);
      await query(db,
        `update public.support_conversations
            set status = 'closed', closed_at = now(), closed_by = $2,
                last_message_at = now(), support_last_read_at = now()
          where id = $1`, [id, me]);
      await query(db,
        `insert into public.notifications(user_id, type, title, body, data)
         values ($1, 'support_message', 'Suporte GOLEVA: conversa encerrada',
                 'Sua conversa com o suporte foi encerrada. Se precisar, abra o chat e mande outra mensagem.',
                 jsonb_build_object('conversation_id', $2::text))`,
        [c.user_id, id]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id)
         values ($1, 'support.close', 'support_conversations', $2)`, [me, id]);
      return { ok: true };
    });
  });

  // Horário de suporte: só super admin configura.
  app.put('/admin/support/hours', admin, async (req) => {
    const b = parseBody(z.object({
      enabled: z.boolean(),
      days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
      start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }), req);
    const hours = parseSupportHours(b);
    return tx(req.user!.id, async (db) => {
      if (!await one(db, 'select 1 where public.is_superadmin()')) {
        throw new ApiError(403, 'forbidden_permission', 'Somente o Super Admin configura o horário de suporte.');
      }
      await query(db,
        `insert into public.app_settings(key, value) values ('support_hours', $1::jsonb)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [JSON.stringify(hours)]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'support.hours', 'app_settings', 'support_hours', $2::jsonb)`,
        [req.user!.id, JSON.stringify(hours)]);
      return hoursPayload(hours);
    });
  });
}
