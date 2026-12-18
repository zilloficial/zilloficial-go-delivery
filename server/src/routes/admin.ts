import { deleteAccount } from './account';
import { publish, releases } from '../releases';
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { clientIp, hashPassword, issueTokens, requireAuth, safeEqual, sha256Hex } from '../auth';
import { passwordIssue } from '../password';
import { config } from '../config';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import { processRefunds } from '../refunds';
import { pagination, parseBody, uuidParam } from './helpers';
import { BUCKETS, generatedPath, removeFileFromDisk, sniffMime, writeFileToDisk } from '../uploads';
import { isValidCpf, onlyDigits, sameName } from '../cpf';
import { getMonetizationConfig, saveMonetizationConfig } from '../monetization';
import { MERCHANT_NEGATIVE_FLOOR_CENTS } from '../negativeCap';
import { BROADCAST_TEMPLATES, isInternalAppLink, pixStatus, templateAudienceError } from '../broadcast';
import { ensureWooviSubaccountRow, processWooviSubaccounts } from '../woovi';

/**
 * Painel administrativo. Todas as rotas exigem papel 'admin' e conferem a
 * permissão da área no banco (require_admin), dentro da transação da requisição.
 *
 * Acesso sem e-mail (v1 sem SMTP):
 *  - Superadmin: POST /admin/setup com o e-mail de SUPERADMIN_EMAIL + o código
 *    SUPERADMIN_SETUP_CODE (variáveis do servidor) — só enquanto não existir superadmin.
 *  - Equipe: convite gera um link único (/admin/convite/<token>, 7 dias) que o
 *    superadmin copia e envia; a pessoa define a própria senha ao abrir.
 */
type Perm = 'dashboard' | 'couriers' | 'merchants' | 'deliveries' | 'finance' | 'pricing'
  | 'broadcast' | 'settings' | 'audit' | 'team' | 'releases' | 'support';
const PERMS = ['dashboard', 'couriers', 'merchants', 'deliveries', 'finance', 'pricing', 'broadcast', 'settings', 'audit', 'team', 'releases', 'support'] as const;

function adminTx<T>(req: FastifyRequest, perm: Perm | null, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  return tx(req.user!.id, async (db) => {
    if (perm) await query(db, 'select public.require_admin($1)', [perm]);
    return fn(db);
  });
}

const newToken = () => crypto.randomBytes(24).toString('base64url');
const inviteLink = (token: string) => `${config.publicAppUrl ?? ''}/admin/convite/${token}`;
const Password = z.string().min(10).max(200)
  .refine((p) => passwordIssue(p) === null, 'Senha fraca: mínimo 10 caracteres, letras e números, sem sequências óbvias.');


/** Lê o multipart validando tamanho/tipo igual ao upload original do bucket. */
async function readUpload(req: FastifyRequest, bucket: string): Promise<{ buf: Buffer; mime: string }> {
  const cfg = BUCKETS[bucket];
  const data = await req.file({ limits: { fileSize: cfg.maxBytes, files: 1 } });
  if (!data) throw new ApiError(400, 'invalid_body', 'Envie um arquivo (multipart, campo "file").');
  let buf: Buffer;
  try { buf = await data.toBuffer(); } catch { throw new ApiError(413, 'file_too_large', 'Arquivo acima do limite do bucket.'); }
  if (buf.length > cfg.maxBytes) throw new ApiError(413, 'file_too_large', 'Arquivo acima do limite do bucket.');
  const mime = sniffMime(buf);
  if (!mime || !cfg.mimeTypes.includes(mime)) throw new ApiError(415, 'invalid_file_type', 'Tipo de arquivo não permitido neste bucket.');
  return { buf, mime };
}

export function adminRoutes(app: FastifyInstance): void {
  const admin = { preHandler: requireAuth('admin') };

  // ------------------------------------------------------------ primeiro acesso
  app.get('/admin/setup', async () => {
    const row = await tx(null, (db) => one<{ exists: boolean }>(db, 'select public.superadmin_exists() as exists'));
    const configured = !!config.superadminEmail && !!config.superadminSetupCode;
    // create = primeiro acesso; reset = superadmin já existe, troca a senha com o código de ativação
    return { available: configured, configured, mode: row?.exists ? 'reset' : 'create' };
  });

  app.post('/admin/setup', async (req, reply) => {
    const b = parseBody(z.object({
      email: z.string().email().max(254),
      code: z.string().min(6).max(200),
      full_name: z.string().trim().max(120).optional(),
      password: Password,
    }), req);
    const email = b.email.trim().toLowerCase();
    const result = await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `admin-setup:ip:${clientIp(req)}`, 5))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      if (!config.superadminEmail || !config.superadminSetupCode) {
        throw new ApiError(503, 'integration_not_configured', 'Primeiro acesso não configurado no servidor (SUPERADMIN_EMAIL e SUPERADMIN_SETUP_CODE).');
      }
      // trava contra dois primeiros acessos simultâneos
      await query(db, 'select pg_advisory_xact_lock($1)', [727_002]);
      const exists = await one<{ exists: boolean }>(db, 'select public.superadmin_exists() as exists');
      if (email !== config.superadminEmail.trim().toLowerCase() || !safeEqual(b.code, config.superadminSetupCode)) {
        throw new ApiError(401, 'invalid_credentials', 'E-mail ou código de ativação incorretos.');
      }
      if (exists?.exists) {
        // Recuperação: o superadmin do servidor redefine a própria senha com o código de ativação.
        const su = await one<{ id: string }>(db,
          `select u.id from public.users u
           join public.admin_members m on m.user_id = u.id
           join public.profiles p on p.id = u.id
           where lower(u.email) = $1 and u.deleted_at is null and p.deleted_at is null
             and p.blocked_at is null and m.is_superadmin and m.active`, [email]);
        if (!su) throw new ApiError(409, 'superadmin_exists', 'Já existe um superadmin com outro e-mail. Entre com a conta dele.');
        await query(db, 'update public.users set password_hash = $2, session_version = session_version + 1 where id = $1', [su.id, await hashPassword(b.password)]);
        await query(db, 'update public.password_reset_tokens set used_at = now() where user_id = $1 and used_at is null', [su.id]);
        await query(db, 'update public.refresh_tokens set revoked_at = now() where user_id = $1 and revoked_at is null', [su.id]);
        const tokens = await issueTokens(db, { id: su.id, email, role: 'admin' });
        return { id: su.id, tokens };
      }
      if (!b.full_name || b.full_name.length < 3) throw new ApiError(400, 'invalid_input', 'Informe seu nome.');
      const taken = await one(db, 'select 1 from public.users where lower(email) = $1 and deleted_at is null', [email]);
      if (taken) throw new ApiError(409, 'email_in_use', 'Este e-mail já tem conta na plataforma. Use outro e-mail para o superadmin.');
      const user = await one<{ id: string }>(db,
        `insert into public.users(email, password_hash, email_confirmed_at) values ($1, $2, now()) returning id`,
        [email, await hashPassword(b.password)]);
      await query(db, 'select public.provision_admin($1, $2, true, $3)', [user!.id, b.full_name!, []]);
      const tokens = await issueTokens(db, { id: user!.id, email, role: 'admin' });
      return { id: user!.id, tokens };
    });
    return reply.code(201).send({ user: { id: result.id, email, role: 'admin' }, ...result.tokens });
  });

  // ------------------------------------------------------------ convites (aceite)
  app.get('/admin/invites/by-token/:token', async (req) => {
    const token = (req.params as { token: string }).token ?? '';
    const inv = await tx(null, (db) => one<{ email: string; full_name: string; is_superadmin: boolean; permissions: string[] }>(db,
      `select email, full_name, is_superadmin, permissions from public.admin_invites
       where token_hash = $1 and accepted_at is null and expires_at > now()`, [sha256Hex(token)]));
    if (!inv) throw new ApiError(404, 'invite_not_found', 'Convite inválido ou expirado. Peça um novo link.');
    return { invite: inv };
  });

  app.post('/admin/invites/accept', async (req, reply) => {
    const b = parseBody(z.object({ token: z.string().min(10).max(200), password: Password }), req);
    const result = await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `admin-invite:ip:${clientIp(req)}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const inv = await one<{ id: string; email: string; full_name: string; is_superadmin: boolean; permissions: string[]; invited_by: string | null }>(db,
        `select * from public.admin_invites where token_hash = $1 and accepted_at is null and expires_at > now() for update`,
        [sha256Hex(b.token)]);
      if (!inv) throw new ApiError(404, 'invite_not_found', 'Convite inválido ou expirado. Peça um novo link.');
      const taken = await one(db, 'select 1 from public.users where lower(email) = $1 and deleted_at is null', [inv.email]);
      if (taken) throw new ApiError(409, 'email_in_use', 'Este e-mail já tem conta na plataforma.');
      const user = await one<{ id: string }>(db,
        `insert into public.users(email, password_hash, email_confirmed_at) values ($1, $2, now()) returning id`,
        [inv.email, await hashPassword(b.password)]);
      await query(db, 'select public.provision_admin($1, $2, $3, $4, $5)',
        [user!.id, inv.full_name, inv.is_superadmin, inv.permissions, inv.invited_by]);
      await query(db, 'update public.admin_invites set accepted_at = now(), token_hash = null where id = $1', [inv.id]);
      const tokens = await issueTokens(db, { id: user!.id, email: inv.email, role: 'admin' });
      return { id: user!.id, email: inv.email, tokens };
    });
    return reply.code(201).send({ user: { id: result.id, email: result.email, role: 'admin' }, ...result.tokens });
  });

  // ------------------------------------------------------------ eu / visão geral
  app.get('/admin/me', admin, async (req) =>
    ({ admin: await adminTx(req, null, (db) => one(db, 'select * from public.my_admin()')) }));

  async function requirePublisher(req: FastifyRequest) {
    const user = await adminTx(req, null, db =>
      one<{ active: boolean; is_superadmin: boolean }>(db, 'select * from public.my_admin()'));
    if (!user?.active || !user.is_superadmin)
      throw new ApiError(403, 'forbidden', 'Apenas o Super Admin pode gerenciar esta área.');
  }

  app.get('/public/splash', async (_, reply) => {
    reply.header('Cache-Control', 'no-store');
    return (await tx(null, db => one(db, 'select images from public.go_splash'))) ?? { images: {} };
  });

  app.post('/admin/splash', admin, async req => {
    await requirePublisher(req);
    const path = z.string().min(1).max(512).nullable();
    const images = z.object({ mobile: path, tablet: path, desktop: path }).parse(req.body);
    await adminTx(req, null, async db => {
      for (const file of Object.values(images)) {
        if (file && !await one(db, "select id from public.files where bucket='splash' and path=$1 and mime in ('image/jpeg','image/png','image/webp')", [file]))
          throw new ApiError(400, 'invalid_image', 'Imagem inválida.');
      }
      await query(db, `insert into public.go_splash(images, updated_by) values ($1::jsonb, $2)
        on conflict (singleton) do update set images=excluded.images, updated_by=excluded.updated_by, updated_at=now()`,
        [JSON.stringify(images), req.user!.id]);
    });
    return { images };
  });

  app.get('/public/merchant-entry', async (_, reply) => {
    reply.header('Cache-Control', 'no-store');
    return (await tx(null, db => one(db, 'select images from public.go_merchant_entry'))) ?? { images: {} };
  });

  app.post('/admin/merchant-entry', admin, async req => {
    await requirePublisher(req);
    const path = z.string().min(1).max(512).nullable();
    const images = z.object({ mobile: path, tablet: path, desktop: path }).parse(req.body);
    await adminTx(req, null, async db => {
      for (const file of Object.values(images)) {
        if (file && !await one(db, "select id from public.files where bucket='splash' and path=$1 and mime in ('image/jpeg','image/png','image/webp')", [file]))
          throw new ApiError(400, 'invalid_image', 'Imagem inválida.');
      }
      await query(db, `insert into public.go_merchant_entry(images, updated_by) values ($1::jsonb, $2)
        on conflict (singleton) do update set images=excluded.images, updated_by=excluded.updated_by, updated_at=now()`,
        [JSON.stringify(images), req.user!.id]);
    });
    return { images };
  });

  app.get('/admin/releases', admin, async (req, reply) => {
    await requirePublisher(req);
    reply.header('Cache-Control', 'no-store');
    return releases();
  });

  app.post('/admin/releases', admin, async req => {
    await requirePublisher(req);
    const sha = z.string().regex(/^[a-f0-9]{40}$/);
    const { base, head } = z.object({ base: sha, head: sha }).parse(req.body);
    const result = await publish(base, head);
    req.log.info({ actor: req.user!.id, base, head }, 'GO: versão aprovada');
    return result;
  });

  const person = z.object({
    role: z.enum(['merchant','courier']),
    full_name: z.string().trim().min(3).max(120),
    email: z.string().trim().toLowerCase().email().max(254),
    phone: z.string().regex(/^\d{10,13}$/),
    cpf: z.string().regex(/^\d{11}$/).optional(),
    birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    trade_name: z.string().trim().min(2).max(120).optional(),
    cnpj: z.string().regex(/^\d{14}$/).optional()
  }).refine(b => b.role === 'merchant' ? !!b.trade_name : !!b.cpf, 'Informe o nome da loja ou CPF do motoboy.');

  const manager = { preHandler: [requireAuth('admin'), requirePublisher] };
  app.post('/admin/people', manager, async req => {
    const { password, data } = parseBody(z.object({ password: Password, data: person }), req);
    const hash = await hashPassword(password);
    return adminTx(req,null,async db => {
      const user = await one<{id:string}>(db,
        'insert into public.users(email,password_hash,email_confirmed_at) values ($1,$2,now()) returning id',[data.email,hash]);
      await query(db,'select public.provision_user($1,$2::jsonb)',[user!.id,JSON.stringify({...data,business_phone:data.phone})]);
      await query(db,"insert into public.audit_logs(actor_id,action,entity,entity_id) values ($1,'admin.create','profiles',$2)",[req.user!.id,user!.id]);
      return user;
    });
  });

  app.post('/admin/people/:id/edit', manager, async req => {
    const id = uuidParam(req);
    const b = parseBody(person,req);
    await adminTx(req,null,async db => {
      const target = await one<{email:string}>(db,'select email from public.profiles where id=$1 and role=$2 and deleted_at is null for update',[id,b.role]);
      if (!target) throw new ApiError(404,'not_found','Cadastro não encontrado.');
      if (target.email !== b.email) {
        await query(db,'update public.users set email=$2, session_version=session_version+1 where id=$1',[id,b.email]);
        await query(db,'delete from public.password_reset_tokens where user_id=$1',[id]);
        await query(db,'update public.refresh_tokens set revoked_at=now() where user_id=$1 and revoked_at is null',[id]);
      }
      await query(db,'update public.profiles set full_name=$2,email=$3,phone=$4,cpf=$5,birth_date=coalesce($6::date,birth_date) where id=$1',
        [id,b.full_name,b.email,b.phone,b.cpf??null,b.birth_date??null]);
      if (b.role==='merchant') await query(db,'update public.merchants set trade_name=$2,cnpj=$3 where id=$1',[id,b.trade_name,b.cnpj??null]);
      if (b.role==='courier' && b.cpf) {
        if (!isValidCpf(b.cpf)) throw new ApiError(422,'invalid_pix','CPF inválido: a chave Pix do motoboy precisa ser o CPF válido do cadastro.');
        await query(db,`update public.couriers set pix_key_type='cpf',pix_key=$2,pix_holder_name=$3
          where id=$1 and pix_key is not null`,[id,onlyDigits(b.cpf),b.full_name]);
        // Chave trocada: subconta antiga vai para revisão, sem reuso silencioso.
        await ensureWooviSubaccountRow(db, id);
      }
      await query(db,"insert into public.audit_logs(actor_id,action,entity,entity_id) values ($1,'admin.edit','profiles',$2)",[req.user!.id,id]);
    });
    return {ok:true};
  });

  app.post('/admin/people/:id/access', manager, async req => {
    const id = uuidParam(req);
    const b = parseBody(z.object({role:z.enum(['merchant','courier']),action:z.enum(['suspend','ban','restore','delete']),
      reason:z.string().trim().max(300).optional(),until:z.string().datetime().optional(),confirm:z.string().optional()}),req);
    if (b.action==='delete') {
      if (b.confirm!=='EXCLUIR') throw new ApiError(400,'confirmation_required','Digite EXCLUIR.');
      await deleteAccount({id,role:b.role},req.user!.id);
      return {ok:true};
    }
    const until = b.action==='suspend' && b.until ? new Date(b.until) : null;
    if (b.action==='suspend' && (!until || until.getTime()<=Date.now()))
      throw new ApiError(400,'invalid_body','Selecione uma data futura.');
    if (b.action!=='restore' && (b.reason?.length??0)<3)
      throw new ApiError(400,'invalid_body','Informe o motivo.');
    await adminTx(req,null,async db => {
      if (!await one(db,'select id from public.profiles where id=$1 and role=$2 and deleted_at is null for update',[id,b.role]))
        throw new ApiError(404,'not_found','Cadastro não encontrado.');
      if (b.action!=='restore' && await one(db,`select id from public.deliveries where (merchant_id=$1 or courier_id=$1)
        and (public.is_active_status(status) or status='awaiting_payment') limit 1`,[id]))
        throw new ApiError(409,'active_deliveries','Finalize ou cancele a entrega antes de restringir o acesso.');
      await query(db,'select public.admin_set_blocked($1,$2,$3)',[id,b.action!=='restore',b.reason??null]);
      // restore limpa também o banimento (antes banned_at ficava e a conta
      // restaurada continuava barrada no login e no gate de IP/aparelho).
      await query(db,`update public.profiles set suspended_until=$2,
        banned_at=case when $3 then now() when $4 then null else banned_at end where id=$1`,
        [id,until,b.action==='ban',b.action==='restore']);
      await query(db,"insert into public.audit_logs(actor_id,action,entity,entity_id,data) values ($1,$2,'profiles',$3,$4::jsonb)",
        [req.user!.id,'admin.'+b.action,id,JSON.stringify({until,reason:b.reason})]);
    });
    return {ok:true};
  });


  app.get('/admin/dashboard', admin, async (req) => {
    const tz = String((req.query as Record<string, string>).tz ?? 'America/Cuiaba').slice(0, 60);
    return adminTx(req, null, async (db) => (await one<{ d: unknown }>(db, 'select public.admin_dashboard($1) as d', [tz]))!.d);
  });

  // Mapa de motoboys do admin: online (posição exata, como sempre) +
  // OFFLINE aprovado na última localização conhecida, aproximada
  // (~100 m), com status e horário — marcador vermelho no painel.
  app.get('/admin/online-couriers', admin, async (req) => {
    const couriers = await adminTx(req, 'couriers', async (db) => {
      await query(db, 'select public.expire_stale_courier_presence()');
      return query<Record<string, unknown>>(db,
      `select c.id as courier_id, c.id, p.full_name,
         split_part(p.full_name, ' ', 1) as first_name, p.avatar_path,
         case when c.is_online then l.lat else round(l.lat::numeric, 3)::float8 end as lat,
         case when c.is_online then l.lng else round(l.lng::numeric, 3)::float8 end as lng,
         l.recorded_at, l.recorded_at as last_location_at, l.recorded_at as last_seen_at,
         c.is_online,
         case when c.is_online then 'online' else 'offline' end as status,
         case when c.is_online then exists (
           select 1 from public.deliveries d where d.courier_id = c.id
             and public.is_active_status(d.status)) else false end as busy
       from public.couriers c
       join public.profiles p on p.id = c.id
       join public.courier_locations l on l.courier_id = c.id
       where p.deleted_at is null
         and (c.is_online or c.approval_status = 'approved')
       order by c.is_online desc, l.recorded_at desc limit 500`);
    });
    const offline = couriers.filter((c) => c.status === 'offline');
    return { couriers, offline_couriers: offline, offline_count: offline.length };
  });

  // ------------------------------------------------------------ motoboys
  app.get('/admin/couriers', admin, async (req) => ({
    couriers: await adminTx(req, 'couriers', (db) => query(db,
      // Listagem mascarada: CPF/Pix inteiros só no detalhe individual
      // (/admin/couriers/:id/pix, com auditoria). Nascimento fora da lista.
      `select c.id, c.approval_status, c.approval_notes, c.is_online, c.pix_key_type,
         case when c.pix_key is null then null
              else '***.***.***-' || right(regexp_replace(c.pix_key, '\\D', '', 'g'), 2) end as pix_key,
         c.created_at, c.onboarding_completed,
         (select s.status from public.courier_woovi_subaccounts s where s.courier_id = c.id) as woovi_subaccount_status,
         json_build_object('id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone,
           'cpf', case when p.cpf is null then null
                       else '***.***.***-' || right(regexp_replace(p.cpf, '\\D', '', 'g'), 2) end,
           'birth_date', null, 'avatar_path', p.avatar_path, 'is_test_account', p.is_test_account, 'blocked_at', p.blocked_at, 'blocked_reason', p.blocked_reason, 'suspended_until', p.suspended_until, 'banned_at', p.banned_at, 'has_access', exists(select 1 from public.go_last_access a where a.user_id=p.id), 'has_device', exists(select 1 from public.go_last_access a where a.user_id=p.id and a.device_hash is not null)) as profile,
         (select row_to_json(v) from (select brand, model, year, color, plate from public.courier_vehicles where courier_id = c.id) v) as vehicle,
         (select row_to_json(w) from (select available_cents, pending_cents from public.wallets where courier_id = c.id) w) as wallet
       from public.couriers c join public.profiles p on p.id = c.id
       where p.deleted_at is null order by c.created_at desc limit 2000`)),
  }));

  app.get('/admin/couriers/:id/documents', admin, async (req) => {
    const id = uuidParam(req);
    return { documents: await adminTx(req, 'couriers', (db) => query(db,
      `select d.doc_type, d.storage_path, d.cnh_expires_at, d.status, d.created_at, f.mime, f.size
         from public.courier_documents d
         left join public.files f on f.bucket = 'courier-documents' and f.path = d.storage_path
        where d.courier_id = $1 and (d.new_review or not public.go_documents_live()) order by d.created_at desc`, [id])) };
  });

  // Pix do motoboy: leitura + solicitações; alteração só Super Admin, CPF do cadastro.
  app.get('/admin/couriers/:id/pix', admin, async (req) => {
    const id = uuidParam(req);
    return adminTx(req, 'couriers', async (db) => {
      const courier = await one(db,
        `select c.pix_key_type, c.pix_key, c.pix_holder_name, p.cpf, p.full_name
           from public.couriers c join public.profiles p on p.id = c.id where c.id = $1`, [id]);
      const requests = await query(db,
        `select id, message, status, created_at, resolved_at from public.pix_change_requests
          where courier_id = $1 order by created_at desc limit 20`, [id]);
      // Leitura de CPF/Pix inteiro fica auditada (sem gravar o valor).
      await query(db, "select public.audit('courier.pix.read','couriers',$1,'{}'::jsonb)", [id]);
      return { courier, requests };
    });
  });

  app.put('/admin/couriers/:id/pix', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({
      key: z.string().trim().min(1).max(200),
      holder: z.string().trim().min(1).max(120),
    }), req);
    await adminTx(req, 'couriers', async (db) => {
      const row = await one<{ cpf: string | null; full_name: string }>(db,
        'select cpf, full_name from public.profiles where id = $1', [id]);
      if (!row) throw new ApiError(404, 'not_found', 'Motoboy não encontrado.');
      if (!isValidCpf(b.key)) throw new ApiError(422, 'invalid_pix', 'Informe um CPF válido como chave Pix.');
      if (!row.cpf || onlyDigits(b.key) !== onlyDigits(row.cpf)) {
        throw new ApiError(422, 'invalid_pix', 'A chave Pix precisa ser igual ao CPF do cadastro do motoboy.');
      }
      if (!sameName(b.holder, row.full_name)) {
        throw new ApiError(422, 'invalid_pix', 'O titular precisa ser o mesmo nome do cadastro.');
      }
      await query(db,
        `update public.couriers set pix_key_type = 'cpf', pix_key = $2, pix_holder_name = $3 where id = $1`,
        [id, onlyDigits(b.key), row.full_name]);
      await query(db,
        `update public.pix_change_requests set status = 'resolved', resolved_at = now(), resolved_by = $2
          where courier_id = $1 and status = 'pending'`, [id, req.user!.id]);
      await query(db, "select public.audit('courier.pix','couriers',$1,$2::jsonb)",
        [id, JSON.stringify({ pix_key_type: 'cpf' })]);
      await ensureWooviSubaccountRow(db, id);
    });
    return { ok: true };
  });

  // Fila de solicitações de alteração de Pix: o dono vê todas, com
  // chaves mascaradas. Aprovar/rejeitar só superadmin, com auditoria
  // e aviso ao motoboy. Aprovada, a subconta Woovi segue o fluxo de
  // revisão por chave trocada (ensureWooviSubaccountRow).
  const maskKey = (k: string | null) => {
    const d = onlyDigits(k ?? '');
    return d ? `***.***.***-${d.slice(-2)}` : null;
  };
  app.get('/admin/pix-requests', admin, async (req) => {
    const status = String((req.query as Record<string, string>).status ?? 'pending');
    return adminTx(req, 'couriers', async (db) => {
      const rows = await query<Record<string, unknown>>(db,
        `select r.id, r.courier_id, r.message, r.status, r.resolution_note,
                r.current_key, r.requested_key, r.requested_holder,
                r.created_at, r.resolved_at,
                p.full_name, p.phone, p.is_test_account, c.pix_key as live_key,
                (select s.status from public.courier_woovi_subaccounts s
                  where s.courier_id = r.courier_id) as woovi_subaccount_status
           from public.pix_change_requests r
           join public.profiles p on p.id = r.courier_id
           left join public.couriers c on c.id = r.courier_id
          where ($1 = 'all' or r.status = $1)
          order by (r.status = 'pending') desc, r.created_at desc limit 200`,
        [['pending', 'resolved', 'rejected', 'all'].includes(status) ? status : 'pending']);
      const counts = await one<{ pending: number }>(db,
        `select count(*)::int as pending from public.pix_change_requests where status = 'pending'`);
      return {
        pending_count: counts?.pending ?? 0,
        requests: rows.map((r) => ({
          ...r,
          current_key: maskKey((r.current_key as string | null) ?? (r.live_key as string | null)),
          requested_key: maskKey(r.requested_key as string | null),
          live_key: undefined,
        })),
      };
    });
  });

  app.post('/admin/pix-requests/:id/decision', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({
      action: z.enum(['approve', 'reject']),
      note: z.string().trim().max(300).optional(),
      // Aprovar solicitação antiga (só mensagem, sem chave nova):
      // superadmin informa a chave na decisão.
      key: z.string().trim().max(200).optional(),
      holder: z.string().trim().max(120).optional(),
    }), req);
    let courierId = '';
    await adminTx(req, 'couriers', async (db) => {
      const r = await one<{
        courier_id: string; status: string; requested_key: string | null;
        requested_holder: string | null; full_name: string;
      }>(db,
        `select r.courier_id, r.status, r.requested_key, r.requested_holder, p.full_name
           from public.pix_change_requests r
           join public.profiles p on p.id = r.courier_id
          where r.id = $1 for update of r`, [id]);
      if (!r) throw new ApiError(404, 'not_found', 'Solicitação não encontrada.');
      if (r.status !== 'pending') {
        throw new ApiError(409, 'already_decided', 'Essa solicitação já foi decidida.');
      }
      courierId = r.courier_id;
      if (b.action === 'approve') {
        const key = b.key ? onlyDigits(b.key) : onlyDigits(r.requested_key ?? '');
        const holder = b.holder?.trim() || r.requested_holder || r.full_name;
        if (!key || !isValidCpf(key)) {
          throw new ApiError(422, 'invalid_pix',
            'Informe a nova chave Pix (CPF válido) para aprovar.');
        }
        if (!sameName(holder, r.full_name)) {
          throw new ApiError(422, 'invalid_pix',
            'O titular precisa ser o mesmo nome do cadastro do motoboy.');
        }
        // Mantém o invariante chave = CPF do cadastro.
        await query(db, 'update public.profiles set cpf = $2 where id = $1', [r.courier_id, key]);
        await query(db,
          `update public.couriers set pix_key_type = 'cpf', pix_key = $2, pix_holder_name = $3
            where id = $1`, [r.courier_id, key, r.full_name]);
        await ensureWooviSubaccountRow(db, r.courier_id);
      }
      await query(db,
        `update public.pix_change_requests
            set status = $2, resolved_at = now(), resolved_by = $3, resolution_note = $4
          where id = $1`,
        [id, b.action === 'approve' ? 'resolved' : 'rejected', req.user!.id, b.note?.trim() || null]);
      await query(db, "select public.audit($1,'pix_change_requests',$2,$3::jsonb)",
        [`admin.pix_request.${b.action}`, id,
         JSON.stringify({ courier_id: r.courier_id, note: b.note?.trim() || null })]);
      await query(db, 'select public.notify_user($1, $2, $3, $4, $5::jsonb)',
        [r.courier_id, 'pix_change_decision',
         b.action === 'approve' ? 'Chave Pix alterada' : 'Solicitação de Pix não aprovada',
         b.action === 'approve'
           ? 'Sua solicitação foi aprovada e a nova chave Pix já está ativa para os repasses.'
           : `Sua solicitação de alteração de Pix não foi aprovada.${b.note ? ` Motivo: ${b.note.trim()}` : ''}`,
         JSON.stringify({ pix_request_id: id })]);
    });
    if (b.action === 'approve' && courierId) {
      void processWooviSubaccounts({ courierId }).catch(() => undefined);
    }
    return { ok: true };
  });

  app.post('/admin/couriers/:id/decision', admin, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ status: z.enum(['approved', 'rejected', 'in_review']), notes: z.string().max(300).nullable().optional() }), req);
    await adminTx(req, null, async (db) => {
      if (b.status === 'approved') {
        // Aprovação direta do Admin: motoboy 'pending' (cadastro incompleto,
        // ex.: sem veículo ele nunca envia para análise) pode ser aprovado
        // se documentos e CNH estiverem ok. Transiciona pending ->
        // in_review -> approved na mesma transação, respeitando o trigger
        // courier_review_docs, e audita o que faltava.
        const c = await one<{
          approval_status: string; pix_key: string | null; avatar_path: string | null;
          docs: number; cnh_valid: boolean; has_vehicle: boolean;
        }>(db, `select c.approval_status, c.pix_key, p.avatar_path,
            (select count(distinct doc_type)::int from public.courier_documents where courier_id = c.id) as docs,
            exists(select 1 from public.courier_documents
                    where courier_id = c.id and doc_type = 'cnh'
                      and cnh_expires_at >= (now() at time zone 'America/Cuiaba')::date) as cnh_valid,
            exists(select 1 from public.courier_vehicles where courier_id = c.id) as has_vehicle
          from public.couriers c join public.profiles p on p.id = c.id
         where c.id = $1 for update of c`, [id]);
        if (!c) throw new ApiError(404, 'not_found', 'Motoboy não encontrado.');
        if (c.approval_status !== 'approved') {
          if (c.docs < 3) throw new ApiError(409, 'missing_documents',
            `Faltam documentos para aprovar: ${c.docs} de 3 enviados (CNH, CRLV e selfie).`);
          if (!c.cnh_valid) throw new ApiError(409, 'cnh_expired',
            'CNH ausente ou vencida: peça uma CNH válida antes de aprovar.');
          if (c.approval_status !== 'in_review') {
            const missing = [
              ...(!c.has_vehicle ? ['veículo (moto/placa)'] : []),
              ...(!c.pix_key ? ['chave Pix'] : []),
              ...(!c.avatar_path ? ['foto de perfil'] : []),
            ];
            await query(db, 'select public.admin_courier_decision($1, $2, $3)', [id, 'in_review', b.notes ?? null]);
            await query(db,
              `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
               values ($1, 'admin.courier_direct_approval', 'couriers', $2, $3::jsonb)`,
              [req.user!.id, id, JSON.stringify({ from_status: c.approval_status, missing })]);
          }
        }
      }
      await query(db, 'select public.admin_courier_decision($1, $2, $3)', [id, b.status, b.notes ?? null]);
      // Aprovado com Pix já cadastrado: subconta Woovi entra pendente.
      if (b.status === 'approved') await ensureWooviSubaccountRow(db, id);
    });
    if (b.status === 'approved') {
      void processWooviSubaccounts({ courierId: id }).catch(() => undefined);
    }
    return { ok: true };
  });

  // Conta de teste do dono: só superadmin marca/desmarca, com auditoria.
  // Dispensa aprovação/documento pendente para testar; nunca é pelo nome
  // e o próprio usuário não se marca.
  app.post('/admin/people/:id/test-account', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({ is_test_account: z.boolean() }), req);
    return adminTx(req, null, async (db) => {
      const row = await one<{ id: string; role: string; is_test_account: boolean }>(db,
        `update public.profiles
            set is_test_account = $2,
                test_account_marked_at = case when $2 then now() else null end,
                test_account_marked_by = case when $2 then $3::uuid else null end
          where id = $1 and role in ('merchant', 'courier') and deleted_at is null
          returning id, role, is_test_account`, [id, b.is_test_account, req.user!.id]);
      if (!row) throw new ApiError(404, 'not_found', 'Conta não encontrada.');
      // Desmarcar motoboy sem aprovação: sai do online na hora.
      if (!b.is_test_account && row.role === 'courier') {
        await query(db,
          `update public.couriers set is_online = false
            where id = $1 and approval_status <> 'approved'`, [id]);
      }
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.test_account', 'profiles', $2, $3::jsonb)`,
        [req.user!.id, id, JSON.stringify({ is_test_account: b.is_test_account, role: row.role })]);
      return { ok: true, is_test_account: row.is_test_account };
    });
  });

  // ------------------------------------------------------------ lojistas
  app.get('/admin/merchants/:id/documents',admin,async req=>({
    documents:await adminTx(req,'merchants',db=>query(db,
      `select d.doc_type, d.storage_path, f.mime, f.size, f.created_at
         from public.merchant_documents d
         left join public.files f on f.bucket = 'merchant-documents' and f.path = d.storage_path
        where d.merchant_id = $1 order by d.doc_type`,[uuidParam(req)]))
  }));
  app.post('/admin/merchants/:id/decision',admin,async req=>{
    const id=uuidParam(req);
    const b=parseBody(z.object({status:z.enum(['approved','rejected']),notes:z.string().trim().max(300),revision:z.string().uuid()}),req);
    if (b.status==='rejected' && b.notes.length<3) throw new ApiError(400,'invalid_body','Explique o que corrigir.');
    await adminTx(req,'merchants',async db=>{
      // >=4: análise enviada antes da fachada (4 arquivos) continua decidível;
      // envio novo exige os 5 (4 documentos + foto da fachada) na rota do lojista.
      const row=await one(db,`update public.merchants set document_status=$2,document_notes=$3
        where id=$1 and document_status='in_review' and document_revision=$4 and cnpj is not null
        and exists(select 1 from public.merchant_addresses where merchant_id=$1 and is_default)
        and (select count(*) from public.merchant_documents where merchant_id=$1)>=4 returning id`,[id,b.status,b.notes||null,b.revision]);
      if (!row) throw new ApiError(409,'invalid_review','Cadastro alterado ou incompleto. Atualize a lista.');
      await query(db,"select public.audit('merchant.documents','merchants',$1,$2::jsonb)",[id,JSON.stringify(b)]);
      await query(db,"select public.notify_user($1,'account_update',$2,$3)",
        [id,
         b.status==='approved' ? 'Cadastro aprovado!' : 'Cadastro não aprovado',
         b.status==='approved' ? 'Sua loja já pode chamar entregadores pelo GO Delivery.' : (b.notes || 'Revise seus documentos e envie novamente.')]);
    });
    return {ok:true};
  });

  app.get('/admin/merchants', admin, async (req) => ({
    merchants: await adminTx(req, 'merchants', (db) => query(db,
      `select m.id, m.document_status, m.document_revision, m.document_notes, m.trade_name, m.legal_name, m.cnpj, m.segment, m.what_sells, m.cnae_primary, m.cnae_primary_desc, m.cnae_secondary, m.cnae_status, m.business_phone, m.logo_path, m.created_at,
         (select d.storage_path from public.merchant_documents d where d.merchant_id = m.id and d.doc_type = 'storefront') as storefront_path,
         json_build_object('id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone,
           'cpf', case when p.cpf is null then null
                       else '***.***.***-' || right(regexp_replace(p.cpf, '\\D', '', 'g'), 2) end,
           'avatar_path', p.avatar_path, 'is_test_account', p.is_test_account, 'blocked_at', p.blocked_at, 'blocked_reason', p.blocked_reason, 'suspended_until', p.suspended_until, 'banned_at', p.banned_at, 'has_access', exists(select 1 from public.go_last_access a where a.user_id=p.id), 'has_device', exists(select 1 from public.go_last_access a where a.user_id=p.id and a.device_hash is not null)) as profile,
         (select row_to_json(a) from (select street, number, district, city, state from public.merchant_addresses
            where merchant_id = m.id and is_default) a) as address,
         (select count(*) from public.deliveries d where d.merchant_id = m.id and d.status in ('delivered', 'returned'))::int as deliveries_done,
         (select coalesce(sum(d.price_total_cents), 0) from public.deliveries d where d.merchant_id = m.id and d.status in ('delivered', 'returned'))::bigint as deliveries_total_cents
       from public.merchants m join public.profiles p on p.id = m.id
       where p.deleted_at is null order by m.created_at desc limit 2000`)),
  }));

  // Créditos do app do lojista: Super Admin adiciona/remove, com auditoria.
  app.get('/admin/merchants/:id/credits', admin, async (req) => {
    const id = uuidParam(req);
    return adminTx(req, 'merchants', async (db) => {
      const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
        'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1', [id]);
      const transactions = await query(db,
        `select t.id, t.kind, t.amount_cents, t.balance_after_cents, t.description, t.delivery_id, d.code as delivery_code, t.created_at
           from public.merchant_credit_transactions t
           left join public.deliveries d on d.id = t.delivery_id
          where t.merchant_id = $1 order by t.created_at desc limit 50`, [id]);
      const balance = Number(wallet?.balance_cents ?? 0);
      const reserved = Number(wallet?.reserved_cents ?? 0);
      return { balance_cents: balance, reserved_cents: reserved, available_cents: balance - reserved, transactions };
    });
  });

  app.post('/admin/merchants/:id/credits', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(z.object({
      amount_cents: z.number().int().refine((v) => v !== 0 && Math.abs(v) <= 100_000_00, 'Valor inválido'),
      description: z.string().trim().max(200).optional(),
    }), req);
    const idemHeader = req.headers['idempotency-key'];
    const idemKey = typeof idemHeader === 'string' && idemHeader.trim()
      ? `admin-credit:${id}:${idemHeader.trim().slice(0, 120)}` : null;
    return adminTx(req, 'merchants', async (db) => {
      const merchant = await one(db, 'select id from public.merchants where id = $1', [id]);
      if (!merchant) throw new ApiError(404, 'not_found', 'Lojista não encontrado.');
      await query(db,
        `insert into public.merchant_credit_wallets(merchant_id) values ($1) on conflict (merchant_id) do nothing`, [id]);
      const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
        'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1 for update', [id]);
      const before = Number(wallet?.balance_cents ?? 0);
      const reserved = Number(wallet?.reserved_cents ?? 0);
      const after = before + b.amount_cents;
      // Teto de negativo: ajuste manual nunca passa do piso de -R$ 8,00
      // (na prática nem negativa: o saldo não cai abaixo do reservado).
      if (after < Math.max(reserved, MERCHANT_NEGATIVE_FLOOR_CENTS)) {
        const fmt = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        throw new ApiError(422, 'insufficient_credits', `Saldo insuficiente para remover: o lojista tem ${fmt(before)}.`);
      }
      const kind = b.amount_cents > 0 ? 'admin_credit' : 'admin_debit';
      const description = b.description || (b.amount_cents > 0 ? 'Crédito adicionado pela GO Delivery' : 'Crédito removido pela GO Delivery');
      // Duplo clique/retry com a mesma Idempotency-Key não credita 2x:
      // a transação é a trava; saldo só muda se ela entrou agora.
      const inserted = await one<{ id: string }>(db,
        `insert into public.merchant_credit_transactions(merchant_id, kind, amount_cents, balance_after_cents, description, created_by, idempotency_key)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (idempotency_key) do nothing returning id`,
        [id, kind, b.amount_cents, after, description, req.user!.id,
         idemKey ?? `admin-credit:${crypto.randomUUID()}`]);
      if (!inserted) {
        return { balance_cents: before, reserved_cents: reserved, available_cents: before - reserved, duplicate: true };
      }
      await query(db,
        'update public.merchant_credit_wallets set balance_cents = $2, updated_at = now() where merchant_id = $1', [id, after]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.merchant_credits', 'merchants', $2, $3::jsonb)`,
        [req.user!.id, id, JSON.stringify({ amount_cents: b.amount_cents, balance_before_cents: before, balance_after_cents: after, description })]);
      return { balance_cents: after, reserved_cents: reserved, available_cents: after - reserved };
    });
  });

  app.post('/admin/users/:id/block', manager, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ blocked: z.boolean(), reason: z.string().max(300).nullable().optional() }), req);
    await adminTx(req, null, async db => {
      if (!await one(db,"select id from public.profiles where id=$1 and banned_at is null and suspended_until is null and deleted_at is null for update",[id]))
        throw new ApiError(409,'managed_access','Use o controle de acesso do cadastro.');
      await query(db, 'select public.admin_set_blocked($1, $2, $3)', [id, b.blocked, b.reason ?? null]);
    });
    return { ok: true };
  });


  // ------------------------------------------ substituir arquivos do cadastro
  // Admin revisa e troca documento/foto/logo: arquivo novo entra, antigo sai
  // do disco e da tabela files (não fica acessível), troca registrada em auditoria.
  app.post('/admin/couriers/:id/documents/:docType/replace', admin, async (req) => {
    const id = uuidParam(req);
    const docType = (req.params as { docType: string }).docType;
    if (!['cnh', 'vehicle_document', 'selfie'].includes(docType)) throw new ApiError(400, 'invalid_body', 'Tipo de documento inválido.');
    await adminTx(req, 'couriers', async () => undefined); // permissão antes de gravar bytes
    const { buf, mime } = await readUpload(req, 'courier-documents');
    const newPath = generatedPath(id, mime);
    await writeFileToDisk('courier-documents', newPath, buf);
    try {
      const old = await adminTx(req, 'couriers', async (db) => {
        const courier = await one(db, 'select id from public.couriers where id = $1', [id]);
        if (!courier) throw new ApiError(404, 'not_found', 'Motoboy não encontrado.');
        const prev = await one<{ storage_path: string; cnh_expires_at: string | null }>(db,
          'select storage_path, cnh_expires_at from public.courier_documents where courier_id = $1 and doc_type = $2 order by created_at desc limit 1', [id, docType]);
        await query(db, 'delete from public.courier_documents where courier_id = $1 and doc_type = $2', [id, docType]);
        await query(db,
          `insert into public.courier_documents(courier_id, doc_type, storage_path, cnh_expires_at)
           values ($1, $2, $3, $4)`,
          [id, docType, newPath, docType === 'cnh' ? (prev?.cnh_expires_at ?? new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10)) : null]);
        await query(db,
          `insert into public.files(bucket, path, owner_id, mime, size) values ('courier-documents', $1, $2, $3, $4)
           on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size`,
          [newPath, id, mime, buf.length]);
        if (prev) await query(db, "delete from public.files where bucket = 'courier-documents' and path = $1", [prev.storage_path]);
        await query(db,
          `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
           values ($1, 'admin.replace_document', 'couriers', $2, $3::jsonb)`,
          [req.user!.id, id, JSON.stringify({ doc_type: docType, old_path: prev?.storage_path ?? null, new_path: newPath })]);
        return prev?.storage_path ?? null;
      });
      if (old && old !== newPath) await removeFileFromDisk('courier-documents', old);
    } catch (e) {
      await removeFileFromDisk('courier-documents', newPath);
      throw e;
    }
    return { ok: true, path: newPath };
  });

  app.post('/admin/merchants/:id/documents/:docType/replace', admin, async (req) => {
    const id = uuidParam(req);
    const docType = (req.params as { docType: string }).docType;
    if (!['registration', 'cnpj', 'address', 'identity', 'storefront'].includes(docType)) throw new ApiError(400, 'invalid_body', 'Tipo de documento inválido.');
    await adminTx(req, 'merchants', async () => undefined);
    const { buf, mime } = await readUpload(req, 'merchant-documents');
    if (docType === 'storefront' && !mime.startsWith('image/'))
      throw new ApiError(400, 'storefront_not_image', 'A foto da fachada precisa ser uma imagem.');
    const newPath = generatedPath(id, mime);
    await writeFileToDisk('merchant-documents', newPath, buf);
    try {
      const old = await adminTx(req, 'merchants', async (db) => {
        const merchant = await one(db, 'select id from public.merchants where id = $1', [id]);
        if (!merchant) throw new ApiError(404, 'not_found', 'Lojista não encontrado.');
        const prev = await one<{ storage_path: string }>(db,
          'select storage_path from public.merchant_documents where merchant_id = $1 and doc_type = $2', [id, docType]);
        await query(db,
          `insert into public.merchant_documents(merchant_id, doc_type, storage_path) values ($1, $2, $3)
           on conflict (merchant_id, doc_type) do update set storage_path = excluded.storage_path`,
          [id, docType, newPath]);
        await query(db,
          `insert into public.files(bucket, path, owner_id, mime, size) values ('merchant-documents', $1, $2, $3, $4)
           on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size`,
          [newPath, id, mime, buf.length]);
        if (prev) await query(db, "delete from public.files where bucket = 'merchant-documents' and path = $1", [prev.storage_path]);
        await query(db,
          `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
           values ($1, 'admin.replace_document', 'merchants', $2, $3::jsonb)`,
          [req.user!.id, id, JSON.stringify({ doc_type: docType, old_path: prev?.storage_path ?? null, new_path: newPath })]);
        return prev?.storage_path ?? null;
      });
      if (old && old !== newPath) await removeFileFromDisk('merchant-documents', old);
    } catch (e) {
      await removeFileFromDisk('merchant-documents', newPath);
      throw e;
    }
    return { ok: true, path: newPath };
  });

  app.post('/admin/merchants/:id/logo/replace', admin, async (req) => {
    const id = uuidParam(req);
    await adminTx(req, 'merchants', async () => undefined);
    const { buf, mime } = await readUpload(req, 'merchant-logos');
    const newPath = generatedPath(id, mime);
    await writeFileToDisk('merchant-logos', newPath, buf);
    try {
      const old = await adminTx(req, 'merchants', async (db) => {
        const prev = await one<{ logo_path: string | null }>(db, 'select logo_path from public.merchants where id = $1', [id]);
        if (!prev) throw new ApiError(404, 'not_found', 'Lojista não encontrado.');
        await query(db, 'update public.merchants set logo_path = $2 where id = $1', [id, newPath]);
        await query(db,
          `insert into public.files(bucket, path, owner_id, mime, size) values ('merchant-logos', $1, $2, $3, $4)
           on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size`,
          [newPath, id, mime, buf.length]);
        if (prev.logo_path) await query(db, "delete from public.files where bucket = 'merchant-logos' and path = $1", [prev.logo_path]);
        await query(db,
          `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
           values ($1, 'admin.replace_logo', 'merchants', $2, $3::jsonb)`,
          [req.user!.id, id, JSON.stringify({ old_path: prev.logo_path, new_path: newPath })]);
        return prev.logo_path;
      });
      if (old && old !== newPath) await removeFileFromDisk('merchant-logos', old);
    } catch (e) {
      await removeFileFromDisk('merchant-logos', newPath);
      throw e;
    }
    return { ok: true, path: newPath };
  });

  app.post('/admin/people/:id/avatar/replace', admin, async (req) => {
    const id = uuidParam(req);
    // Permissão da área (e alvo admin = só Super Admin) antes de gravar bytes.
    await adminTx(req, null, async (db) => {
      const target = await one<{ role: string }>(db,
        'select role from public.profiles where id = $1 and deleted_at is null', [id]);
      if (!target) throw new ApiError(404, 'not_found', 'Cadastro não encontrado.');
      if (target.role === 'admin') {
        if (!await one(db, 'select 1 where public.is_superadmin()')) {
          throw new ApiError(403, 'forbidden', 'Somente o Super Admin pode trocar a foto da equipe.');
        }
      } else {
        await query(db, 'select public.require_admin($1)',
          [target.role === 'merchant' ? 'merchants' : 'couriers']);
      }
    });
    const { buf, mime } = await readUpload(req, 'avatars');
    const newPath = generatedPath(id, mime);
    await writeFileToDisk('avatars', newPath, buf);
    try {
      const old = await adminTx(req, null, async (db) => {
        const prev = await one<{ avatar_path: string | null; role: string }>(db,
          'select avatar_path, role from public.profiles where id = $1 and deleted_at is null', [id]);
        if (!prev) throw new ApiError(404, 'not_found', 'Cadastro não encontrado.');
        if (prev.role === 'admin') {
          if (!await one(db, 'select 1 where public.is_superadmin()')) {
            throw new ApiError(403, 'forbidden', 'Somente o Super Admin pode trocar a foto da equipe.');
          }
        } else {
          await query(db, 'select public.require_admin($1)', [prev.role === 'merchant' ? 'merchants' : 'couriers']);
        }
        await query(db, 'update public.profiles set avatar_path = $2 where id = $1', [id, newPath]);
        await query(db,
          `insert into public.files(bucket, path, owner_id, mime, size) values ('avatars', $1, $2, $3, $4)
           on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size`,
          [newPath, id, mime, buf.length]);
        if (prev.avatar_path) await query(db, "delete from public.files where bucket = 'avatars' and path = $1", [prev.avatar_path]);
        await query(db,
          `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
           values ($1, 'admin.replace_avatar', 'profiles', $2, $3::jsonb)`,
          [req.user!.id, id, JSON.stringify({ old_path: prev.avatar_path, new_path: newPath })]);
        return prev.avatar_path;
      });
      if (old && old !== newPath) await removeFileFromDisk('avatars', old);
    } catch (e) {
      await removeFileFromDisk('avatars', newPath);
      throw e;
    }
    return { ok: true, path: newPath };
  });

  // ------------------------------------------------------------ entregas
  app.get('/admin/deliveries', admin, async (req) => {
    const { limit, offset } = pagination(req, 500, 1000);
    return {
      deliveries: await adminTx(req, 'deliveries', (db) => query(db,
        `select d.id, d.code, d.status, d.created_at, d.delivered_at, d.pickup_name, d.recipient_name, d.recipient_phone,
           d.dropoff_address, d.dropoff_number, d.dropoff_district, d.package_category, d.distance_m, d.price_total_cents,
           d.platform_fee_cents, d.courier_payout_cents, d.payment_method, d.proof_method, d.cancel_reason,
           d.courier_id, cp.full_name as courier_name
         from public.deliveries d left join public.profiles cp on cp.id = d.courier_id
         order by d.created_at desc limit $1 offset $2`, [limit, offset])),
    };
  });

  app.get('/admin/deliveries/:id', admin, async (req) => {
    const id = uuidParam(req);
    return adminTx(req, 'deliveries', async (db) => ({
      history: await query(db, 'select id, event, created_at, reason, actor_role from public.delivery_status_history where delivery_id = $1 order by created_at', [id]),
      proof: await one(db, 'select kind, storage_path from public.delivery_proofs where delivery_id = $1', [id]),
    }));
  });

  app.post('/admin/deliveries/:id/cancel', admin, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ reason: z.string().min(3).max(300) }), req);
    const row = await adminTx(req, null, (db) =>
      one<{ result: { refund_id: string | null } }>(db, 'select public.admin_cancel_delivery($1, $2) as result', [id, b.reason]));
    let refund = 'none';
    if (row?.result.refund_id) refund = (await processRefunds(id)) > 0 ? 'sent' : 'requested';
    return { cancelled: true, refund };
  });

  // ------------------------------------------------------------ financeiro
  app.get('/admin/finance', admin, async (req) => adminTx(req, 'finance', async (db) => ({
    payments: await query(db,
      `select p.id, p.created_at, p.status, p.method, p.amount_cents, p.environment, d.code as delivery_code, d.pickup_name
       from public.payments p join public.deliveries d on d.id = p.delivery_id order by p.created_at desc limit 500`),
    refunds: await query(db, 'select id, created_at, status, amount_cents, reason, error from public.refunds order by created_at desc limit 200'),
    payouts: await query(db,
      `select po.id, po.created_at, po.status, po.amount_cents, po.period_start, po.period_end, po.error, pr.full_name as courier_name
       from public.payouts po join public.profiles pr on pr.id = po.courier_id order by po.created_at desc limit 200`),
    totals: await one(db,
      `select ((select coalesce(sum(amount_cents), 0) from public.platform_commissions where created_at >= date_trunc('month', now()))
              + (select coalesce(sum(amount_cents), 0) from public.subscription_payments
                  where status = 'confirmed' and paid_at >= date_trunc('month', now())))::bigint as commission_month,
              (select coalesce(sum(amount_cents), 0) from public.payments where status = 'confirmed' and confirmed_at >= date_trunc('month', now()))::bigint as received_month,
              (select coalesce(sum(available_cents), 0) from public.wallets)::bigint as wallets_available,
              (select coalesce(sum(pending_cents), 0) from public.wallets)::bigint as wallets_pending`),
  })));

  // ------------------------------------------------------------ tarifas e configurações
  app.get('/admin/pricing', admin, async (req) => ({
    pricing: await adminTx(req, 'pricing', (db) => query(db, 'select * from public.pricing_settings order by created_at desc limit 30')),
  }));
  app.post('/admin/pricing', admin, async (req) => {
    const b = parseBody(z.object({
      base_fare_cents: z.number().int().positive(), included_distance_m: z.number().int().min(0),
      per_km_cents: z.number().int().min(0),
      tier1_km: z.number().int().min(1).max(200).optional(),
      tier1_per_km_cents: z.number().int().min(0).optional(),
      tier2_per_km_cents: z.number().int().min(0).optional(),
      max_fare_cents: z.number().int().positive().optional(),
      platform_fee_bps: z.number().int().min(0).max(10000).optional(),
      notes: z.string().max(200).nullable().optional(),
    }), req);
    const row = await adminTx(req, null, async (db) => {
      const cfg = await getMonetizationConfig(db);
      const bps = b.platform_fee_bps ?? cfg.commission_bps;
      if ((b.max_fare_cents ?? 1500) < b.base_fare_cents) {
        throw new ApiError(400, 'invalid_pricing', 'Valor máximo por entrega não pode ser menor que a tarifa mínima.');
      }
      const created = await one<{ id: string }>(db, 'select public.admin_update_pricing($1,$2,$3,$4,$5,$6,$7,$8,$9) as id',
        [b.base_fare_cents, b.included_distance_m, b.per_km_cents, bps, b.notes ?? null,
         b.tier1_km ?? 14, b.tier1_per_km_cents ?? b.per_km_cents, b.tier2_per_km_cents ?? 150,
         b.max_fare_cents ?? 1500]);
      if (bps !== cfg.commission_bps) {
        await saveMonetizationConfig(db, { commission_bps: bps },
          { actorId: req.user!.id, reason: 'Comissão ajustada na tarifa', action: 'monetization.commission_update' });
      }
      return created;
    });
    return { id: row?.id };
  });
  app.get('/admin/settings', admin, async (req) => ({
    settings: await adminTx(req, 'settings', (db) => query(db, `select key, value, updated_at from public.app_settings where key not in ('settlement_hours','code_ttl_minutes','code_max_attempts','code_max_sends','call_sound') order by key`)),
  }));
  app.put('/admin/settings/:key', admin, async (req) => {
    const key = String((req.params as { key: string }).key).slice(0, 60);
    const b = parseBody(z.object({ value: z.number() }), req);
    await adminTx(req, null, (db) => query(db, 'select public.admin_update_setting($1, $2::jsonb)', [key, JSON.stringify(b.value)]));
    return { ok: true };
  });

  // ------------------------------------------------------------ dinâmica (Super Admin)
  // Comportamento dinâmico do sistema: busca, oferta, rota e tarifa.
  // Salvo no banco e usado de verdade pelo backend na hora.
  const DYNAMICS: Record<string, { min: number; max: number; def: number }> = {
    offer_ttl_s: { min: 5, max: 300, def: 20 },
    no_courier_timeout_s: { min: 30, max: 1800, def: 120 },
    max_offers_per_round: { min: 1, max: 50, def: 8 },
    max_active_deliveries: { min: 1, max: 10, def: 3 },
    courier_location_max_age_s: { min: 30, max: 1800, def: 120 },
    courier_online_max_age_s: { min: 3600, max: 86400, def: 43200 },
    route_deviation_tolerance_m: { min: 50, max: 2000, def: 300 },
    route_deviation_warn_after_s: { min: 30, max: 1800, def: 120 },
    route_deviation_cancel_after_s: { min: 30, max: 3600, def: 180 },
    route_deviation_max_accuracy_m: { min: 10, max: 500, def: 50 },
    route_deviation_min_points: { min: 2, max: 20, def: 3 },
    delivery_deadline_minutes: { min: 5, max: 240, def: 30 },
    same_route_max_extra_m: { min: 0, max: 10000, def: 1000 },
    same_route_max_extra_pct: { min: 0, max: 200, def: 20 },
    dispatch_radius_initial_m: { min: 100, max: 50000, def: 2000 },
    dispatch_radius_max_m: { min: 100, max: 100000, def: 10000 },
    preferred_courier_window_s: { min: 0, max: 600, def: 60 },
    preferred_courier_radius_m: { min: 100, max: 100000, def: 15000 },
    max_route_distance_m: { min: 1000, max: 300000, def: 60000 },
    max_stops_per_route: { min: 1, max: 20, def: 10 },
    // Mensalidade do entregador (espelho da configuração de monetização)
    courier_subscription_cents: { min: 0, max: 100000, def: 9990 },
    courier_trial_enabled: { min: 0, max: 1, def: 1 },
    courier_trial_days: { min: 1, max: 3650, def: 30 },
  };
  async function requireSuperadmin(req: FastifyRequest) {
    const ok = await tx(req.user!.id, (db) => one(db, 'select 1 where public.is_superadmin()'));
    if (!ok) throw new ApiError(403, 'forbidden', 'Somente Super Admin.');
  }
  app.get('/admin/dynamics', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, async (db) => {
      const rows = await query<{ key: string; value: unknown }>(db,
        'select key, value from public.app_settings where key = any($1)', [Object.keys(DYNAMICS)]);
      const values: Record<string, number> = {};
      for (const [k, cfg] of Object.entries(DYNAMICS)) {
        const row = rows.find((r) => r.key === k);
        values[k] = row ? Number(row.value) : cfg.def;
      }
      const cfg = await getMonetizationConfig(db);
      values.courier_subscription_cents = cfg.subscription_price_cents;
      values.courier_trial_enabled = cfg.trial_enabled ? 1 : 0;
      values.courier_trial_days = cfg.trial_days;
      const pricing = await one(db, 'select * from public.pricing_settings where active');
      return { dynamics: values, pricing };
    });
  });
  app.put('/admin/dynamics', admin, async (req) => {
    await requireSuperadmin(req);
    const b = parseBody(z.object({
      dynamics: z.record(z.string(), z.number()).optional(),
      pricing: z.object({
        base_fare_cents: z.number().int().positive(),
        included_distance_m: z.number().int().min(0),
        per_km_cents: z.number().int().min(0),
        tier1_km: z.number().int().min(1).max(200).optional(),
        tier1_per_km_cents: z.number().int().min(0).optional(),
        tier2_per_km_cents: z.number().int().min(0).optional(),
        max_fare_cents: z.number().int().positive().optional(),
        platform_fee_bps: z.number().int().min(0).max(10000).optional(),
      }).optional(),
    }), req);
    await tx(req.user!.id, async (db) => {
      for (const [k, v] of Object.entries(b.dynamics ?? {})) {
        const cfg = DYNAMICS[k];
        if (!cfg) throw new ApiError(400, 'unknown_dynamic', `Configuração desconhecida: ${k}`);
        if (!Number.isInteger(v) || v < cfg.min || v > cfg.max) {
          throw new ApiError(400, 'invalid_dynamic', `Valor fora do limite para ${k} (${cfg.min}–${cfg.max}).`);
        }
        await query(db,
          `insert into public.app_settings(key, value) values ($1, $2::jsonb)
           on conflict (key) do update set value = excluded.value, updated_at = now()`,
          [k, JSON.stringify(v)]);
      }
      // Mensalidade/período grátis da Dinâmica sincronizam a configuração
      // de monetização (nova versão auditada), sem ativar modelo sozinhos.
      const dyn = b.dynamics ?? {};
      const cfgPatch: Record<string, unknown> = {};
      if (dyn.courier_subscription_cents !== undefined) cfgPatch.subscription_price_cents = dyn.courier_subscription_cents;
      if (dyn.courier_trial_enabled !== undefined) cfgPatch.trial_enabled = dyn.courier_trial_enabled !== 0;
      if (dyn.courier_trial_days !== undefined) cfgPatch.trial_days = dyn.courier_trial_days;
      if (b.pricing?.platform_fee_bps !== undefined) cfgPatch.commission_bps = b.pricing.platform_fee_bps;
      if (Object.keys(cfgPatch).length) {
        const cfg = await getMonetizationConfig(db);
        const differs = Object.entries(cfgPatch).some(([k, v]) => (cfg as unknown as Record<string, unknown>)[k] !== v);
        if (differs) {
          await saveMonetizationConfig(db, cfgPatch,
            { actorId: req.user!.id, reason: 'Ajuste pela Dinâmica do Super Admin', action: 'monetization.dynamics_update' });
        }
      }
      if (b.pricing) {
        const cur = await one<Record<string, number>>(db, 'select * from public.pricing_settings where active');
        const bps = b.pricing.platform_fee_bps ?? Number(cur?.platform_fee_bps ?? 0);
        const changed = !cur || Number(cur.platform_fee_bps) !== bps
          || ['base_fare_cents', 'included_distance_m', 'per_km_cents', 'tier1_km', 'tier1_per_km_cents', 'tier2_per_km_cents', 'max_fare_cents']
            .some((f) => b.pricing![f as keyof typeof b.pricing] !== undefined
              && Number(cur[f]) !== b.pricing![f as keyof typeof b.pricing]);
        if (changed) {
          if ((b.pricing.max_fare_cents ?? Number(cur?.max_fare_cents ?? 1500)) < b.pricing.base_fare_cents) {
            throw new ApiError(400, 'invalid_pricing', 'Valor máximo por entrega não pode ser menor que a tarifa mínima.');
          }
          await query(db, 'select public.admin_update_pricing($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [b.pricing.base_fare_cents, b.pricing.included_distance_m, b.pricing.per_km_cents,
             bps, 'Dinâmica do Super Admin', b.pricing.tier1_km ?? Number(cur?.tier1_km ?? 14),
             b.pricing.tier1_per_km_cents ?? b.pricing.per_km_cents,
             b.pricing.tier2_per_km_cents ?? Number(cur?.tier2_per_km_cents ?? 150),
             b.pricing.max_fare_cents ?? Number(cur?.max_fare_cents ?? 1500)]);
        }
      }
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.update_dynamics', 'app_settings', 'dynamics', $2::jsonb)`,
        [req.user!.id, JSON.stringify(b)]);
    });
    return { ok: true };
  });

  // ------------------------------------------------- zonas de dinâmica
  const ZoneBody = z.object({
    name: z.string().trim().min(2).max(80),
    kind: z.enum(['circle', 'polygon']),
    center_lat: z.number().min(-90).max(90).nullable().optional(),
    center_lng: z.number().min(-180).max(180).nullable().optional(),
    radius_m: z.number().int().min(100).max(100000).nullable().optional(),
    polygon: z.array(z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })).max(200).optional(),
    multiplier_bps: z.number().int().min(1000).max(50000).optional(),
    base_fare_cents: z.number().int().positive().nullable().optional(),
    per_km_cents: z.number().int().min(0).nullable().optional(),
    dispatch_radius_initial_m: z.number().int().min(100).max(50000).nullable().optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    active: z.boolean().optional(),
  });
  const zoneCols = `id, name, kind, center_lat, center_lng, radius_m, polygon,
    multiplier_bps, base_fare_cents, per_km_cents, dispatch_radius_initial_m,
    color, active, created_at, updated_at`;
  function checkZoneShape(b: z.infer<typeof ZoneBody>) {
    if (b.kind === 'circle' && (b.center_lat == null || b.center_lng == null || !b.radius_m)) {
      throw new ApiError(400, 'invalid_zone', 'Zona circular precisa de centro e raio.');
    }
    if (b.kind === 'polygon' && (!b.polygon || b.polygon.length < 3)) {
      throw new ApiError(400, 'invalid_zone', 'Desenhe pelo menos 3 pontos no mapa.');
    }
  }
  app.get('/admin/zones', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, async (db) => ({
      zones: await query(db, `select ${zoneCols} from public.dynamics_zones order by created_at desc`),
    }));
  });
  app.post('/admin/zones', admin, async (req, reply) => {
    await requireSuperadmin(req);
    const b = parseBody(ZoneBody, req); checkZoneShape(b);
    const zone = await tx(req.user!.id, async (db) => {
      const row = await one(db,
        `insert into public.dynamics_zones(name, kind, center_lat, center_lng, radius_m, polygon,
           multiplier_bps, base_fare_cents, per_km_cents, dispatch_radius_initial_m, color, active, created_by)
         values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13) returning ${zoneCols}`,
        [b.name, b.kind, b.center_lat ?? null, b.center_lng ?? null, b.radius_m ?? null,
         JSON.stringify(b.polygon ?? []), b.multiplier_bps ?? 10000, b.base_fare_cents ?? null,
         b.per_km_cents ?? null, b.dispatch_radius_initial_m ?? null, b.color ?? '#FF5A00',
         b.active ?? true, req.user!.id]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.create_zone', 'dynamics_zones', $2, $3::jsonb)`,
        [req.user!.id, (row as { id: string }).id, JSON.stringify({ name: b.name, kind: b.kind })]);
      return row;
    });
    return reply.code(201).send({ zone });
  });
  app.put('/admin/zones/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(ZoneBody, req); checkZoneShape(b);
    const zone = await tx(req.user!.id, async (db) => {
      const row = await one(db,
        `update public.dynamics_zones set name=$2, kind=$3, center_lat=$4, center_lng=$5,
           radius_m=$6, polygon=$7::jsonb, multiplier_bps=$8, base_fare_cents=$9,
           per_km_cents=$10, dispatch_radius_initial_m=$11, color=$12, active=$13, updated_at=now()
         where id=$1 returning ${zoneCols}`,
        [id, b.name, b.kind, b.center_lat ?? null, b.center_lng ?? null, b.radius_m ?? null,
         JSON.stringify(b.polygon ?? []), b.multiplier_bps ?? 10000, b.base_fare_cents ?? null,
         b.per_km_cents ?? null, b.dispatch_radius_initial_m ?? null, b.color ?? '#FF5A00', b.active ?? true]);
      if (!row) throw new ApiError(404, 'zone_not_found', 'Zona não encontrada.');
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.update_zone', 'dynamics_zones', $2, $3::jsonb)`,
        [req.user!.id, id, JSON.stringify({ name: b.name, kind: b.kind, active: b.active ?? true })]);
      return row;
    });
    return { zone };
  });
  app.delete('/admin/zones/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    await tx(req.user!.id, async (db) => {
      const row = await one(db, 'delete from public.dynamics_zones where id=$1 returning id', [id]);
      if (!row) throw new ApiError(404, 'zone_not_found', 'Zona não encontrada.');
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.delete_zone', 'dynamics_zones', $2, '{}'::jsonb)`,
        [req.user!.id, id]);
    });
    return { ok: true };
  });

  // ---------------------------------------------------------- desafios
  const ChallengeBody = z.object({
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    target_deliveries: z.number().int().min(1).max(1000),
    reward_kind: z.enum(['bonus', 'manual']),
    bonus_cents: z.number().int().positive().nullable().optional(),
    benefit_text: z.string().trim().max(300).nullable().optional(),
    starts_at: z.string().datetime(),
    ends_at: z.string().datetime(),
    active: z.boolean().optional(),
  });
  const challengeCols = `id, title, description, target_deliveries, reward_kind,
    bonus_cents, benefit_text, starts_at, ends_at, active, created_at, updated_at`;
  function checkChallenge(b: z.infer<typeof ChallengeBody>) {
    if (new Date(b.ends_at) <= new Date(b.starts_at)) {
      throw new ApiError(400, 'invalid_challenge', 'O fim precisa ser depois do início.');
    }
    if (b.reward_kind === 'bonus' && !b.bonus_cents) {
      throw new ApiError(400, 'invalid_challenge', 'Informe o valor do bônus.');
    }
    if (b.reward_kind === 'manual' && !b.benefit_text?.trim()) {
      throw new ApiError(400, 'invalid_challenge', 'Descreva o benefício manual.');
    }
  }
  app.get('/admin/challenges', admin, async (req) => {
    await requireSuperadmin(req);
    return tx(req.user!.id, async (db) => ({
      challenges: await query(db,
        `select ${challengeCols},
                (select count(*)::int from public.challenge_completions cc
                  where cc.challenge_id = challenges.id) as completions_count
         from public.challenges order by created_at desc`),
      completions: await query(db,
        `select cc.id, cc.challenge_id, cc.courier_id, cc.deliveries_count,
                cc.bonus_cents, cc.completed_at, c.title as challenge_title,
                p.full_name as courier_name
         from public.challenge_completions cc
         join public.challenges c on c.id = cc.challenge_id
         join public.profiles p on p.id = cc.courier_id
         order by cc.completed_at desc limit 100`),
    }));
  });
  app.post('/admin/challenges', admin, async (req, reply) => {
    await requireSuperadmin(req);
    const b = parseBody(ChallengeBody, req); checkChallenge(b);
    const challenge = await tx(req.user!.id, async (db) => {
      const row = await one(db,
        `insert into public.challenges(title, description, target_deliveries, reward_kind,
           bonus_cents, benefit_text, starts_at, ends_at, active, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning ${challengeCols}`,
        [b.title, b.description ?? null, b.target_deliveries, b.reward_kind,
         b.reward_kind === 'bonus' ? b.bonus_cents : null,
         b.reward_kind === 'manual' ? b.benefit_text : null,
         b.starts_at, b.ends_at, b.active ?? true, req.user!.id]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.create_challenge', 'challenges', $2, $3::jsonb)`,
        [req.user!.id, (row as { id: string }).id, JSON.stringify({ title: b.title })]);
      return row;
    });
    return reply.code(201).send({ challenge });
  });
  app.put('/admin/challenges/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    const b = parseBody(ChallengeBody, req); checkChallenge(b);
    const challenge = await tx(req.user!.id, async (db) => {
      const row = await one(db,
        `update public.challenges set title=$2, description=$3, target_deliveries=$4,
           reward_kind=$5, bonus_cents=$6, benefit_text=$7, starts_at=$8, ends_at=$9,
           active=$10, updated_at=now()
         where id=$1 returning ${challengeCols}`,
        [id, b.title, b.description ?? null, b.target_deliveries, b.reward_kind,
         b.reward_kind === 'bonus' ? b.bonus_cents : null,
         b.reward_kind === 'manual' ? b.benefit_text : null,
         b.starts_at, b.ends_at, b.active ?? true]);
      if (!row) throw new ApiError(404, 'challenge_not_found', 'Desafio não encontrado.');
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.update_challenge', 'challenges', $2, $3::jsonb)`,
        [req.user!.id, id, JSON.stringify({ title: b.title, active: b.active ?? true })]);
      return row;
    });
    return { challenge };
  });
  app.delete('/admin/challenges/:id', admin, async (req) => {
    await requireSuperadmin(req);
    const id = uuidParam(req);
    await tx(req.user!.id, async (db) => {
      const row = await one(db, 'delete from public.challenges where id=$1 returning id', [id]);
      if (!row) throw new ApiError(404, 'challenge_not_found', 'Desafio não encontrado.');
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.delete_challenge', 'challenges', $2, '{}'::jsonb)`,
        [req.user!.id, id]);
    });
    return { ok: true };
  });

  // ------------------------------------------------------------ avisos
  // Quem receberia o aviso: motoboys aprovados (com status do Pix, para o
  // Admin selecionar ex. só quem está com Pix pendente) e contagem de lojistas.
  app.get('/admin/broadcast/recipients', admin, async (req) => adminTx(req, 'broadcast', async (db) => {
    const couriers = await query<{ id: string; full_name: string; pix_key: string | null }>(db,
      `select p.id, p.full_name, c.pix_key from public.profiles p
         join public.couriers c on c.id = p.id
        where p.role = 'courier' and c.approval_status = 'approved'
          and p.deleted_at is null and p.blocked_at is null
        order by p.full_name`);
    const merchants = await one<{ n: number }>(db,
      `select count(*)::int as n from public.profiles
        where role = 'merchant' and deleted_at is null and blocked_at is null`);
    return {
      couriers: couriers.map((c) => ({ id: c.id, full_name: c.full_name, pix_status: pixStatus(c.pix_key) })),
      merchants_count: merchants?.n ?? 0,
    };
  }));

  app.get('/admin/broadcast/templates', admin, async (req) => adminTx(req, 'broadcast', async () => ({
    templates: BROADCAST_TEMPLATES,
  })));

  app.post('/admin/broadcast', admin, async (req) => {
    const b = parseBody(z.object({
      audience: z.enum(['merchants', 'couriers', 'all']),
      title: z.string().trim().min(3).max(80), body: z.string().trim().min(3).max(500),
      link: z.string().max(120).nullable().optional(),
      courier_ids: z.array(z.string().uuid()).max(500).nullable().optional(),
      template_id: z.string().max(60).nullable().optional(),
    }), req);
    // Trava de público do modelo: Pix/repasse e demais modelos de motoboy
    // nunca vão para lojista, e modelo de lojista nunca vai para motoboy.
    const templateError = templateAudienceError(b.template_id, b.audience, b.link ?? null);
    if (templateError) throw new ApiError(422, 'template_audience', templateError);
    if (b.link && !isInternalAppLink(b.link)) {
      throw new ApiError(422, 'invalid_link', 'O destino do aviso precisa ser uma tela do app.');
    }
    const row = await adminTx(req, null, (db) => one<{ n: number }>(db,
      'select public.admin_broadcast($1, $2, $3, $4, $5, $6) as n',
      [b.audience, b.title, b.body, b.link ?? null, b.courier_ids?.length ? b.courier_ids : null, b.template_id ?? null]));
    return { recipients: row?.n ?? 0 };
  });

  // ------------------------------------------------------------ equipe
  app.get('/admin/team', admin, async (req) => adminTx(req, 'team', async (db) => ({
    members: await query(db,
      `select a.user_id, p.email, p.full_name, a.is_superadmin, a.permissions, a.active, a.created_at
       from public.admin_members a join public.profiles p on p.id = a.user_id order by a.created_at`),
    invites: await query(db,
      `select id, email, full_name, is_superadmin, permissions, expires_at, created_at from public.admin_invites
       where accepted_at is null order by created_at desc`),
  })));

  app.post('/admin/invites', admin, async (req, reply) => {
    const b = parseBody(z.object({
      email: z.string().email().max(254), full_name: z.string().trim().min(3).max(120),
      permissions: z.array(z.enum(PERMS)).max(PERMS.length), is_superadmin: z.boolean().optional(),
    }), req);
    const token = newToken();
    // Plantonista de suporte é cadastro do super admin (dono, 2026-12-16).
    if (b.permissions.includes('support')) {
      const ok = await adminTx(req, 'team', (db) => one(db, 'select 1 where public.is_superadmin()'));
      if (!ok) throw new ApiError(403, 'forbidden_permission', 'Somente o Super Admin cadastra o plantão de suporte.');
    }
    const row = await adminTx(req, null, (db) => one<{ id: string }>(db, 'select public.admin_create_invite($1, $2, $3, $4, $5) as id',
      [b.email.trim().toLowerCase(), b.full_name, b.permissions, !!b.is_superadmin, sha256Hex(token)]));
    return reply.code(201).send({ id: row?.id, link: inviteLink(token), token, expires_in_days: 7 });
  });

  // Renovar devolve um token novo: quem só tem 'team' não pode renovar (nem
  // revogar) convite de Super Admin ou com 'team' — capturaria a conta.
  async function assertCanManageInvite(req: FastifyRequest, id: string): Promise<void> {
    await adminTx(req, 'team', async (db) => {
      const inv = await one<{ is_superadmin: boolean; permissions: string[] }>(db,
        `select is_superadmin, permissions from public.admin_invites
          where id = $1 and accepted_at is null`, [id]);
      if (!inv) throw new ApiError(404, 'invite_not_found', 'Convite não encontrado.');
      if ((inv.is_superadmin || inv.permissions.includes('team') || inv.permissions.includes('support'))
          && !await one(db, 'select 1 where public.is_superadmin()')) {
        throw new ApiError(403, 'forbidden_permission', 'Somente o Super Admin gerencia este convite.');
      }
    });
  }

  app.post('/admin/invites/:id/renew', admin, async (req) => {
    const id = uuidParam(req);
    await assertCanManageInvite(req, id);
    const token = newToken();
    await adminTx(req, null, (db) => query(db, 'select public.admin_renew_invite($1, $2)', [id, sha256Hex(token)]));
    return { link: inviteLink(token), token, expires_in_days: 7 };
  });

  app.delete('/admin/invites/:id', admin, async (req) => {
    const id = uuidParam(req);
    await assertCanManageInvite(req, id);
    await adminTx(req, null, (db) => query(db, 'select public.admin_revoke_invite($1)', [id]));
    return { ok: true };
  });

  app.patch('/admin/members/:id', admin, async (req) => {
    const id = uuidParam(req);
    const b = parseBody(z.object({ permissions: z.array(z.enum(PERMS)), is_superadmin: z.boolean(), active: z.boolean() }), req);
    await adminTx(req, null, (db) => query(db, 'select public.admin_update_member($1, $2, $3, $4)', [id, b.permissions, b.is_superadmin, b.active]));
    return { ok: true };
  });

  // ------------------------------------------------------------ auditoria
  app.get('/admin/audit', admin, async (req) => {
    const { limit, offset } = pagination(req, 300, 1000);
    return {
      logs: await adminTx(req, 'audit', (db) => query(db,
        `select l.id, l.action, l.entity, l.entity_id, l.data, l.created_at, l.actor_id, p.full_name as actor_name
         from public.audit_logs l left join public.profiles p on p.id = l.actor_id
         order by l.created_at desc limit $1 offset $2`, [limit, offset])),
    };
  });
}
