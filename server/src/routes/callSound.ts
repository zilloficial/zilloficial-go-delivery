import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth';
import { one, query, tx } from '../db';
import { ApiError } from '../errors';
import { BUCKETS, fileUrl, generatedPath, removeFileFromDisk, sniffMime, writeFileToDisk } from '../uploads';

/**
 * Toque exclusivo de chamada de corrida.
 * - GET /call-sound: motoboy/Admin leem o som atual (padrão ou trocado).
 * - POST /admin/call-sound: só Admin (permissão settings) troca o som.
 * - DELETE /admin/call-sound: volta ao padrão embutido no app.
 * O arquivo fica no bucket público call-sounds e a escolha em app_settings,
 * então trocar vale na hora, sem deploy.
 */
export const CALL_SOUND_KEY = 'call_sound';
export const CALL_SOUND_BUCKET = 'call-sounds';

interface CallSoundSetting { path: string; mime: string; updated_at: string }

async function readSetting(db: Parameters<Parameters<typeof tx>[1]>[0]): Promise<CallSoundSetting | null> {
  const row = await one<{ value: CallSoundSetting | null }>(
    db, 'select value from public.app_settings where key = $1', [CALL_SOUND_KEY]);
  return row?.value?.path ? row.value : null;
}

export function callSoundRoutes(app: FastifyInstance): void {
  app.get('/call-sound', { preHandler: requireAuth() }, async (req) => {
    if (req.user!.role !== 'courier' && req.user!.role !== 'admin') {
      throw new ApiError(403, 'forbidden_role', 'Seu perfil não tem acesso a esta área.');
    }
    const setting = await tx(req.user!.id, readSetting);
    return setting
      ? { url: fileUrl(CALL_SOUND_BUCKET, setting.path), custom: true, updated_at: setting.updated_at }
      : { url: '', custom: false, updated_at: null };
  });

  app.post('/admin/call-sound', { preHandler: requireAuth('admin') }, async (req) => {
    const cfg = BUCKETS[CALL_SOUND_BUCKET];
    const data = await req.file({ limits: { fileSize: cfg.maxBytes, files: 1 } });
    if (!data) throw new ApiError(400, 'invalid_body', 'Envie um arquivo de som (mp3, ogg ou wav).');
    let buf: Buffer;
    try { buf = await data.toBuffer(); } catch { throw new ApiError(413, 'file_too_large', 'Som acima do limite de 3 MB.'); }
    if (buf.length > cfg.maxBytes) throw new ApiError(413, 'file_too_large', 'Som acima do limite de 3 MB.');
    const mime = sniffMime(buf);
    if (!mime || !cfg.mimeTypes.includes(mime)) {
      throw new ApiError(415, 'invalid_file_type', 'Envie um som mp3, ogg ou wav válido.');
    }
    const filePath = generatedPath('admin', mime);
    const previous = await tx(req.user!.id, async (db) => {
      await query(db, 'select public.require_admin($1)', ['settings']);
      const old = await readSetting(db);
      const setting: CallSoundSetting = { path: filePath, mime, updated_at: new Date().toISOString() };
      await query(db,
        `insert into public.app_settings(key, value) values ($1, $2::jsonb)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [CALL_SOUND_KEY, JSON.stringify(setting)]);
      await query(db,
        `insert into public.files(bucket, path, owner_id, mime, size) values ($1,$2,$3,$4,$5)
         on conflict (bucket, path) do update set mime = excluded.mime, size = excluded.size`,
        [CALL_SOUND_BUCKET, filePath, req.user!.id, mime, buf.length]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.update_call_sound', 'app_settings', $2, $3::jsonb)`,
        [req.user!.id, CALL_SOUND_KEY, JSON.stringify({ old, new: setting })]);
      return old;
    });
    await writeFileToDisk(CALL_SOUND_BUCKET, filePath, buf);
    if (previous?.path && previous.path !== filePath) {
      await removeFileFromDisk(CALL_SOUND_BUCKET, previous.path);
    }
    return { url: fileUrl(CALL_SOUND_BUCKET, filePath), custom: true };
  });

  app.delete('/admin/call-sound', { preHandler: requireAuth('admin') }, async (req) => {
    const previous = await tx(req.user!.id, async (db) => {
      await query(db, 'select public.require_admin($1)', ['settings']);
      const old = await readSetting(db);
      await query(db, 'delete from public.app_settings where key = $1', [CALL_SOUND_KEY]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'admin.reset_call_sound', 'app_settings', $2, $3::jsonb)`,
        [req.user!.id, CALL_SOUND_KEY, JSON.stringify({ old })]);
      return old;
    });
    if (previous?.path) await removeFileFromDisk(CALL_SOUND_BUCKET, previous.path);
    return { url: '', custom: false };
  });
}
