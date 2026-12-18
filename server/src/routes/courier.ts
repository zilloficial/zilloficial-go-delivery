import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { config, env, verificationConfigured } from '../config';
import { hitRateLimit, one, query, tx } from '../db';
import { watchCourierRoute } from '../routeWatch';
import { ApiError } from '../errors';
import { fileUrl } from '../uploads';
import { pagination, parseBody, uuidParam } from './helpers';
import { isValidCpf, onlyDigits, sameName } from '../cpf';
import { assertCourierCanReceive, renewSubscriptionFromBalance, subscriptionView } from '../subscription';
import {
  closeDueCycles, courierFinancialHistory, courierPayoutSummary, type HistoryPeriod,
} from '../payouts';
import {
  courierWooviView, ensureWooviSubaccountRow, processWooviSubaccounts,
  processWooviWithdrawals, requestCourierWithdraw, sanitizeWooviError,
} from '../woovi';
import {
  cancelManualWithdraw, courierManualWithdrawView, requestManualWithdraw,
} from '../manual-withdraw';

/** Cadastro editável só enquanto pendente/rejeitado (policies originais). */
async function assertEditable(db: Parameters<Parameters<typeof tx>[1]>[0], uid: string): Promise<void> {
  const c = await one<{ approval_status: string }>(db, 'select approval_status from public.couriers where id = $1 for update', [uid]);
  if (!c || !['pending', 'rejected'].includes(c.approval_status)) {
    throw new ApiError(403, 'forbidden_role', 'Cadastro em análise ou aprovado não pode ser alterado por aqui.');
  }
}

export function courierRoutes(app: FastifyInstance): void {
  app.get('/courier/me', { preHandler: requireAuth('courier') }, async (req) => {
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      await query(db,`update public.couriers set approval_status='pending',is_online=false,verification_reference=null
        where id=$1 and approval_status in ('approved','in_review') and public.go_documents_live() and not public.courier_has_valid_cnh(id) and not public.is_test_account(id)`,[uid]);
      const profile = await one(db, 'select * from public.profiles where id = $1', [uid]);
      const courier = await one(db, 'select c.*, public.is_test_account(c.id) as is_test_account from public.couriers c where c.id = $1', [uid]);
      const vehicle = await one(db, 'select * from public.courier_vehicles where courier_id = $1', [uid]);
      const wallet = await one(db, 'select available_cents, pending_cents, updated_at from public.wallets where courier_id = $1', [uid]);
      // Mais de uma entrega ativa (limite do Admin > Dinâmica, padrão 3):
      // lista completa + limite para a tela saber se pode aceitar outra.
      const activeDeliveries = await query(db,
        `select id, code, status, pickup_name, recipient_name, dropoff_district, courier_payout_cents, created_at,
                queue_position, leg_started_at, picked_up_at,
                pickup_lat, pickup_lng, dropoff_lat, dropoff_lng
           from public.deliveries where courier_id = $1 and public.is_active_status(status)
          order by queue_position asc nulls last, created_at asc`, [uid]);
      const maxRow = await one<{ max: number }>(db, 'select public.max_active_deliveries() as max');
      const subscription = await subscriptionView(db, uid);
      return {
        profile, courier, vehicle, wallet, subscription,
        active_delivery: activeDeliveries[0] ?? null,
        active_deliveries: activeDeliveries,
        max_active_deliveries: maxRow?.max ?? 3,
      };
    });
  });

  app.put('/courier/me/vehicle', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({
      brand: z.string().trim().min(1).max(60),
      model: z.string().trim().min(1).max(60),
      year: z.number().int().min(1980).max(2100),
      color: z.string().trim().min(1).max(40),
      plate: z.string().transform((s) => s.replace(/[^A-Za-z0-9]/g, '').toUpperCase())
        .pipe(z.string().regex(/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/)),
    }), req);
    const vehicle = await tx(req.user!.id, async (db) => {
      await assertEditable(db, req.user!.id);
      return one(db,
        `insert into public.courier_vehicles(courier_id, brand, model, year, color, plate)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (courier_id) do update set brand = excluded.brand, model = excluded.model,
           year = excluded.year, color = excluded.color, plate = excluded.plate
         returning *`,
        [req.user!.id, b.brand, b.model, b.year, b.color, b.plate]);
    });
    return { vehicle };
  });

  // Pix do motoboy: só CPF, igual ao CPF do cadastro, titular = nome do cadastro.
  // No cadastro (pendente/rejeitado) ele informa; depois só o Super Admin muda,
  // mediante solicitação (POST /courier/me/pix-change-request).
  app.put('/courier/me/payout-info', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({
      key_type: z.enum(['cpf', 'cnpj', 'email', 'phone', 'evp']),
      key: z.string().trim().min(1).max(200),
      holder: z.string().trim().min(1).max(120),
    }), req);
    await tx(req.user!.id, async (db) => {
      const row = await one<{ approval_status: string; cpf: string | null; full_name: string }>(db,
        `select c.approval_status, p.cpf, p.full_name from public.couriers c
           join public.profiles p on p.id = c.id where c.id = $1 for update of c`, [req.user!.id]);
      if (!row) throw new ApiError(404, 'not_found', 'Cadastro não encontrado.');
      if (!['pending', 'rejected'].includes(row.approval_status)) {
        throw new ApiError(403, 'pix_locked', 'A chave Pix não pode ser alterada por aqui. Solicite a alteração ao suporte no seu perfil.');
      }
      if (b.key_type !== 'cpf' || !isValidCpf(b.key)) {
        throw new ApiError(422, 'invalid_pix', 'A chave Pix precisa ser o seu CPF válido.');
      }
      if (!row.cpf || onlyDigits(b.key) !== onlyDigits(row.cpf)) {
        throw new ApiError(422, 'invalid_pix', 'A chave Pix precisa ser igual ao CPF do seu cadastro.');
      }
      if (!sameName(b.holder, row.full_name)) {
        throw new ApiError(422, 'invalid_pix', 'O titular da chave Pix precisa ser o mesmo nome do cadastro.');
      }
      await query(db, 'select public.courier_update_payout_info($1, $2, $3)', ['cpf', onlyDigits(b.key), row.full_name]);
    });
    return { ok: true };
  });

  // Primeira ativação do Pix em Ganhos > Pix (motoboy aprovado sem chave):
  // mesma regra do cadastro — chave é o CPF dele, titular é o nome dele.
  // Quem já tem chave ativa não troca por aqui (solicitação ao suporte).
  app.post('/courier/me/pix/activate', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({ key: z.string().trim().min(1).max(200) }), req);
    await tx(req.user!.id, async (db) => {
      const row = await one<{ pix_key: string | null; cpf: string | null; full_name: string }>(db,
        `select c.pix_key, p.cpf, p.full_name from public.couriers c
           join public.profiles p on p.id = c.id where c.id = $1 for update of c`, [req.user!.id]);
      if (!row) throw new ApiError(404, 'not_found', 'Cadastro não encontrado.');
      if (row.pix_key) {
        throw new ApiError(409, 'pix_already_active', 'Seu Pix já está ativo. Para trocar a chave, solicite no seu perfil.');
      }
      if (!isValidCpf(b.key) || !row.cpf || onlyDigits(b.key) !== onlyDigits(row.cpf)) {
        throw new ApiError(422, 'invalid_pix', 'A chave Pix precisa ser o seu CPF válido, igual ao do cadastro.');
      }
      await query(db,
        `update public.couriers set pix_key_type = 'cpf', pix_key = $2, pix_holder_name = $3 where id = $1`,
        [req.user!.id, onlyDigits(b.key), row.full_name]);
      await query(db, "select public.audit('courier.pix_activate', 'couriers', $1, '{}'::jsonb)", [req.user!.id]);
      // Woovi fase 1: grava a subconta como pendente; a criação roda
      // fora da transação e falha nunca bloqueia o Pix do motoboy.
      await ensureWooviSubaccountRow(db, req.user!.id);
    });
    void processWooviSubaccounts({ courierId: req.user!.id }).catch(() => undefined);
    return { ok: true, pix_status: 'ativo' };
  });

  // Solicitação de alteração de Pix: entra na fila do Admin e avisa o
  // superadmin na hora (central + push). Chave nova opcional (CPF);
  // quem decide é o superadmin — nada muda até aprovar.
  app.post('/courier/me/pix-change-request', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({
      message: z.string().trim().min(3).max(500),
      new_key: z.string().trim().max(200).optional(),
      holder: z.string().trim().max(120).optional(),
    }), req);
    if (b.new_key && !isValidCpf(b.new_key)) {
      throw new ApiError(422, 'invalid_pix', 'A nova chave Pix precisa ser um CPF válido.');
    }
    const row = await tx(req.user!.id, async (db) => {
      const me = await one<{ full_name: string; pix_key: string | null }>(db,
        `select p.full_name, c.pix_key from public.couriers c
           join public.profiles p on p.id = c.id where c.id = $1 for update of c`, [req.user!.id]);
      if (!me) throw new ApiError(404, 'not_found', 'Cadastro não encontrado.');
      const pending = await one(db,
        `select id from public.pix_change_requests
          where courier_id = $1 and status = 'pending' limit 1`, [req.user!.id]);
      if (pending) {
        throw new ApiError(409, 'pix_request_pending',
          'Você já tem uma solicitação de alteração de Pix aguardando análise.');
      }
      const created = await one<{ id: string; status: string; created_at: string }>(db,
        `insert into public.pix_change_requests
           (courier_id, message, current_key, requested_key, requested_holder)
         values ($1, $2, $3, $4, $5)
         returning id, status, created_at`,
        [req.user!.id, b.message, me.pix_key,
         b.new_key ? onlyDigits(b.new_key) : null, b.holder?.trim() || null]);
      // Dono vê na hora: notificação pra todo superadmin ativo
      // (central de notificações + push pelo canal existente).
      const owners = await query<{ user_id: string }>(db,
        'select user_id from public.admin_members where active and is_superadmin');
      for (const o of owners) {
        await query(db, 'select public.notify_user($1, $2, $3, $4, $5::jsonb)',
          [o.user_id, 'pix_change_request', 'Solicitação de alteração de Pix',
           `${me.full_name} pediu alteração da chave Pix. Veja em Admin › Solicitações Pix.`,
           JSON.stringify({ pix_request_id: created!.id, courier_id: req.user!.id })]);
      }
      await query(db, "select public.audit('courier.pix_change_request','pix_change_requests',$1,'{}'::jsonb)",
        [created!.id]);
      return created;
    });
    return { request: row };
  });

  // Última solicitação do próprio motoboy (status na tela do perfil).
  app.get('/courier/me/pix-change-request', { preHandler: requireAuth('courier') }, async (req) => {
    const request = await tx(req.user!.id, (db) => one(db,
      `select id, status, resolution_note, created_at, resolved_at
         from public.pix_change_requests
        where courier_id = $1 order by created_at desc limit 1`, [req.user!.id]));
    return { request: request ?? null };
  });

  app.get('/courier/me/documents', { preHandler: requireAuth('courier') }, async (req) => {
    const documents = await tx(req.user!.id, (db) =>
      query<{ storage_path: string }>(db,
        'select * from public.courier_documents where courier_id = $1 and (new_review or not public.go_documents_live()) order by created_at desc', [req.user!.id]));
    return {
      documents: documents.map((d) => ({ ...d, url: fileUrl('courier-documents', d.storage_path, true) })),
    };
  });

  app.post('/courier/me/documents', { preHandler: requireAuth('courier') }, async (req, reply) => {
    const b = parseBody(z.object({
      doc_type: z.enum(['cnh', 'vehicle_document', 'selfie']),
      storage_path: z.string().max(300),
      cnh_expires_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    }), req);
    if (b.doc_type === 'cnh' && (!b.cnh_expires_at || !Number.isFinite(Date.parse(b.cnh_expires_at)) ||
      new Date(b.cnh_expires_at).toISOString().slice(0,10) !== b.cnh_expires_at ||
      b.cnh_expires_at < new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Cuiaba'}).format(new Date()))) {
      throw new ApiError(400, 'invalid_body', 'Informe uma data válida. A CNH não pode estar vencida.');
    }
    const document = await tx(req.user!.id, async (db) => {
      await assertEditable(db, req.user!.id);
      if (!b.storage_path.startsWith(`${req.user!.id}/`)) {
        throw new ApiError(400, 'invalid_path', 'Documento inválido.');
      }
      const file = await one<{mime:string}>(db,
        `select mime from public.files where bucket = 'courier-documents' and path = $1 and owner_id = $2`,
        [b.storage_path, req.user!.id]);
      if (!file) throw new ApiError(400, 'proof_not_uploaded', 'O arquivo ainda não terminou de enviar.');
      if (b.doc_type==='selfie' && !file.mime.startsWith('image/'))
        throw new ApiError(400,'invalid_body','A selfie com a CNH deve ser uma foto.');
      if (await one(db,'select 1 from public.courier_documents where courier_id=$1 and doc_type<>$2 and storage_path=$3',[req.user!.id,b.doc_type,b.storage_path]))
        throw new ApiError(400,'invalid_body','Envie arquivos diferentes para cada documento.');
      await query(db,'delete from public.courier_documents where courier_id=$1 and doc_type=$2 and new_review=public.go_documents_live()',[req.user!.id,b.doc_type]);
      return one(db,
        `insert into public.courier_documents(courier_id, doc_type, storage_path, cnh_expires_at)
         values ($1, $2, $3, $4) returning *`,
        [req.user!.id, b.doc_type, b.storage_path, b.doc_type==="cnh" ? b.cnh_expires_at : null]);
    });
    return reply.code(201).send({ document });
  });

  app.post('/courier/me/submit-for-review', { preHandler: requireAuth('courier') }, async (req) => {
    const row = await tx(req.user!.id, (db) =>
      one<{ status: string }>(db, 'select public.courier_submit_for_review() as status'));
    return { approval_status: row?.status };
  });

  // Verificação de identidade (provedor externo). Sem env: 501 + capabilities
  // identity_verification=false; nada é aprovado automaticamente.
  app.post('/courier/me/verification', { preHandler: requireAuth('courier') }, async (req) => {
    if (!verificationConfigured()) {
      throw new ApiError(501, 'integration_not_configured', 'Verificação de identidade ainda não configurada.');
    }
    const uid = req.user!.id;
    const payload = await tx(uid, async (db) => {
      if (!(await hitRateLimit(db, `verify:${uid}`, 2))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const courier = await one<{ approval_status: string }>(db, 'select approval_status from public.couriers where id = $1', [uid]);
      if (courier?.approval_status !== 'in_review') {
        throw new ApiError(400, 'not_in_review', 'Envie o cadastro para análise primeiro');
      }
      const profile = await one<{ full_name: string; cpf: string | null; birth_date: string | null }>(
        db, 'select full_name, cpf, birth_date from public.profiles where id = $1', [uid]);
      const docs = await query<{ doc_type: string; storage_path: string }>(
        db, 'select doc_type, storage_path from public.courier_documents where courier_id = $1 and (new_review or not public.go_documents_live()) order by created_at', [uid]);
      const files: Record<string, string> = {};
      for (const d of docs) {
        // URL com token HMAC de 1 h (substitui a URL assinada do Storage)
        const url = fileUrl('courier-documents', d.storage_path, true, 3600);
        files[d.doc_type] = config.publicBaseUrl ? `${config.publicBaseUrl}${url}` : url;
      }
      return { profile, files };
    });
    const callback = config.publicBaseUrl ? `${config.publicBaseUrl}/webhooks/verification` : '/webhooks/verification';
    const res = await fetch(env('VERIFICATION_API_URL')!, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('VERIFICATION_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courier_id: uid, name: payload.profile?.full_name, cpf: payload.profile?.cpf,
        birth_date: payload.profile?.birth_date, documents: payload.files, callback_url: callback,
      }),
    });
    if (!res.ok) throw new ApiError(502, 'verification_provider_error', 'O provedor de verificação recusou o envio.');
    const out = (await res.json().catch(() => ({}))) as { reference?: string; id?: string };
    await tx(uid, (db) =>
      query(db, `update public.couriers set verification_provider = 'external', verification_reference = $2 where id = $1`,
        [uid, out.reference ?? out.id ?? null]));
    return { submitted: true };
  });

  // Desafios ativos com progresso real; avalia antes (crédito retroativo
  // se o desafio foi lançado depois das entregas, uma única vez).
  app.get('/courier/me/challenges', { preHandler: requireAuth('courier') }, async (req) => {
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      await query(db, 'select public.evaluate_challenges($1)', [uid]);
      const challenges = await query(db,
        `select c.id, c.title, c.description, c.target_deliveries, c.reward_kind,
                c.bonus_cents, c.benefit_text, c.starts_at, c.ends_at,
                (select count(*)::int from public.deliveries d
                  where d.courier_id = $1 and d.status = 'delivered'
                    and d.delivered_at >= c.starts_at and d.delivered_at <= c.ends_at) as progress,
                cc.completed_at
         from public.challenges c
         left join public.challenge_completions cc
           on cc.challenge_id = c.id and cc.courier_id = $1
         where c.active and now() <= c.ends_at
         order by cc.completed_at nulls first, c.ends_at`, [uid]);
      return { challenges };
    });
  });

  app.get('/courier/me/today-stats', { preHandler: requireAuth('courier') }, async (req) => {
    const tz = (req.query as Record<string, string | undefined>).tz ?? 'America/Cuiaba';
    const stats = await tx(req.user!.id, (db) =>
      one(db, 'select * from public.courier_today_stats($1)', [tz]));
    return { stats };
  });

  // Botão Sacar (modo anytime/both): saca o saldo creditado da
  // subconta para a chave Pix CPF do próprio motoboy, na hora.
  app.post('/courier/me/woovi/withdraw', { preHandler: requireAuth('courier') }, async (req) => {
    const uid = req.user!.id;
    const within = await tx(uid, (db) => hitRateLimit(db, `woovi-withdraw:${uid}`, 10));
    if (!within) throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.slice(0, 120) ?? null;
    const b = parseBody(z.object({
      amount_cents: z.number().int().positive().max(100_000_000).optional(),
    }), req);
    let result;
    try {
      result = await requestCourierWithdraw(uid, {
        idempotencyKey, amountCents: b.amount_cents ?? null,
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      // Falha inesperada ao registrar: grava o motivo (sanitizado)
      // para o Admin ver no card Woovi e responde erro específico —
      // nunca o genérico "Algo deu errado" sem rastro.
      const erro = sanitizeWooviError(
        `${(e as { code?: string })?.code ?? ''} ${e instanceof Error ? e.message : 'erro_desconhecido'}`);
      await tx(uid, (db) => query(db,
        `insert into public.audit_logs(actor_id, action, entity, entity_id, data)
         values ($1, 'woovi.withdraw_request_failed', 'couriers', $1, $2::jsonb)`,
        [uid, JSON.stringify({ erro, amount_cents: b.amount_cents ?? null })],
      )).catch(() => undefined);
      throw new ApiError(503, 'withdraw_register_failed',
        'Não foi possível registrar o saque agora. Tente novamente em instantes; se repetir, a equipe GOLEVA confere o motivo no painel.');
    }
    const processed = await processWooviWithdrawals(
      { withdrawalId: result.withdrawal_id, force: true }).catch(() => null);
    const view = await tx(uid, (db) => courierWooviView(db, uid));
    const saque = await tx(uid, (db) => one<{ status: string; last_error: string | null }>(db,
      'select status, last_error from public.woovi_withdrawals where id = $1',
      [result.withdrawal_id])).catch(() => null);
    return {
      ok: true, ...result, processed: processed?.done ?? 0, woovi: view,
      saque_status: saque?.status ?? result.status,
      saque_erro: saque?.last_error ? sanitizeWooviError(saque.last_error) : null,
    };
  });

  app.get('/courier/me/earnings', { preHandler: requireAuth('courier') }, async (req) => {
    const { limit, offset } = pagination(req, 50);
    return tx(req.user!.id, async (db) => {
      // Fecha o ciclo vencido (idempotente) p/ o devido aparecer na hora,
      // mesmo se o worker horário ainda não rodou.
      await closeDueCycles(db);
      const wallet = await one(db, 'select available_cents, pending_cents, updated_at from public.wallets where courier_id = $1', [req.user!.id]);
      const transactions = await query(db,
        `select t.id, t.kind, t.amount_cents, t.created_at, t.description, t.available_at, t.released_at, t.delivery_id,
                d.code as delivery_code, d.pickup_name as store_name, d.dropoff_district, d.dropoff_city
         from public.financial_transactions t
         left join public.deliveries d on d.id = t.delivery_id
         where t.courier_id = $1 and t.kind in ('courier_earning','earning_release','payout','payout_reversal','challenge_bonus','subscription_charge')
           and (t.kind <> 'subscription_charge' or t.amount_cents < 0)
         order by t.created_at desc limit $2 offset $3`, [req.user!.id, limit, offset]);
      const payouts = await query(db,
        'select * from public.payouts where courier_id = $1 order by created_at desc limit 50', [req.user!.id]);
      const payout_summary = await courierPayoutSummary(db, req.user!.id);
      const terms = await one<{ payout_terms_accepted_at: string | null }>(db,
        'select payout_terms_accepted_at from public.couriers where id = $1', [req.user!.id]);
      return {
        wallet, transactions, payouts, payout_summary,
        payout_terms_accepted_at: terms?.payout_terms_accepted_at ?? null,
        woovi_subaccount: await courierWooviView(db, req.user!.id),
        manual_withdraw: await courierManualWithdrawView(db, req.user!.id),
      };
    });
  });

  // Saque manual (gateway InfinitePay): solicita, Admin aprova após
  // mandar o Pix líquido (bruto - R$ 1 taxa do gateway, como na Woovi).
  app.post('/courier/me/manual-withdraw', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({
      amount_cents: z.number().int().positive().optional(),
      idempotency_key: z.string().trim().max(80).optional(),
    }), req);
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      if (!(await hitRateLimit(db, `manual-withdraw:${uid}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
      }
      const request = await requestManualWithdraw(db, uid, {
        amountCents: b.amount_cents ?? null,
        idempotencyKey: b.idempotency_key ?? null,
      });
      return { ok: true, request,
        manual_withdraw: await courierManualWithdrawView(db, uid) };
    });
  });

  app.post('/courier/me/manual-withdraw/:id/cancel', { preHandler: requireAuth('courier') }, async (req) => {
    const id = uuidParam(req);
    const uid = req.user!.id;
    return tx(uid, async (db) => {
      const request = await cancelManualWithdraw(db, uid, id);
      return { ok: true, request,
        manual_withdraw: await courierManualWithdrawView(db, uid) };
    });
  });

  // Histórico financeiro completo por período (semana/mês/trimestre/ano).
  app.get('/courier/me/financial-history', { preHandler: requireAuth('courier') }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const period = (['week', 'month', 'quarter', 'year'].includes(q.period ?? '')
      ? q.period : 'month') as HistoryPeriod;
    const offset = Math.max(-240, Math.min(0, Math.trunc(Number(q.offset) || 0)));
    return tx(req.user!.id, async (db) => {
      await closeDueCycles(db);
      const history = await courierFinancialHistory(db, req.user!.id, period, offset);
      const payout_summary = await courierPayoutSummary(db, req.user!.id);
      return { ...history, payout_summary };
    });
  });

  // Aceite dos termos de repasse (Pix manual semanal na chave cadastrada).
  app.post('/courier/me/payout-terms', { preHandler: requireAuth('courier') }, async (req) => {
    const row = await tx(req.user!.id, (db) => one<{ payout_terms_accepted_at: string }>(db,
      `update public.couriers
          set payout_terms_accepted_at = coalesce(payout_terms_accepted_at, now()),
              updated_at = now()
        where id = $1
        returning payout_terms_accepted_at`, [req.user!.id]));
    return { ok: true, payout_terms_accepted_at: row?.payout_terms_accepted_at ?? null };
  });

  // Mensalidade: GET/pay/cancel-auto-renew vivem em routes/monetization.ts
  // (contrato). Renovação debitando do saldo da carteira (botão legado):
  app.post('/courier/me/subscription/renew', { preHandler: requireAuth('courier') }, async (req) => {
    const uid = req.user!.id;
    const idempotencyKey = (req.headers['idempotency-key'] as string | undefined)?.slice(0, 120) ?? null;
    return tx(uid, async (db) => {
      if (!(await hitRateLimit(db, `subscription-renew:${uid}`, 5))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const subscription = await renewSubscriptionFromBalance(db, uid, { idempotencyKey });
      const wallet = await one(db,
        'select available_cents, pending_cents, updated_at from public.wallets where courier_id = $1',
        [req.user!.id]);
      return { subscription, wallet };
    });
  });

  app.post('/courier/me/online', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({
      online: z.boolean(),
      lat: z.number().min(-90).max(90).optional(),
      lng: z.number().min(-180).max(180).optional(),
      accuracy: z.number().min(0).optional(),
    }), req);
    const row = await tx(req.user!.id, async (db) => {
      if (!(await hitRateLimit(db, `courier-online:${req.user!.id}`, 30)))
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
      if (b.online) {
        // GPS obrigatório: sem posição não fica online nem recebe chamadas.
        if (b.lat == null || b.lng == null)
          throw new ApiError(422, 'gps_required', 'Ative o GPS/localização para ficar online e receber chamadas.');
        // Cadastro grátis; receber chamados exige assinatura válida
        // (quando o modelo exige). Vencida: mensagem exata do dono.
        await assertCourierCanReceive(db, req.user!.id);
      }
      return one<{ result: { online: boolean } }>(db, 'select public.courier_set_online($1, $2, $3, $4) as result',
        [b.online, b.lat ?? null, b.lng ?? null, b.accuracy ?? null]);
    });
    return row?.result ?? { online: b.online };
  });

  app.post('/courier/me/location', { preHandler: requireAuth('courier') }, async (req) => {
    const b = parseBody(z.object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracy: z.number().min(0).nullable().optional(),
      heading: z.number().nullable().optional(),
      speed: z.number().min(0).nullable().optional(),
    }), req);
    const row = await tx(req.user!.id, async (db) => {
      if (!(await hitRateLimit(db, `courier-location:${req.user!.id}`, 120)))
        throw new ApiError(429, 'too_many_requests', 'Muitas atualizações de localização.');
      const row = await one<{ result: unknown }>(db, 'select public.courier_update_location($1, $2, $3, $4, $5) as result',
        [b.lat, b.lng, b.accuracy ?? null, b.heading ?? null, b.speed ?? null]);
      // Rota obrigatória: desvio após a coleta avisa e, persistindo, cancela.
      await watchCourierRoute(db, req.user!.id,
        { lat: b.lat, lng: b.lng, accuracyM: b.accuracy ?? null });
      return row;
    });
    return row?.result ?? {};
  });

  app.get('/courier/offers', { preHandler: requireAuth('courier') }, async (req) => {
    const offers = await tx(req.user!.id, (db) => query(db, 'select * from public.my_pending_offers()'));
    return { offers };
  });

  app.post('/courier/offers/:id/accept', { preHandler: requireAuth('courier') }, async (req) => {
    const offerId = uuidParam(req);
    const row = await tx(req.user!.id, async db => {
      if (!(await hitRateLimit(db, `courier-accept:${req.user!.id}`, 60)))
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
      await assertCourierCanReceive(db, req.user!.id);
      if (!await one(db,'select 1 where public.is_test_account($1) or public.courier_has_valid_cnh($1)',[req.user!.id]))
        throw new ApiError(403,'cnh_expired','Atualize sua CNH antes de aceitar uma entrega.');
      return one<{ delivery_id: string }>(db, 'select public.accept_delivery_offer($1) as delivery_id', [offerId]);
    });
    return { delivery_id: row?.delivery_id };
  });

  // Aba Pendentes: corridas em busca que ele pode aceitar agora, mesmo
  // depois de vencido o timer da oferta (0029_pendentes.sql).
  app.get('/courier/pending-deliveries', { preHandler: requireAuth('courier') }, async (req) => {
    const pending = await tx(req.user!.id, (db) => query(db, 'select * from public.my_pending_deliveries()'));
    return { pending };
  });

  app.post('/courier/pending-deliveries/:id/accept', { preHandler: requireAuth('courier') }, async (req) => {
    const deliveryId = uuidParam(req);
    const row = await tx(req.user!.id, async db => {
      if (!(await hitRateLimit(db, `courier-accept:${req.user!.id}`, 60)))
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
      await assertCourierCanReceive(db, req.user!.id);
      if (!await one(db,'select 1 where public.is_test_account($1) or public.courier_has_valid_cnh($1)',[req.user!.id]))
        throw new ApiError(403,'cnh_expired','Atualize sua CNH antes de aceitar uma entrega.');
      return one<{ delivery_id: string }>(db, 'select public.accept_pending_delivery($1) as delivery_id', [deliveryId]);
    });
    return { delivery_id: row?.delivery_id };
  });

  app.post('/courier/offers/:id/reject', { preHandler: requireAuth('courier') }, async (req) => {
    const offerId = uuidParam(req);
    await tx(req.user!.id, (db) => query(db, 'select public.reject_delivery_offer($1)', [offerId]));
    return { ok: true };
  });

  // Recusa da chamada antes de existir oferta (cartão nasce da pendente):
  // registra a recusa na rodada para nunca reabrir a chamada dele.
  app.post('/courier/pending-deliveries/:id/reject', { preHandler: requireAuth('courier') }, async (req) => {
    const deliveryId = uuidParam(req);
    await tx(req.user!.id, (db) => query(db, 'select public.reject_pending_delivery($1)', [deliveryId]));
    return { ok: true };
  });
}
