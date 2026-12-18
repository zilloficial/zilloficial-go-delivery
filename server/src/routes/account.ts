import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashPassword, requireAuth } from '../auth';
import { one, query, tx } from '../db';
import { ApiError } from '../errors';
import { isAllowedPushEndpoint } from '../push';
import { removeFileFromDisk, sanitizePath } from '../uploads';
import { digits, pagination, parseBody } from './helpers';
import { isValidCpf } from '../cpf';
import { notificationPage, parseNotificationCursor } from '../notifications';

export function accountRoutes(app: FastifyInstance): void {
  app.get('/me', { preHandler: requireAuth(undefined, { allowBlocked: true }) }, async (req) => {
    const profile = await tx(req.user!.id, (db) =>
      one(db, 'select * from public.profiles where id = $1', [req.user!.id]));
    return { user: { id: req.user!.id, email: req.user!.email, role: req.user!.role }, profile };
  });

  // Whitelist espelhando os grants de coluna + guard_profile_update originais:
  // role/id/deleted_at/email nunca vêm do cliente; cpf só enquanto vazio.
  app.patch('/me', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({
      full_name: z.string().trim().min(3).max(120).optional(),
      phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).nullable().optional(),
      avatar_path: z.string().max(300).nullable().optional(),
      birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      cpf: z.string().transform(digits).pipe(z.string().regex(/^\d{11}$/).refine(isValidCpf)).optional(),
    }), req);
    const profile = await tx(req.user!.id, async (db) => {
      const current = await one<{ cpf: string | null; full_name: string; birth_date: string | null; approved: boolean }>(db,
        `select p.cpf, p.full_name, p.birth_date::text as birth_date,
                coalesce(c.approval_status = 'approved', false)
                  or coalesce(m.document_status in ('approved','legacy'), false) as approved
           from public.profiles p
           left join public.couriers c on c.id = p.id
           left join public.merchants m on m.id = p.id where p.id = $1`, [req.user!.id]);
      if (current?.approved && ((b.full_name !== undefined && b.full_name !== current.full_name)
          || (b.birth_date !== undefined && b.birth_date !== current.birth_date)))
        throw new ApiError(403, 'identity_locked', 'Nome e nascimento aprovados só mudam pelo suporte, com nova conferência.');
      if (b.cpf !== undefined && current?.cpf && current.cpf !== b.cpf) {
        throw new ApiError(400, 'protected_fields', 'O CPF cadastrado não pode ser alterado.');
      }
      if (b.avatar_path) {
        // Só arquivo próprio já enviado: sem '..' (atravessaria para a pasta
        // de outro usuário) e sem caminho inventado (foto inexistente
        // satisfazia o "missing_avatar" do envio para análise).
        let clean: string;
        try { clean = sanitizePath(b.avatar_path); } catch {
          throw new ApiError(400, 'invalid_path', 'Foto de perfil inválida.');
        }
        if (clean !== b.avatar_path || !clean.startsWith(`${req.user!.id}/`)
            || !await one(db, `select 1 from public.files
               where bucket = 'avatars' and path = $1 and owner_id = $2`,
               [clean, req.user!.id])) {
          throw new ApiError(400, 'invalid_path', 'Foto de perfil inválida.');
        }
      }
      return one(db,
        `update public.profiles set
           full_name = coalesce($2, full_name),
           phone = case when $3::boolean then $4 else phone end,
           avatar_path = case when $5::boolean then $6 else avatar_path end,
           birth_date = case when $7::boolean then $8::date else birth_date end,
           cpf = coalesce(cpf, $9)
         where id = $1 returning *`,
        [req.user!.id, b.full_name ?? null,
         b.phone !== undefined, b.phone ?? null,
         b.avatar_path !== undefined, b.avatar_path ?? null,
         b.birth_date !== undefined, b.birth_date ?? null,
         b.cpf ?? null]);
    });
    return { profile };
  });

  // Exclusão de conta (LGPD) — portado da Edge Function delete-account:
  // anonimiza, apaga documentos/fotos, desativa o login e libera o e-mail.
  // Registros financeiros/entregas são mantidos sem dados pessoais.
  app.delete('/me', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({ confirm: z.string() }), req);
    if (b.confirm !== 'EXCLUIR') throw new ApiError(400, 'confirmation_required', 'Confirme com EXCLUIR.');
    // Equipe não se autoexclui por aqui (o único Super Admin se trancaria fora).
    if (req.user!.role === 'admin') {
      throw new ApiError(403, 'forbidden', 'Conta da equipe não pode ser excluída por aqui.');
    }
    const user = req.user!;
    await deleteAccount(user, user.id);
    return { deleted: true };
  });

  // Rolagem contínua (estilo Instagram): leva por cursor, sem paginação.
  app.get('/notifications', { preHandler: requireAuth() }, async (req) => {
    const { limit } = pagination(req, 20, 50);
    const cursor = parseNotificationCursor(req.query as Record<string, string | undefined>);
    return tx(req.user!.id, async (db) => {
      const rows = await query<{ id: string; created_at: string } & Record<string, unknown>>(db,
        `select * from public.notifications
          where user_id = $1
            and ($2::timestamptz is null or (created_at, id) < ($2::timestamptz, $3::uuid))
          order by created_at desc, id desc limit $4`,
        [req.user!.id, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1]);
      const unreadRow = await one<{ unread: number }>(db,
        `select count(*)::int as unread from public.notifications
          where user_id = $1 and read_at is null`, [req.user!.id]);
      return { ...notificationPage(rows, limit), unread: unreadRow?.unread ?? 0 };
    });
  });

  // Excluir é só a própria linha: broadcast tem uma linha por usuário,
  // então apagar a sua não some para mais ninguém.
  app.delete('/notifications/:id', { preHandler: requireAuth() }, async (req) => {
    const { id } = req.params as { id: string };
    if (!z.string().uuid().safeParse(id).success) {
      throw new ApiError(400, 'invalid_body', 'Notificação inválida.');
    }
    return tx(req.user!.id, async (db) => {
      const deleted = await query(db,
        'delete from public.notifications where id = $1 and user_id = $2 returning id',
        [id, req.user!.id]);
      const unreadRow = await one<{ unread: number }>(db,
        `select count(*)::int as unread from public.notifications
          where user_id = $1 and read_at is null`, [req.user!.id]);
      return { ok: true, deleted: deleted.length > 0, unread: unreadRow?.unread ?? 0 };
    });
  });

  app.delete('/notifications', { preHandler: requireAuth() }, async (req) => {
    const deleted = await tx(req.user!.id, (db) =>
      query(db, 'delete from public.notifications where user_id = $1 returning id', [req.user!.id]));
    return { ok: true, deleted: deleted.length, unread: 0 };
  });

  app.post('/notifications/read-all', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({ ids: z.array(z.string().uuid()).max(200).optional() }), req);
    await tx(req.user!.id, (db) =>
      query(db, 'select public.mark_notifications_read($1::uuid[])', [b.ids ?? null]));
    return { ok: true };
  });

  app.post('/push-subscriptions', { preHandler: requireAuth() }, async (req, reply) => {
    const b = parseBody(z.object({
      endpoint: z.string().url().max(2000),
      keys: z.object({ p256dh: z.string().min(1).max(500), auth: z.string().min(1).max(500) }).optional(),
      p256dh: z.string().min(1).max(500).optional(),
      auth: z.string().min(1).max(500).optional(),
      user_agent: z.string().max(300).optional(),
    }), req);
    const p256dh = b.keys?.p256dh ?? b.p256dh;
    const auth = b.keys?.auth ?? b.auth;
    if (!p256dh || !auth) throw new ApiError(400, 'invalid_body', 'Inscrição de push incompleta.');
    // Só provedor de push conhecido (SSRF) e chaves no formato do protocolo
    // (p256dh = ponto EC de 65 bytes; auth = segredo de 16 bytes).
    if (!isAllowedPushEndpoint(b.endpoint) ||
        Buffer.from(p256dh, 'base64url').length !== 65 ||
        Buffer.from(auth, 'base64url').length !== 16) {
      throw new ApiError(400, 'invalid_body', 'Inscrição de push inválida.');
    }
    await tx(req.user!.id, async (db) => {
      await query(db,
        `insert into public.push_subscriptions(user_id, endpoint, p256dh, auth, user_agent)
         values ($1, $2, $3, $4, $5)
         on conflict (endpoint) do update set user_id = excluded.user_id,
           p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent,
           created_at = now()`,
        [req.user!.id, b.endpoint, p256dh, auth,
         b.user_agent ?? req.headers['user-agent']?.slice(0, 200) ?? null]);
      // Teto por usuário: sem isso, milhares de endpoints viram fan-out
      // de POSTs do servidor a cada notificação.
      await query(db,
        `delete from public.push_subscriptions
         where user_id = $1 and id not in (
           select id from public.push_subscriptions where user_id = $1
           order by created_at desc limit 10)`,
        [req.user!.id]);
    });
    return reply.code(201).send({ ok: true });
  });

  app.delete('/push-subscriptions', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({ endpoint: z.string().max(2000) }), req);
    await tx(req.user!.id, (db) =>
      query(db, 'delete from public.push_subscriptions where user_id = $1 and endpoint = $2',
        [req.user!.id, b.endpoint]));
    return { ok: true };
  });
}

export async function deleteAccount(user: { id: string; role: string }, actor: string) {
    const unusableHash = await hashPassword(crypto.randomBytes(32).toString('hex'));
    const filesToRemove = await tx(actor, async (db) => {
      if (actor !== user.id && !(await one(db,'select 1 where public.is_superadmin()')))
        throw new ApiError(403,'forbidden','Apenas o Super Admin pode excluir cadastros.');
      if (!await one(db, 'select id from public.profiles where id=$1 and role=$2 and deleted_at is null for update',[user.id,user.role]))
        throw new ApiError(404,'not_found','Cadastro não encontrado.');
      const col = user.role === 'merchant' ? 'merchant_id' : 'courier_id';
      const active = await one<{ n: number }>(db,
        `select count(*)::int as n from public.deliveries where ${col} = $1
         and status in ('awaiting_payment','searching','courier_assigned','arrived_pickup','picked_up','arrived_dropoff','returning')`,
        [user.id]);
      if ((active?.n ?? 0) > 0) {
        throw new ApiError(409, 'active_deliveries', 'Finalize ou cancele as entregas em andamento antes de excluir a conta');
      }
      if (user.role === 'courier') {
        const w = await one<{ available_cents: number; pending_cents: number }>(
          db, 'select available_cents, pending_cents from public.wallets where courier_id = $1', [user.id]);
        if ((w?.available_cents ?? 0) + (w?.pending_cents ?? 0) > 0) {
          throw new ApiError(409, 'balance_pending', 'Você ainda tem saldo a receber. Aguarde o repasse antes de excluir a conta.');
        }
        await query(db, 'delete from public.courier_vehicles where courier_id=$1', [user.id]);
        await query(db, 'delete from public.courier_documents where courier_id = $1', [user.id]);
        await query(db, 'delete from public.courier_locations where courier_id = $1', [user.id]);
        await query(db,
          `update public.couriers set is_online = false, pix_key = null, pix_holder_name = null,
             approval_status = 'rejected' where id = $1`, [user.id]);
      }
      if (user.role === 'merchant') {
        const w = await one<{ balance_cents: number; reserved_cents: number }>(
          db, 'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1', [user.id]);
        if ((w?.balance_cents ?? 0) !== 0 || (w?.reserved_cents ?? 0) > 0) {
          throw new ApiError(409, 'balance_pending', 'Você ainda tem créditos ou valor a regularizar. Use ou regularize o saldo antes de excluir a conta.');
        }
      }
      await query(db,'delete from public.go_last_access where user_id=$1',[user.id]);
      const files = await query<{ bucket: string; path: string }>(
        db, `select bucket, path from public.files where owner_id = $1 and bucket in ('avatars','courier-documents','merchant-documents','merchant-logos')`,
        [user.id]);
      await query(db, `delete from public.files where owner_id = $1 and bucket in ('avatars','courier-documents','merchant-documents','merchant-logos')`, [user.id]);
      await query(db, 'delete from public.push_subscriptions where user_id = $1', [user.id]);
      await query(db,
        `update public.profiles set full_name = 'Conta excluída', cpf = null, phone = null,
           email = null, birth_date = null, avatar_path = null, deleted_at = now() where id = $1`, [user.id]);
      if (user.role === 'merchant') {
        await query(db,'delete from public.merchant_documents where merchant_id=$1',[user.id]);
        await query(db, 'update public.merchants set logo_path = null, cnpj = null where id = $1', [user.id]);
      }
      await query(db,
        `update public.users set email = $2, password_hash = $3, deleted_at = now() where id = $1`,
        [user.id, `deleted-${user.id}@deleted.invalid`, unusableHash]);
      await query(db, 'update public.refresh_tokens set revoked_at = now() where user_id = $1 and revoked_at is null', [user.id]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id) values ($1, 'account.delete', 'profiles', $2)`,
        [actor, user.id]);
      return files;
    });
    for (const f of filesToRemove) await removeFileFromDisk(f.bucket, f.path);
}
