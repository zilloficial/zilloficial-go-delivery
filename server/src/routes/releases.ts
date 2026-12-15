import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { one, pool, query, tx } from '../db';
import { ApiError } from '../errors';
import { APP_VERSION, compareVersions, hasUpdateAvailable, highestVersion, isValidVersion, nextPublishedVersion } from '../version';
import { parseBody } from './helpers';

/**
 * Publicação de versão do aplicativo (botão "Publicar versão" do painel).
 *
 * - GET  /app-version              público: versão liberada aos usuários.
 * - GET  /admin/app-release        somente Super Admin: estado completo.
 * - POST /admin/app-release/preview prepara/atualiza (ou limpa, com version=null)
 *                                  a versão em preparação — só a equipe vê.
 * - POST /admin/app-release/publish promove a preparação a publicada e registra
 *                                  quem publicou e quando (auditoria).
 * - POST /admin/app-release/publish-next
 *                                  botão "Atualizar" de um clique: publica a
 *                                  versão implantada (maior entre preparação,
 *                                  servidor e app do painel) quando ela é
 *                                  maior que a publicada; sem atualização
 *                                  disponível, recusa com 409
 *                                  no_update_available e não altera nada.
 *
 * O botão controla quando os usuários são avisados/liberados para atualizar;
 * o deploy do código em si continua sendo o push (front) e a aplicação do
 * backend no painel da hospedagem.
 */

interface ReleaseRow {
  published_version: string;
  published_build_id: string | null;
  published_notes: string | null;
  published_by: string | null;
  published_by_name: string | null;
  published_at: string | null;
  published_seq: number;
  preview_version: string | null;
  preview_build_id: string | null;
  preview_notes: string | null;
  preview_by: string | null;
  preview_by_name: string | null;
  preview_updated_at: string | null;
  updated_at: string;
  [k: string]: unknown;
}

const SELECT_STATE = `
  select r.previous_version, r.published_version, r.published_build_id, r.published_notes, r.published_by, r.published_seq,
         pp.full_name as published_by_name, r.published_at,
         r.preview_version, r.preview_build_id, r.preview_notes, r.preview_by,
         pv.full_name as preview_by_name, r.preview_updated_at, r.updated_at
    from public.app_releases r
    left join public.profiles pp on pp.id = r.published_by
    left join public.profiles pv on pv.id = r.preview_by
   where r.id = 1`;

function adminTx<T>(req: FastifyRequest, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  return tx(req.user!.id, async (db) => {
    // Estado e publicação da versão são exclusivos do Super Admin
    // (aba Admin › Versão do app); equipe com permissão 'releases' não acessa.
    if (!await one(db,'select 1 where public.is_superadmin()'))
      throw new ApiError(403,'forbidden','Somente o Super Admin pode ver e atualizar a versão do app.');
    return fn(db);
  });
}

async function state(db: PoolClient): Promise<ReleaseRow> {
  const row = await one<ReleaseRow>(db, SELECT_STATE);
  if (!row) throw new ApiError(503, 'integration_not_configured', 'Estado de versão não inicializado no banco.');
  return row;
}

export function releaseRoutes(app: FastifyInstance): void {
  const admin = { preHandler: requireAuth('admin') };

  app.get('/app-version', async () => {
    const row = await one<{ published_version: string; published_build_id: string | null; published_notes: string | null; published_at: string | null; published_seq: number }>(
      pool,
      'select published_version, published_build_id, published_notes, published_at, published_seq from public.app_releases where id = 1',
    ).catch(() => null);
    return {
      version: row?.published_version ?? '1.0.0',
      build_id: row?.published_build_id ?? null,
      notes: row?.published_notes ?? null,
      published_at: row?.published_at ?? null,
      seq: row ? Number(row.published_seq) : null,
    };
  });

  app.get('/admin/app-release', admin, async (req) => {
    const q = (req.query ?? {}) as { app_version?: string; build_id?: string };
    const seenBuild = q.build_id?.trim() || null;
    const { release, seenCount } = await adminTx(req, async (db) => {
      const release = await state(db);
      // Registra o build implantado que o painel está rodando: cada deploy
      // novo visto desde a última publicação conta 1 no badge da aba.
      if (seenBuild && seenBuild !== release.published_build_id)
        await query(db, 'insert into public.app_builds_seen (build_id) values ($1) on conflict do nothing', [seenBuild]);
      const row = await one<{ n: number }>(db,
        'select count(*)::int as n from public.app_builds_seen where build_id is distinct from $1',
        [release.published_build_id]);
      return { release, seenCount: row?.n ?? 0 };
    });
    const candidate = highestVersion(release.preview_version, APP_VERSION, q.app_version);
    const updateAvailable = hasUpdateAvailable({
      publishedVersion: release.published_version,
      publishedBuildId: release.published_build_id,
      candidateVersion: candidate,
      buildId: q.build_id,
    });
    return {
      release: {
        ...release,
        published_seq: Number(release.published_seq),
        server_version: APP_VERSION,
        update_available: updateAvailable,
        // Quantas atualizações aguardam o clique: builds novos vistos
        // desde a última publicação (no mínimo 1 se há atualização).
        pending_count: updateAvailable ? Math.max(1, seenCount) : 0,
      },
    };
  });

  app.post('/admin/app-release/rollback',admin,async req=>{
    const b=parseBody(z.object({current:z.string(),previous:z.string()}),req);
    const release=await adminTx(req,async db=>{
      if (!await one(db,'select 1 where public.is_superadmin()')) throw new ApiError(403,'forbidden','Somente Super Admin.');
      const changed=await one(db,`update public.app_releases set published_version=previous_version,
        published_notes=previous_notes,published_build_id=previous_build_id,preview_build_id=null,published_by=$1,published_at=now(),published_seq=published_seq+1,preview_version=null,
        preview_notes=null,preview_by=null,preview_updated_at=null
        where id=1 and published_version=$2 and previous_version=$3 returning id`,[req.user!.id,b.current,b.previous]);
      if (!changed) throw new ApiError(409,'version_changed','A versão mudou. Reabra o painel.');
      await query(db,'delete from public.app_builds_seen');
      await query(db,"select public.audit('admin.rollback','app_releases','1',$1::jsonb)",[JSON.stringify(b)]);
      return state(db);
    });
    return {release};
  });

  app.post('/admin/app-release/preview', admin, async (req) => {
    const b = parseBody(z.object({
      version: z.string().trim().max(20).nullable(),
      notes: z.string().trim().max(1000).nullable().optional(),
      build_id: z.string().trim().max(128).nullable().optional(),
    }), req);
    const release = await adminTx(req, async (db) => {
      const cur = await state(db);
      if (b.version === null) {
        await query(db,
          `update public.app_releases
              set preview_version = null, preview_build_id = null, preview_notes = null, preview_by = null, preview_updated_at = null
            where id = 1`);
        await query(db, `select public.audit('admin.prepare_release', 'app_releases', '1', $1::jsonb)`,
          [JSON.stringify({ cleared: true, was: cur.preview_version })]);
        return state(db);
      }
      if (!isValidVersion(b.version)) {
        throw new ApiError(400, 'invalid_version', 'Informe a versão no formato x.y.z (ex.: 1.1.0).');
      }
      if (compareVersions(b.version, cur.published_version) <= 0) {
        throw new ApiError(409, 'version_not_newer',
          `A versão em preparação precisa ser maior que a publicada (${cur.published_version}).`);
      }
      await query(db,
        `update public.app_releases
            set preview_version = $1, preview_build_id = $2, preview_notes = $3, preview_by = $4, preview_updated_at = now()
          where id = 1`,
        [b.version, b.build_id?.trim() || null, b.notes?.trim() || null, req.user!.id]);
      await query(db, `select public.audit('admin.prepare_release', 'app_releases', '1', $1::jsonb)`,
        [JSON.stringify({ version: b.version, notes: b.notes?.trim() || null })]);
      return state(db);
    });
    return { release };
  });

  app.post('/admin/app-release/publish', admin, async (req) => {
    const release = await adminTx(req, async (db) => {
      // trava a linha para dois cliques simultâneos não publicarem duas vezes
      await query(db, 'select id from public.app_releases where id = 1 for update');
      const cur = await state(db);
      if (!cur.preview_version) {
        throw new ApiError(409, 'no_preview_version', 'Não há versão em preparação para publicar. Salve a preparação primeiro.');
      }
      if (compareVersions(cur.preview_version, cur.published_version) <= 0) {
        throw new ApiError(409, 'version_not_newer',
          `A versão em preparação (${cur.preview_version}) não é maior que a publicada (${cur.published_version}).`);
      }
      await query(db,
        `update public.app_releases
            set published_version = preview_version,
                published_build_id = preview_build_id,
                published_notes = preview_notes,
                published_by = $1,
                published_at = now(),
                preview_version = null, preview_build_id = null, preview_notes = null, preview_by = null, preview_updated_at = null,
                published_seq = published_seq + 1
          where id = 1`,
        [req.user!.id]);
      await query(db, 'delete from public.app_builds_seen');
      await query(db, `select public.audit('admin.publish_release', 'app_releases', '1', $1::jsonb)`,
        [JSON.stringify({ from: cur.published_version, to: cur.preview_version, notes: cur.preview_notes })]);
      return state(db);
    });
    return { release };
  });
  app.post('/admin/app-release/publish-next', admin, async (req) => {
    const b = parseBody(z.object({
      app_version: z.string().trim().max(20).nullable().optional(),
      build_id: z.string().trim().max(128).nullable().optional(),
    }), req);
    const release = await adminTx(req, async (db) => {
      await query(db, 'select id from public.app_releases where id = 1 for update');
      const cur = await state(db);
      const candidate = highestVersion(cur.preview_version, APP_VERSION, b.app_version);
      const buildId = b.build_id?.trim() || cur.preview_build_id || null;
      if (!hasUpdateAvailable({
        publishedVersion: cur.published_version,
        publishedBuildId: cur.published_build_id,
        candidateVersion: candidate,
        buildId,
      })) {
        throw new ApiError(409, 'no_update_available',
          `Nenhuma atualização disponível: os usuários já estão na versão ${cur.published_version}.`);
      }
      // Versão implantada maior publica ela mesma; build novo com o mesmo
      // número no código sobe o patch sozinho (ninguém mexe em número).
      const next = nextPublishedVersion(cur.published_version, candidate);
      await query(db,
        `update public.app_releases
            set published_version = $1,
                published_build_id = $2,
                published_notes = null,
                published_by = $3,
                published_at = now(),
                preview_version = null, preview_build_id = null, preview_notes = null, preview_by = null, preview_updated_at = null,
                published_seq = published_seq + 1
          where id = 1`,
        [next, buildId, req.user!.id]);
      await query(db, 'delete from public.app_builds_seen');
      await query(db, `select public.audit('admin.publish_release', 'app_releases', '1', $1::jsonb)`,
        [JSON.stringify({ from: cur.published_version, to: next, build_id: buildId, one_click: true })]);
      return state(db);
    });
    return { release };
  });
}
