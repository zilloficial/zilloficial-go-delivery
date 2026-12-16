import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth, safeEqual } from '../auth';
import { config } from '../config';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import {
  AI_SUGGESTED, AiError, SimulatedAiProvider, parseAiControls, runAi,
  type AiControls, type AiIdentity, type AiStore,
} from '../ai';
import { parseBody } from './helpers';

/**
 * Porta única de IA (desligada por padrão) + controles do Admin.
 * Sem AI_PROVIDER=simulated no servidor (só dev/teste) nenhum provedor é
 * chamado. Provedor real futuro entra aqui, com a chave só no servidor.
 */

async function loadControls(db: Parameters<typeof one>[0]): Promise<AiControls> {
  const row = await one<{ value: unknown }>(db,
    "select value from public.app_settings where key = 'ai_controls'");
  return parseAiControls(row?.value);
}

const dbStore: AiStore = {
  async getControls() {
    return tx(null, (db) => loadControls(db));
  },
  async reserve(r) {
    return tx(r.identity.userId, async (db) => {
      const row = await one<{ result: string }>(db,
        'select public.ai_reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as result',
        [r.operationId, r.identity.userId, r.identity.companyId, r.task, r.model,
         r.reservedCents, r.controls.dailyBudgetCents, r.controls.monthlyBudgetCents,
         r.controls.userDailyCalls, r.controls.userDailyCents, r.controls.companyDailyCents]);
      return (row?.result ?? 'no_budget') as Awaited<ReturnType<AiStore['reserve']>>;
    });
  },
  async settle(operationId, actualCents, inputTokens, outputTokens, uncertain) {
    await tx(null, (db) => query(db,
      'select public.ai_settle($1,$2,$3,$4,$5)',
      [operationId, actualCents, inputTokens, outputTokens, uncertain]));
  },
  async spentTodayCents() {
    const row = await tx(null, (db) => one<{ spent: number }>(db,
      `select coalesce(sum(coalesce(actual_cents, reserved_cents)),0) as spent
         from public.ai_usage
        where status in ('reserved','settled','uncertain')
          and (created_at at time zone 'America/Cuiaba')::date
            = (now() at time zone 'America/Cuiaba')::date`));
    return row?.spent ?? 0;
  },
  async cacheGet(key) {
    const row = await tx(null, (db) => one<{ response: unknown }>(db,
      'select response from public.ai_cache where cache_key = $1 and expires_at > now()', [key]));
    return row?.response ?? null;
  },
  async cacheSet(key, identity, model, version, response, ttlS) {
    await tx(null, (db) => query(db,
      `insert into public.ai_cache(cache_key, company_id, user_id, permission, model, content_version, response, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7::jsonb, now() + ($8 || ' seconds')::interval)
       on conflict (cache_key) do update set response = excluded.response, expires_at = excluded.expires_at`,
      [key, identity.companyId, identity.userId, identity.permission, model, version,
       JSON.stringify(response), String(ttlS)]));
  },
  async rateHit(key, maxPerMinute) {
    return tx(null, (db) => hitRateLimit(db, key, maxPerMinute));
  },
  async claimAlert(period, threshold, spentCents, budgetCents) {
    const rows = await tx(null, (db) => query(db,
      `insert into public.ai_alerts(period, threshold, spent_cents, budget_cents)
       values ($1,$2,$3,$4) on conflict (period, threshold) do nothing returning period`,
      [period, threshold, spentCents, budgetCents]));
    return rows.length > 0;
  },
  async alertResult(period, threshold, sent, error) {
    await tx(null, (db) => query(db,
      `update public.ai_alerts
          set status = $3, attempts = attempts + 1, last_error = $4,
              sent_at = case when $3 = 'sent' then now() else sent_at end
        where period = $1 and threshold = $2`,
      [period, threshold, sent ? 'sent' : 'failed', error ?? null]));
  },
};

async function notifyAdmins(threshold: number, spentCents: number, budgetCents: number): Promise<void> {
  await tx(null, async (db) => {
    const admins = await query<{ user_id: string }>(db,
      'select user_id from public.admin_members where active');
    for (const a of admins) {
      await query(db, 'select public.notify_user($1,$2,$3,$4,$5::jsonb)',
        [a.user_id, 'ai_budget', `IA atingiu ${threshold}% do orçamento do dia`,
         `Gasto R$ ${(spentCents / 100).toFixed(2)} de R$ ${(budgetCents / 100).toFixed(2)}. Saldo R$ ${((budgetCents - spentCents) / 100).toFixed(2)}.`,
         JSON.stringify({ threshold, spent_cents: spentCents, budget_cents: budgetCents })]);
    }
  });
}

const RunBody = z.object({
  task: z.string().min(1).max(60),
  prompt: z.string().max(200_000),
  attachments_bytes: z.number().int().min(0).max(50 * 1024 * 1024).optional(),
});

export function aiRoutes(app: FastifyInstance): void {
  // Chamada de IA: sessão obrigatória (usuário/empresa vêm da sessão) ou
  // identidade de serviço autorizada para tarefas automáticas.
  app.post('/ai/run', async (req, reply) => {
    const body = parseBody(RunBody, req);
    let identity: AiIdentity;
    const serviceToken = req.headers['x-go-service-token'];
    if (typeof serviceToken === 'string' && serviceToken) {
      if (!config.aiServiceToken || !safeEqual(serviceToken, config.aiServiceToken)) {
        throw new ApiError(401, 'invalid_service_identity', 'Identidade de serviço não autorizada.');
      }
      identity = { userId: null, companyId: 'service', permission: 'service', emailConfirmed: true, ip: req.ip };
    } else {
      await requireAuth()(req, reply);
      const user = req.user!;
      const row = await tx(user.id, (db) => one<{ email_confirmed_at: Date | null }>(db,
        'select email_confirmed_at from public.users where id = $1', [user.id]));
      identity = {
        userId: user.id,
        companyId: user.id,
        permission: user.role,
        emailConfirmed: config.requireEmailConfirmation && !!row?.email_confirmed_at,
        ip: req.ip,
      };
    }
    try {
      const provider = config.aiProvider === 'simulated' ? new SimulatedAiProvider() : null;
      return await runAi({ store: dbStore, provider, notifyAdmin: notifyAdmins }, identity, {
        task: body.task, prompt: body.prompt, attachmentsBytes: body.attachments_bytes,
      });
    } catch (e) {
      if (e instanceof AiError) {
        if (e.retryAfterS) reply.header('Retry-After', String(e.retryAfterS));
        throw new ApiError(e.status, e.code, e.message);
      }
      throw e;
    }
  });

  // Admin: estado, tetos, gasto do dia/mês e alertas (sem segredos).
  app.get('/admin/ai', { preHandler: requireAuth('admin') }, async (req) => {
    return tx(req.user!.id, async (db) => {
      await query(db, "select public.require_admin('settings')");
      const controls = await loadControls(db);
      const spend = await one<{ today: number; month: number }>(db,
        `select
           coalesce(sum(coalesce(actual_cents, reserved_cents)) filter (
             where (created_at at time zone 'America/Cuiaba')::date
                 = (now() at time zone 'America/Cuiaba')::date), 0) as today,
           coalesce(sum(coalesce(actual_cents, reserved_cents)), 0) as month
         from public.ai_usage
        where status in ('reserved','settled','uncertain')
          and date_trunc('month', created_at at time zone 'America/Cuiaba')
            = date_trunc('month', now() at time zone 'America/Cuiaba')`);
      const alerts = await query(db,
        'select period, threshold, spent_cents, budget_cents, status, attempts, created_at from public.ai_alerts order by created_at desc limit 10');
      return {
        provider_configured: config.aiProvider === 'simulated',
        controls: {
          enabled: controls.enabled, paused: controls.paused,
          daily_budget_cents: controls.dailyBudgetCents,
          monthly_budget_cents: controls.monthlyBudgetCents,
          user_daily_calls: controls.userDailyCalls,
          user_daily_cents: controls.userDailyCents,
          company_daily_cents: controls.companyDailyCents,
          per_minute: controls.perMinute,
        },
        suggested: AI_SUGGESTED,
        spent_today_cents: spend?.today ?? 0,
        spent_month_cents: spend?.month ?? 0,
        currency: 'BRL', timezone: 'America/Cuiaba',
        alerts,
      };
    });
  });

  const SettingsBody = z.object({
    enabled: z.boolean().optional(),
    paused: z.boolean().optional(),
    daily_budget_cents: z.number().int().min(0).max(10_000_000).optional(),
    monthly_budget_cents: z.number().int().min(0).max(100_000_000).optional(),
    user_daily_calls: z.number().int().min(0).max(10_000).optional(),
    user_daily_cents: z.number().int().min(0).max(10_000_000).optional(),
    company_daily_cents: z.number().int().min(0).max(10_000_000).optional(),
    per_minute: z.number().int().min(1).max(600).optional(),
  });

  // Pausar/reativar e tetos: só superadmin, com auditoria de quem/quando.
  app.put('/admin/ai/settings', { preHandler: requireAuth('admin') }, async (req) => {
    const body = parseBody(SettingsBody, req);
    return tx(req.user!.id, async (db) => {
      const ok = await one(db, 'select 1 where public.is_superadmin()');
      if (!ok) throw new ApiError(403, 'superadmin_only', 'Só o superadmin controla a IA.');
      const current = await one<{ value: Record<string, unknown> }>(db,
        "select value from public.app_settings where key = 'ai_controls'");
      const next = { ...(current?.value ?? {}), ...body };
      const merged = parseAiControls(next);
      if (merged.enabled && (merged.dailyBudgetCents <= 0 || merged.monthlyBudgetCents <= 0
          || merged.userDailyCalls <= 0 || merged.userDailyCents <= 0 || merged.companyDailyCents <= 0))
        throw new ApiError(422, 'ai_caps_required', 'Para ligar a IA, defina orçamento e cotas por usuário/empresa maiores que zero.');
      await query(db,
        `insert into public.app_settings(key, value) values ('ai_controls', $1::jsonb)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [JSON.stringify(next)]);
      await query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, $2, 'ai_controls', 'ai_controls', $3::jsonb)`,
        [req.user!.id,
         body.paused === true ? 'ai.pause' : body.paused === false ? 'ai.resume' : 'ai.settings',
         JSON.stringify(body)]);
      return { ok: true, controls: next };
    });
  });
}
