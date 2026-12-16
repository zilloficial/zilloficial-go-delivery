import fs from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { optionalUser, requireAuth, type AuthedUser } from '../auth';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import {
  BUCKETS, diskPath, fileUrl, generatedPath, removeFileFromDisk, sanitizePath, signFileToken,
  sniffMime, verifyFileToken, writeFileToDisk,
} from '../uploads';
import { parseBody } from './helpers';

/**
 * Uploads e leitura de arquivos (substitui o Storage do Supabase).
 * Regras de pasta espelham as policies originais:
 *   avatars/merchant-logos/courier-documents: pasta = id do usuário
 *   delivery-proofs: pasta = id da entrega, só o motoboy dela em arrived_dropoff
 * Leitura: merchant-logos público; demais dono/partes da entrega, via Bearer
 * ou token curto HMAC (?token=, ver POST /files/token).
 */
async function assertCanRead(
  user: AuthedUser | null, bucket: string, filePath: string, token: string | undefined,
): Promise<void> {
  const cfg = BUCKETS[bucket];
  if (cfg.publicRead) return;
  if (token && verifyFileToken(bucket, filePath, token)) return;
  if (!user) throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
  const firstSegment = filePath.split('/')[0];
  // equipe com a permissão da área lê documentos, fotos e comprovantes
  if (user.role === 'admin') {
    const perms = bucket === 'merchant-documents' ? ['merchants']
      : bucket === 'delivery-proofs' ? ['deliveries']
      : bucket === 'avatars' ? ['couriers', 'merchants', 'deliveries']
      : ['couriers'];
    const ok = await tx(user.id, (db) =>
      one<{ ok: boolean }>(db,
        'select exists(select 1 from unnest($1::text[]) as p where public.has_admin_perm(p)) as ok', [perms]));
    if (ok?.ok) return;
  }
  if (bucket === 'avatars') {
    if (firstSegment === user.id) return;
    const rel = await tx(user.id, (db) =>
      one(db, `select 1 as ok from public.deliveries where merchant_id = $1 and courier_id::text = $2
               union all
               select 1 from public.couriers c join public.profiles p on p.id = c.id
                where c.id::text = $2 and c.approval_status = 'approved' and c.is_online
                  and $3 = 'merchant'
                  and p.deleted_at is null and p.blocked_at is null and p.banned_at is null
               limit 1`,
        [user.id, firstSegment, user.role]));
    if (rel) return;
  } else if (bucket === 'courier-documents' || bucket === 'merchant-documents') {
    if (firstSegment === user.id) return;
  } else if (bucket === 'delivery-proofs') {
    const rel = await tx(user.id, (db) =>
      one(db, 'select 1 as ok from public.deliveries where id::text = $1 and (merchant_id = $2 or courier_id = $2) limit 1',
        [firstSegment, user.id]));
    if (rel) return;
  }
  throw new ApiError(403, 'forbidden_role', 'Sem acesso a este arquivo.');
}

export function fileRoutes(app: FastifyInstance): void {
  app.post('/uploads/:bucket', { preHandler: requireAuth() }, async (req, reply) => {
    const bucket = (req.params as { bucket: string }).bucket;
    const cfg = BUCKETS[bucket];
    if (!cfg) throw new ApiError(404, 'bucket_not_found', 'Bucket não encontrado.');
    const user = req.user!;
    if ((bucket === 'merchant-logos' || bucket === 'merchant-documents') && user.role !== 'merchant') {
      throw new ApiError(403, 'forbidden_role', 'Seu perfil não tem acesso a esta área.');
    }
    if ((bucket === 'courier-documents' || bucket === 'delivery-proofs') && user.role !== 'courier') {
      throw new ApiError(403, 'forbidden_role', 'Seu perfil não tem acesso a esta área.');
    }

    if (bucket === 'call-sounds')
      throw new ApiError(403, 'forbidden', 'Som de chamada só pelo Admin.');
    await tx(user.id, async (db) => {
      if (!(await hitRateLimit(db, `upload:${user.id}`, 20)))
        throw new ApiError(429, 'too_many_requests', 'Muitos envios. Aguarde um minuto.');
      const quota = await one<{ files: number; bytes: number }>(db,
        'select count(*)::int as files, coalesce(sum(size),0)::bigint as bytes from public.files where owner_id = $1', [user.id]);
      if ((quota?.files ?? 0) >= 300 || (quota?.bytes ?? 0) >= 150 * 1024 * 1024)
        throw new ApiError(429, 'upload_quota', 'Limite de arquivos atingido. Fale com o suporte.');
    });
    if (bucket==='splash' && !(user.role==='admin' && await tx(user.id,db=>one(db,'select 1 where public.is_superadmin()'))))
      throw new ApiError(403,'forbidden','Apenas o Super Admin pode trocar a abertura.');
    const data = await req.file({ limits: { fileSize: cfg.maxBytes, files: 1 } });
    if (!data) throw new ApiError(400, 'invalid_body', 'Envie um arquivo (multipart, campo "file").');
    const fields = data.fields as Record<string, { value?: unknown } | undefined>;
    const fieldPath = typeof fields.path?.value === 'string' ? fields.path.value : undefined;
    const deliveryId = typeof fields.delivery_id?.value === 'string' ? fields.delivery_id.value : undefined;

    let buf: Buffer;
    try {
      buf = await data.toBuffer();
    } catch {
      throw new ApiError(413, 'file_too_large', 'Arquivo acima do limite do bucket.');
    }
    if (buf.length > cfg.maxBytes) throw new ApiError(413, 'file_too_large', 'Arquivo acima do limite do bucket.');
    const mime = sniffMime(buf);
    if (!mime || !cfg.mimeTypes.includes(mime)) {
      throw new ApiError(415, 'invalid_file_type', 'Tipo de arquivo não permitido neste bucket.');
    }

    let filePath: string;
    if (bucket === 'delivery-proofs') {
      const folder = deliveryId ?? fieldPath?.split('/')[0];
      if (!folder || !z.string().uuid().safeParse(folder).success) {
        throw new ApiError(400, 'invalid_path', 'Informe delivery_id (ou path iniciado pelo id da entrega).');
      }
      const delivery = await tx(user.id, (db) =>
        one<{ status: string }>(db,
          'select status from public.deliveries where id = $1 and courier_id = $2', [folder, user.id]));
      if (!delivery || delivery.status !== 'arrived_dropoff') {
        throw new ApiError(403, 'forbidden_role', 'Comprovante só pode ser enviado na chegada ao destino.');
      }
      filePath = sanitizePath(fieldPath && fieldPath.startsWith(`${folder}/`) ? fieldPath : generatedPath(folder, mime));
    } else {
      filePath = sanitizePath(bucket.endsWith('-documents') ? generatedPath(user.id, mime) : fieldPath ?? generatedPath(user.id, mime));
      if (!filePath.startsWith(`${user.id}/`)) {
        throw new ApiError(403, 'forbidden_role', 'A pasta do arquivo deve ser o seu id.');
      }
    }

    // Upsert só sobre arquivo próprio (ou novo)
    const existing = await tx(user.id, (db) =>
      one<{ owner_id: string }>(db, 'select owner_id from public.files where bucket = $1 and path = $2', [bucket, filePath]));
    if (existing && existing.owner_id !== user.id) {
      throw new ApiError(403, 'forbidden_role', 'Sem acesso a este arquivo.');
    }
    await writeFileToDisk(bucket, filePath, buf);
    let file;
    try {
      file = await tx(user.id, (db) =>
        one(db,
          `insert into public.files(bucket, path, owner_id, mime, size) values ($1, $2, $3, $4, $5)
           on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size
           returning id, bucket, path, mime, size, created_at`,
          [bucket, filePath, user.id, mime, buf.length]));
    } catch (e) {
      if (!existing) await removeFileFromDisk(bucket, filePath).catch(() => undefined);
      throw e;
    }
    return reply.code(201).send({
      file,
      path: filePath,
      url: fileUrl(bucket, filePath, !cfg.publicRead),
    });
  });

  // Token curto de leitura (para <img> e provedor de verificação)
  app.post('/files/token', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({
      bucket: z.string().max(40),
      path: z.string().max(300),
      ttl_seconds: z.number().int().min(60).max(600).optional(),
    }), req);
    if (!BUCKETS[b.bucket]) throw new ApiError(404, 'bucket_not_found', 'Bucket não encontrado.');
    await tx(req.user!.id, async (db) => {
      if (!(await hitRateLimit(db, `file-token:${req.user!.id}`, 120)))
        throw new ApiError(429, 'too_many_requests', 'Muitas requisições. Aguarde um minuto.');
    });
    const filePath = sanitizePath(b.path);
    await assertCanRead(req.user!, b.bucket, filePath, undefined);
    const { token, expires_at } = signFileToken(b.bucket, filePath, b.ttl_seconds ?? 600);
    return { url: `${fileUrl(b.bucket, filePath)}?token=${token}`, token, expires_at };
  });

  app.get('/files/:bucket/*', async (req: FastifyRequest, reply) => {
    const params = req.params as { bucket: string; '*': string };
    const bucket = params.bucket;
    if (!BUCKETS[bucket]) throw new ApiError(404, 'bucket_not_found', 'Bucket não encontrado.');
    const filePath = sanitizePath(decodeURIComponent(params['*']));
    const token = (req.query as Record<string, string | undefined>).token;
    const user = await optionalUser(req);
    await assertCanRead(user, bucket, filePath, token);
    const meta = await tx(user?.id ?? null, (db) =>
      one<{ mime: string; size: number }>(db,
        'select mime, size from public.files where bucket = $1 and path = $2', [bucket, filePath]));
    const full = diskPath(bucket, filePath);
    if (!meta || !fs.existsSync(full)) throw new ApiError(404, 'file_not_found', 'Arquivo não encontrado.');
    reply.header('Content-Type', meta.mime);
    // Bytes são conferidos só por magic bytes: nunca deixar o navegador
    // farejar outro tipo (ex.: HTML embutido) a partir do arquivo enviado.
    reply.header('X-Content-Type-Options', 'nosniff');
    // Documento/PDF baixa como anexo; imagem pública continua inline.
    if (!BUCKETS[bucket].publicRead) {
      reply.header('Content-Disposition', 'attachment');
    }
    reply.header('Content-Length', String(meta.size));
    reply.header('Cache-Control', BUCKETS[bucket].publicRead ? 'public, max-age=86400' : 'private, max-age=300');
    return reply.send(fs.createReadStream(full));
  });
}
