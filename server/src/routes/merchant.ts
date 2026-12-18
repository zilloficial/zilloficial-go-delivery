import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { hitRateLimit, one, query, tx, type Db } from '../db';
import { ApiError } from '../errors';
import { sanitizePath } from '../uploads';
import { digits, pagination, parseBody } from './helpers';
import { checkCnpjCnae, CNAE_BLOCK_MESSAGE, type CnaeCheck } from '../cnae';

export function isValidCNPJ(v: string): boolean {
  const c = digits(v);
  if (c.length !== 14 || /^(\d)\1{13}$/.test(c)) return false;
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = w.reduce((acc, wi, i) => acc + Number(c[i]) * wi, 0);
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(c[12]) && calc(13) === Number(c[13]);
}

// CNAE de entregador não cadastra loja: bloqueia na hora se qualquer CNAE
// (principal ou secundário) for de entrega/transporte. Consulta falhou ->
// 'unknown', Admin confere.
export async function assertStoreCnae(cnpj: string): Promise<CnaeCheck> {
  const check = await checkCnpjCnae(cnpj);
  if (check.blocked) throw new ApiError(422, 'cnae_entregador', CNAE_BLOCK_MESSAGE);
  return check;
}
export async function saveCnaeCheck(db: Db, uid: string, check: CnaeCheck): Promise<void> {
  await query(db, `update public.merchants set cnae_primary=$2, cnae_primary_desc=$3,
    cnae_secondary=$4::jsonb, cnae_status=$5, cnae_checked_at=now() where id=$1`,
    [uid, check.primary?.code ?? null, check.primary?.description ?? null,
     JSON.stringify(check.secondary), check.status]);
}

export function merchantRoutes(app: FastifyInstance): void {
  app.post('/merchant/me/documents', { preHandler: requireAuth('merchant') }, async req => {
    const uid=req.user!.id;
    const b=parseBody(z.object({
      cnpj:z.string().regex(/^\d{14}$/).refine(isValidCNPJ),
      what_sells:z.string().trim().min(3).max(300).optional(),
      files:z.object({registration:z.string(),cnpj:z.string(),address:z.string(),identity:z.string(),storefront:z.string()})
    }),req);
    const cnae=await assertStoreCnae(b.cnpj);
    await tx(uid,async db=>{
      const merchant=await one<{what_sells:string|null}>(db,"select what_sells from public.merchants where id=$1 and document_status in ('pending','rejected') for update",[uid]);
      if (!merchant)
        throw new ApiError(409,'not_editable','Cadastro já enviado.');
      if (!await one(db,'select 1 from public.merchant_addresses where merchant_id=$1 and is_default',[uid]))
        throw new ApiError(400,'missing_address','Cadastre o endereço de coleta.');
      // "O que a loja vende": obrigatório para ir à análise (vem do cadastro
      // novo ou é preenchido aqui por loja antiga ainda não aprovada).
      const whatSells=b.what_sells ?? merchant.what_sells?.trim();
      if (!whatSells || whatSells.length<3)
        throw new ApiError(400,'missing_what_sells','Conte o que a loja vende.');
      const paths=Object.values(b.files);
      const owned=await query<{path:string;mime:string}>(db,"select path,mime from public.files where bucket='merchant-documents' and owner_id=$1 and path=any($2::text[])",[uid,paths]);
      if (owned.length!==5) throw new ApiError(400,'missing_documents','Envie os quatro documentos e a foto da fachada em arquivos separados.');
      // Fachada é foto: PDF não serve (mime já conferido por magic bytes no upload).
      const storefront=owned.find(f=>f.path===b.files.storefront);
      if (!storefront || !storefront.mime.startsWith('image/'))
        throw new ApiError(400,'storefront_not_image','A foto da fachada precisa ser uma imagem.');
      await query(db,'update public.merchants set cnpj=$2,what_sells=$3 where id=$1',[uid,b.cnpj,whatSells]);
      await saveCnaeCheck(db,uid,cnae);
      await query(db,'delete from public.merchant_documents where merchant_id=$1',[uid]);
      for (const [type,path] of Object.entries(b.files))
        await query(db,'insert into public.merchant_documents(merchant_id,doc_type,storage_path) values ($1,$2,$3)',[uid,type,path]);
      await query(db,"update public.merchants set document_status='in_review',document_revision=gen_random_uuid(),document_notes=null where id=$1",[uid]);
    });
    return {ok:true};
  });

  // Loja já aprovada/legacy: pode enviar/trocar a foto da fachada sem voltar
  // para análise (a exigência vale para novas análises). Quem está pendente/
  // reprovado envia a fachada junto com os documentos, acima.
  app.post('/merchant/me/storefront', { preHandler: requireAuth('merchant') }, async req => {
    const uid=req.user!.id;
    const b=parseBody(z.object({path:z.string().max(300)}),req);
    await tx(uid,async db=>{
      if (!await one(db,"select 1 from public.merchants where id=$1 and document_status in ('approved','legacy') for update",[uid]))
        throw new ApiError(409,'not_editable','Envie a foto da fachada junto com os documentos da loja.');
      const file=await one<{mime:string}>(db,"select mime from public.files where bucket='merchant-documents' and owner_id=$1 and path=$2",[uid,b.path]);
      if (!file) throw new ApiError(400,'invalid_path','Foto da fachada inválida.');
      if (!file.mime.startsWith('image/'))
        throw new ApiError(400,'storefront_not_image','A foto da fachada precisa ser uma imagem.');
      await query(db,`insert into public.merchant_documents(merchant_id,doc_type,storage_path) values ($1,'storefront',$2)
        on conflict (merchant_id,doc_type) do update set storage_path=excluded.storage_path`,[uid,b.path]);
    });
    return {ok:true};
  });

  app.get('/merchant/me', { preHandler: requireAuth('merchant') }, async (req) => {
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      const merchant = await one(db, `select m.*, public.is_test_account(m.id) as is_test_account,
        (select d.storage_path from public.merchant_documents d where d.merchant_id = m.id and d.doc_type = 'storefront') as storefront_path
        from public.merchants m where m.id = $1`, [uid]);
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
      cnpj: z.string().transform(digits).pipe(z.string().regex(/^\d{14}$/).refine(isValidCNPJ)).nullable().optional(),
      segment: z.string().trim().max(120).nullable().optional(),
      what_sells: z.string().trim().min(3).max(300).nullable().optional(),
      logo_path: z.string().max(300).nullable().optional(),
      business_phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).nullable().optional(),
    }), req);
    if (b.logo_path) {
      let clean: string;
      try { clean = sanitizePath(b.logo_path); } catch {
        throw new ApiError(400, 'invalid_path', 'Logo inválida.');
      }
      if (clean !== b.logo_path || !clean.startsWith(`${req.user!.id}/`)) {
        throw new ApiError(400, 'invalid_path', 'Logo inválida.');
      }
    }
    const cnae = b.cnpj ? await assertStoreCnae(b.cnpj) : null;
    const merchant = await tx(req.user!.id, async (db) => {
      const current = await one<{ trade_name: string; legal_name: string | null; cnpj: string | null; document_status: string }>(db,
        'select trade_name, legal_name, cnpj, document_status from public.merchants where id = $1', [req.user!.id]);
      if (current && ['approved','legacy'].includes(current.document_status)
          && ((b.trade_name !== undefined && b.trade_name !== current.trade_name)
            || (b.legal_name !== undefined && b.legal_name !== current.legal_name)
            || (b.cnpj !== undefined && b.cnpj !== current.cnpj)))
        throw new ApiError(403, 'identity_locked', 'Nome da loja aprovado só muda pelo suporte, com nova conferência.');
      if (b.logo_path && !await one(db, `select 1 from public.files
          where bucket = 'merchant-logos' and path = $1 and owner_id = $2`,
          [b.logo_path, req.user!.id])) {
        throw new ApiError(400, 'invalid_path', 'Logo inválida.');
      }
      return one(db,
        `update public.merchants set
           trade_name = coalesce($2, trade_name),
           legal_name = case when $3::boolean then $4 else legal_name end,
           cnpj = case when $5::boolean then $6 else cnpj end,
           segment = case when $7::boolean then $8 else segment end,
           logo_path = case when $9::boolean then $10 else logo_path end,
           business_phone = case when $11::boolean then $12 else business_phone end,
           what_sells = case when $13::boolean then $14 else what_sells end
         where id = $1 returning *`,
        [req.user!.id, b.trade_name ?? null,
         b.legal_name !== undefined, b.legal_name ?? null,
         b.cnpj !== undefined, b.cnpj ?? null,
         b.segment !== undefined, b.segment ?? null,
         b.logo_path !== undefined, b.logo_path ?? null,
         b.business_phone !== undefined, b.business_phone ?? null,
         b.what_sells !== undefined, b.what_sells ?? null]);
    });
    if (cnae) await tx(req.user!.id, (db) => saveCnaeCheck(db, req.user!.id, cnae));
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

  // Entregadores próximos para a tela do lojista: online (inclusive em
  // segundo plano, pela última localização conhecida dentro da janela de
  // presença) e OFFLINE na última localização conhecida (marcador
  // vermelho), sempre posição APROXIMADA (grade de ~100 m), primeiro nome,
  // status e horário da última posição ("visto há X" no front). Offline
  // não recebe chamados; online em segundo plano recebe e acorda pelo push.
  app.get('/merchant/couriers-near', { preHandler: requireAuth('merchant') }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const lat = Number(q.lat);
    const lng = Number(q.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new ApiError(400, 'invalid_points', 'Informe lat/lng válidos.');
    }
    return tx(req.user!.id, async (db) => {
      await query(db, `select public.require_role('merchant')`);
      if (!(await hitRateLimit(db, `couriers-near:${req.user!.id}`, 60))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas consultas. Aguarde um minuto.');
      }
      // Posição (mesmo aproximada/offline) só para lojista aprovado: conta
      // recém-criada não enumera motoboys sondando lat/lng arbitrários.
      if (!await one(db, `select 1 from public.merchants
          where id = $1 and public.merchant_approved_or_test(id)`, [req.user!.id])) {
        throw new ApiError(403, 'merchant_documents', 'Aguarde a aprovação dos documentos da loja.');
      }
      await query(db, 'select public.expire_stale_courier_presence()');
      const couriers = await query(db,
        // Online ~100 m; offline bem mais grosso (~1 km) — última posição
        // de quem está em casa não é dado do lojista.
        `select c.id, split_part(p.full_name, ' ', 1) as first_name, p.avatar_path,
           round(l.lat::numeric, case when c.is_online then 3 else 2 end)::float8 as lat,
           round(l.lng::numeric, case when c.is_online then 3 else 2 end)::float8 as lng,
           public.haversine_m(l.lat, l.lng, $1, $2)::int as distance_m,
           c.is_online,
           case when c.is_online then 'online' else 'offline' end as status,
           l.recorded_at as last_location_at,
           l.recorded_at as last_seen_at,
           l.recorded_at,
           case when c.is_online then exists (
             select 1 from public.deliveries d where d.courier_id = c.id
               and public.is_active_status(d.status)) else false end as busy,
           public.courier_subscription_eligible(c.id) as eligible
         from public.couriers c
         join public.profiles p on p.id = c.id
         join public.courier_locations l on l.courier_id = c.id
         where public.courier_approved_or_test(c.id) and p.deleted_at is null
           and p.blocked_at is null and p.banned_at is null and p.suspended_until is null
           and public.haversine_m(l.lat, l.lng, $1, $2) <= 10000
           and (not c.is_online
             or l.recorded_at > now() - make_interval(secs => public.courier_presence_window_s()))
         order by c.is_online desc, distance_m limit 100`, [lat, lng]);
      const off = await one<{ count: number }>(db,
        `select count(*)::int as count from public.couriers c
         join public.profiles p on p.id = c.id
         where public.courier_approved_or_test(c.id) and not c.is_online
           and p.deleted_at is null and p.blocked_at is null
           and p.banned_at is null and p.suspended_until is null`);
      return { couriers, offline_count: off?.count ?? 0 };
    });
  });

  // Créditos do app: saldo + extrato do lojista.
  app.get('/merchant/credits', { preHandler: requireAuth('merchant') }, async (req) => {
    const { limit, offset } = pagination(req, 50);
    return tx(req.user!.id, async (db) => {
      const wallet = await one<{ balance_cents: number; reserved_cents: number }>(db,
        'select balance_cents, reserved_cents from public.merchant_credit_wallets where merchant_id = $1', [req.user!.id]);
      const transactions = await query(db,
        `select t.id, t.kind, t.amount_cents, t.balance_after_cents, t.description, t.delivery_id, d.code as delivery_code, t.created_at
           from public.merchant_credit_transactions t
           left join public.deliveries d on d.id = t.delivery_id
          where t.merchant_id = $1 order by t.created_at desc limit $2 offset $3`,
        [req.user!.id, limit, offset]);
      const balance = Number(wallet?.balance_cents ?? 0);
      const reserved = Number(wallet?.reserved_cents ?? 0);
      return { balance_cents: balance, reserved_cents: reserved, available_cents: balance - reserved, transactions };
    });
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
