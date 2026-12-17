import { remember } from '../access';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  clientIp, hashPassword, issueTokens, loadUser, passwordNeedsRehash, requireAuth,
  revokeRefreshToken, rotateRefreshToken, sha256Hex, signTwoFactorChallenge,
  verifyDummy, verifyPassword, verifyTwoFactorChallenge, type Role,
} from '../auth';
import { passwordIssue } from '../password';
import {
  decryptSecret, encryptSecret, newRecoveryCodes, newTotpSecret,
  normalizeRecoveryCode, otpauthUrl, verifyTotp,
} from '../totp';
import { config } from '../config';
import { confirmEmailMail, passwordResetMail, sendMail, smtpConfigured } from '../mail';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import { digits, parseBody } from './helpers';
import { isValidCpf } from '../cpf';
import { assertStoreCnae, isValidCNPJ, saveCnaeCheck } from './merchant';

const SignupBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(10).max(200),
  metadata: z.object({
    role: z.enum(['merchant', 'courier']),
    full_name: z.string().trim().min(3).max(120),
    cpf: z.string().transform(digits).pipe(z.string().regex(/^\d{11}$/).refine(isValidCpf)).optional(),
    phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).optional(),
    birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    trade_name: z.string().trim().min(2).max(120).optional(),
    legal_name: z.string().trim().max(200).optional(),
    cnpj: z.string().transform(digits).pipe(z.string().regex(/^\d{14}$/).refine(isValidCNPJ)).optional(),
    segment: z.string().trim().max(120).optional(),
    what_sells: z.string().trim().min(3).max(300).optional(),
    business_phone: z.string().transform(digits).pipe(z.string().regex(/^\d{10,13}$/)).optional(),
    terms_version: z.string().max(40).optional(),
    user_agent: z.string().max(300).optional(),
    address: z.object({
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
    }).optional(),
  }),
});

const LoginBody = z.object({
  email: z.string().max(254),
  password: z.string().min(1).max(200),
});

/** Consome código TOTP (anti-replay por passo) ou de recuperação (uso
 *  único). Retorna false sem vazar qual dos dois falhou. */
async function consumeTwoFactorCode(
  db: Parameters<Parameters<typeof tx>[1]>[0], userId: string, code: string,
): Promise<boolean> {
  const row = await one<{ secret_enc: string | null; last_used_step: string }>(db,
    'select secret_enc, last_used_step from public.user_totp where user_id = $1 for update', [userId]);
  if (row?.secret_enc) {
    const secret = decryptSecret(row.secret_enc);
    const step = secret ? verifyTotp(secret, code) : null;
    if (step !== null && step > Number(row.last_used_step)) {
      await query(db, 'update public.user_totp set last_used_step = $2, updated_at = now() where user_id = $1',
        [userId, step]);
      return true;
    }
  }
  const recovery = await one<{ id: string }>(db,
    `update public.user_recovery_codes set used_at = now()
      where id = (select id from public.user_recovery_codes
                   where user_id = $1 and code_hash = $2 and used_at is null limit 1)
      returning id`,
    [userId, sha256Hex(normalizeRecoveryCode(code))]);
  return !!recovery;
}


/** Limite por usuário nas ações sensíveis logadas (2FA/senha):
 *  sessão roubada não martela TOTP sem a trava do login. */
async function hitSensitiveLimit(db: Parameters<Parameters<typeof tx>[1]>[0], userId: string, action: string): Promise<void> {
  if (!(await hitRateLimit(db, `${action}:${userId}`, 5))) {
    throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
  }
}

/**
 * Confirmação de e-mail só é exigida com SMTP (SendPulse) configurado:
 * ligar REQUIRE_EMAIL_CONFIRMATION sem credencial travaria todo cadastro
 * novo sem e-mail nenhum sair. Contas de teste do dono nunca travam.
 */
export function emailConfirmationRequired(email: string): boolean {
  if (email.endsWith('@teste.godelivery.app')) return false;
  return config.requireEmailConfirmation && smtpConfigured();
}

type Db = Parameters<Parameters<typeof tx>[1]>[0];

/** Gera token de confirmação (hash no banco) e devolve o link do e-mail. */
async function issueConfirmationLink(db: Db, userId: string): Promise<string> {
  await query(db, 'update public.email_confirmation_tokens set used_at = now() where user_id = $1 and used_at is null', [userId]);
  const token = crypto.randomBytes(32).toString('hex');
  await query(db,
    `insert into public.email_confirmation_tokens(user_id, token_hash, expires_at)
     values ($1, $2, now() + interval '24 hours')`,
    [userId, sha256Hex(token)]);
  return `${config.publicAppUrl}/confirmar-email?token=${token}`;
}

export function authRoutes(app: FastifyInstance): void {
  app.post('/auth/signup', async (req, reply) => {
    const b = parseBody(SignupBody, req);
    const email = b.email.trim().toLowerCase();
    const issue = passwordIssue(b.password, email);
    if (issue) throw new ApiError(400, 'weak_password', issue);
    // Limite ANTES do bcrypt: hashear primeiro deixava o custo de CPU fora
    // do rate limit (DoS sem autenticação).
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `signup:ip:${clientIp(req)}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
    });
    // Loja com CNAE principal de entregador: bloqueia na hora, antes de criar conta.
    const cnae = b.metadata.role === 'merchant' && b.metadata.cnpj
      ? await assertStoreCnae(b.metadata.cnpj) : null;
    const passwordHash = await hashPassword(b.password);
    const metadata = { ...b.metadata, user_agent: b.metadata.user_agent ?? req.headers['user-agent']?.slice(0, 300) };
    const confirmRequired = emailConfirmationRequired(email);
    let result: { id: string; role: Role; tokens: Awaited<ReturnType<typeof issueTokens>> | null; confirmUrl: string | null };
    try {
    result = await tx(null, async (db) => {
      // Sem SMTP configurado a conta nasce confirmada (nada de travar
      // cadastro sem e-mail sair); com SendPulse + flag, exige confirmação.
      const user = await one<{ id: string }>(
        db,
        `insert into public.users(email, password_hash, email_confirmed_at)
         values ($1, $2, case when $3 then null else now() end) returning id`,
        [email, passwordHash, confirmRequired],
      );
      await query(db, 'select public.provision_user($1, $2::jsonb)', [user!.id, JSON.stringify(metadata)]);
      if (cnae) await saveCnaeCheck(db, user!.id, cnae);
      if (metadata.role === 'courier') await remember(db, req, user!.id);
      const role = metadata.role as Role;
      const confirmUrl = confirmRequired ? await issueConfirmationLink(db, user!.id) : null;
      const tokens = confirmRequired
        ? null
        : await issueTokens(db, { id: user!.id, email, role });
      return { id: user!.id, role, tokens, confirmUrl };
    });
    if (result.confirmUrl) {
      // Falha de envio não desfaz o cadastro: usuário pode pedir reenvio.
      sendMail(confirmEmailMail(email, result.confirmUrl)).catch((e: Error) =>
        req.log.warn({ user_id: result.id, err: e.message }, 'falha ao enviar e-mail de confirmação'));
    }
    } catch (e) {
      // Sem oráculo de existência: duplicidade vira resposta genérica.
      if (e instanceof ApiError && e.code === 'email_already_registered')
        throw new ApiError(409, 'signup_unavailable', 'Não foi possível concluir o cadastro com estes dados. Se já tiver conta, faça login ou recupere a senha.');
      throw e;
    }
    return reply.code(201).send({
      user: { id: result.id, email, role: result.role },
      email_confirmation_required: confirmRequired,
      ...(result.tokens ?? { access_token: null, refresh_token: null }),
    });
  });

  app.post('/auth/login', async (req) => {
    const b = parseBody(LoginBody, req);
    if (!b.email.includes('@') || b.password.length < 8) {
      throw new ApiError(400, 'invalid_credentials', 'E-mail ou senha inválidos');
    }
    const email = b.email.trim().toLowerCase();
    // Limites do login original: 5/min por e-mail, 20/min por IP.
    // Trava progressiva: 10 falhas/15 min no e-mail ou 30 no IP travam
    // novas tentativas por 15 min (força bruta lenta também para).
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `login:email:${email}`, 5)) ||
          !(await hitRateLimit(db, `login:ip:${clientIp(req)}`, 20))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const fails = await one<{ email_fails: number; ip_fails: number }>(db,
        `select
           count(*) filter (where email = $1)::int as email_fails,
           count(*) filter (where ip = $2)::int as ip_fails
         from public.auth_failures where failed_at > now() - interval '15 minutes'
           and (email = $1 or ip = $2)`,
        [email, clientIp(req)]);
      if ((fails?.email_fails ?? 0) >= 10 || (fails?.ip_fails ?? 0) >= 30) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas erradas. Aguarde 15 minutos e tente de novo.');
      }
    });
    const row = await tx(null, (db) =>
      one<{ id: string; email: string; password_hash: string; email_confirmed_at: Date | null; role: Role; blocked_at: Date | null; suspended_until: Date | null; banned_at: Date | null; is_test_account: boolean }>(
        db,
        `select u.id, u.email, u.password_hash, u.email_confirmed_at, p.role, p.blocked_at, p.suspended_until, p.banned_at, p.is_test_account
         from public.users u join public.profiles p on p.id = u.id
         where lower(u.email) = $1 and u.deleted_at is null and p.deleted_at is null`,
        [email],
      ),
    );
    const recordFailure = () => tx(null, async (db) => {
      await query(db, 'insert into public.auth_failures(email, ip) values ($1, $2)',
        [email, clientIp(req)]);
      await query(db, `delete from public.auth_failures where failed_at < now() - interval '1 day'`);
    });
    if (!row) {
      await verifyDummy(b.password);
      await recordFailure();
      throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha incorretos');
    }
    if (!(await verifyPassword(b.password, row.password_hash))) {
      await recordFailure();
      throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha incorretos');
    }
    if (row.blocked_at || row.banned_at ||
        (row.suspended_until && new Date(row.suspended_until).getTime() > Date.now())) {
      throw new ApiError(403, 'account_blocked', 'Conta bloqueada. Fale com o suporte da GO Delivery.');
    }
    // Conta de teste do dono nunca trava por confirmação de e-mail.
    if (!row.email_confirmed_at && !row.is_test_account) {
      throw new ApiError(403, 'email_not_confirmed', 'Confirme seu e-mail antes de entrar. Se não recebeu, peça um novo link na tela de login.');
    }
    // Segundo fator: senha certa não basta quando o 2FA está ativo.
    const totp = await tx(null, (db) => one<{ enabled_at: Date | null }>(db,
      'select enabled_at from public.user_totp where user_id = $1', [row.id]));
    if (totp?.enabled_at) {
      return {
        two_factor_required: true,
        challenge_token: signTwoFactorChallenge(row.id),
        user: { id: row.id, email: row.email, role: row.role },
      };
    }
    const tokens = await tx(null, async db => {
      await query(db, 'delete from public.auth_failures where email = $1', [email]);
      if (passwordNeedsRehash(row.password_hash)) {
        await query(db, 'update public.users set password_hash = $2 where id = $1',
          [row.id, await hashPassword(b.password)]);
      }
      if (row.role === 'courier') await remember(db, req, row.id);
      return issueTokens(db, { id: row.id, email: row.email, role: row.role });
    });
    return { ...tokens, user: { id: row.id, email: row.email, role: row.role } };
  });

  // Segunda etapa do login: código do autenticador ou de recuperação.
  app.post('/auth/login/2fa', async (req) => {
    const b = parseBody(z.object({
      challenge_token: z.string().min(10).max(500),
      code: z.string().min(6).max(32),
    }), req);
    const userId = verifyTwoFactorChallenge(b.challenge_token);
    if (!userId) throw new ApiError(401, 'invalid_challenge', 'Sessão de login expirada. Entre novamente.');
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `2fa:user:${userId}`, 5)) ||
          !(await hitRateLimit(db, `2fa:ip:${clientIp(req)}`, 20))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
    });
    const result = await tx(null, async (db) => {
      const user = await loadUser(db, userId);
      if (!user) throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
      const ok = await consumeTwoFactorCode(db, userId, b.code);
      if (!ok) throw new ApiError(401, 'invalid_code', 'Código inválido. Confira o aplicativo autenticador.');
      await query(db, 'delete from public.auth_failures where email = $1', [user.email.toLowerCase()]);
      if (user.role === 'courier') await remember(db, req, user.id);
      const tokens = await issueTokens(db, user);
      return { ...tokens, user };
    });
    return result;
  });

  app.post('/auth/refresh', async (req) => {
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `refresh:ip:${clientIp(req)}`, 120)))
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
    });
    const b = parseBody(z.object({ refresh_token: z.string().min(10).max(200) }), req);
    const { user, tokens } = await rotateRefreshToken(b.refresh_token);
    return { ...tokens, user };
  });

  app.post('/auth/logout', async (req) => {
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `logout:ip:${clientIp(req)}`, 60)))
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
    });
    const b = parseBody(z.object({ refresh_token: z.string().max(200).optional() }), req);
    if (b.refresh_token) await revokeRefreshToken(b.refresh_token);
    return { ok: true };
  });

  app.post('/auth/forgot-password', async (req) => {
    const b = parseBody(z.object({ email: z.string().max(254) }), req);
    const email = b.email.trim().toLowerCase();
    let resetUrl: string | null = null;
    let resetUserId: string | null = null;
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `forgot:email:${email}`, 3)) ||
          !(await hitRateLimit(db, `forgot:ip:${clientIp(req)}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const user = await one<{ id: string }>(
        db, 'select id from public.users where lower(email) = $1 and deleted_at is null', [email]);
      if (user) {
        // Só o link mais novo vale: pedidos anteriores são invalidados.
        await query(db, 'update public.password_reset_tokens set used_at = now() where user_id = $1 and used_at is null', [user.id]);
        const token = crypto.randomBytes(32).toString('hex');
        await query(
          db,
          `insert into public.password_reset_tokens(user_id, token_hash, expires_at)
           values ($1, $2, now() + interval '1 hour')`,
          [user.id, sha256Hex(token)],
        );
        // O token NUNCA vai para log nem para a resposta — só para o e-mail.
        resetUrl = `${config.publicAppUrl}/nova-senha?token=${token}`;
        resetUserId = user.id;
      }
    });
    if (resetUrl) {
      // Sem SMTP configurado, sendMail retorna false e nada sai (resposta
      // continua igual). Falha de envio não vaza existência da conta.
      sendMail(passwordResetMail(email, resetUrl)).catch((e: Error) =>
        req.log.warn({ user_id: resetUserId, err: e.message }, 'falha ao enviar e-mail de redefinição'));
    }
    // Resposta sempre igual, exista a conta ou não.
    return { ok: true };
  });

  // Confirmação de e-mail: token de uso único, 24h (link do e-mail).
  app.post('/auth/confirm-email', async (req) => {
    const b = parseBody(z.object({ token: z.string().min(10).max(200) }), req);
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `confirm:ip:${clientIp(req)}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const row = await one<{ id: string; user_id: string }>(
        db,
        `select id, user_id from public.email_confirmation_tokens
         where token_hash = $1 and used_at is null and expires_at > now() for update`,
        [sha256Hex(b.token)],
      );
      if (!row) throw new ApiError(400, 'invalid_token', 'Link de confirmação inválido ou expirado. Peça um novo link.');
      await query(db, 'update public.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = $1', [row.user_id]);
      await query(db, 'update public.email_confirmation_tokens set used_at = now() where user_id = $1 and used_at is null', [row.user_id]);
    });
    return { ok: true };
  });

  // Reenvio do link de confirmação: resposta sempre igual (sem oráculo).
  app.post('/auth/resend-confirmation', async (req) => {
    const b = parseBody(z.object({ email: z.string().max(254) }), req);
    const email = b.email.trim().toLowerCase();
    let confirmUrl: string | null = null;
    let confirmUserId: string | null = null;
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `resend:email:${email}`, 3)) ||
          !(await hitRateLimit(db, `resend:ip:${clientIp(req)}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
      const user = await one<{ id: string }>(
        db,
        'select id from public.users where lower(email) = $1 and deleted_at is null and email_confirmed_at is null',
        [email]);
      if (user && smtpConfigured()) {
        confirmUrl = await issueConfirmationLink(db, user.id);
        confirmUserId = user.id;
      }
    });
    if (confirmUrl) {
      sendMail(confirmEmailMail(email, confirmUrl)).catch((e: Error) =>
        req.log.warn({ user_id: confirmUserId, err: e.message }, 'falha ao reenviar e-mail de confirmação'));
    }
    return { ok: true };
  });

  app.post('/auth/reset-password', async (req) => {
    const b = parseBody(
      z.object({ token: z.string().min(10).max(200), password: z.string().min(10).max(200) }), req);
    const issue = passwordIssue(b.password);
    if (issue) throw new ApiError(400, 'weak_password', issue);
    // Limite antes do bcrypt (antes não havia limite: CPU grátis sem login).
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `reset:ip:${clientIp(req)}`, 10))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
    });
    const passwordHash = await hashPassword(b.password);
    await tx(null, async (db) => {
      const row = await one<{ id: string; user_id: string }>(
        db,
        `select id, user_id from public.password_reset_tokens
         where token_hash = $1 and used_at is null and expires_at > now() for update`,
        [sha256Hex(b.token)],
      );
      if (!row) throw new ApiError(400, 'invalid_token', 'Link de redefinição inválido ou expirado.');
      await query(db, 'update public.users set password_hash = $2, session_version = session_version + 1 where id = $1', [row.user_id, passwordHash]);
      await query(db, 'update public.password_reset_tokens set used_at = now() where user_id = $1 and used_at is null', [row.user_id]);
      // Troca de senha derruba todas as sessões (refresh + access via sv).
      await query(db, 'update public.refresh_tokens set revoked_at = now() where user_id = $1 and revoked_at is null', [row.user_id]);
    });
    return { ok: true };
  });

  // ---------------------------------------------------------- 2FA (TOTP)
  app.get('/auth/2fa', { preHandler: requireAuth() }, async (req) => {
    const row = await tx(null, (db) => one<{ enabled_at: Date | null; recovery_left: number }>(db,
      `select t.enabled_at,
              (select count(*)::int from public.user_recovery_codes r
                where r.user_id = $1 and r.used_at is null) as recovery_left
         from public.user_totp t where t.user_id = $1`, [req.user!.id]));
    return { enabled: !!row?.enabled_at, recovery_codes_left: row?.recovery_left ?? 0 };
  });

  // Começa a ativação: exige a senha atual; segredo pendente cifrado, só
  // vale depois do primeiro código certo (confirm). O segredo em claro só
  // aparece nesta resposta, para o dono cadastrar no autenticador.
  app.post('/auth/2fa/setup', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({ password: z.string().min(1).max(200) }), req);
    await tx(null, (db) => hitSensitiveLimit(db, req.user!.id, '2fa-setup'));
    const user = await tx(null, (db) => one<{ password_hash: string; enabled_at: Date | null }>(db,
      `select u.password_hash, t.enabled_at from public.users u
        left join public.user_totp t on t.user_id = u.id where u.id = $1`, [req.user!.id]));
    if (!user || !(await verifyPassword(b.password, user.password_hash))) {
      throw new ApiError(401, 'invalid_credentials', 'Senha incorreta.');
    }
    if (user.enabled_at) throw new ApiError(409, 'already_enabled', 'A verificação em duas etapas já está ativa.');
    const secret = newTotpSecret();
    await tx(null, (db) => query(db,
      `insert into public.user_totp(user_id, pending_secret_enc)
       values ($1, $2)
       on conflict (user_id) do update
         set pending_secret_enc = excluded.pending_secret_enc, updated_at = now()`,
      [req.user!.id, encryptSecret(secret)]));
    return { secret, otpauth_url: otpauthUrl(secret, req.user!.email) };
  });

  app.post('/auth/2fa/confirm', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({ code: z.string().min(6).max(12) }), req);
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `2fa-confirm:${req.user!.id}`, 5))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto.');
      }
    });
    const codes = newRecoveryCodes();
    await tx(null, async (db) => {
      const row = await one<{ pending_secret_enc: string | null }>(db,
        'select pending_secret_enc from public.user_totp where user_id = $1 for update', [req.user!.id]);
      const secret = row?.pending_secret_enc ? decryptSecret(row.pending_secret_enc) : null;
      const step = secret ? verifyTotp(secret, b.code) : null;
      if (!secret || step === null) {
        throw new ApiError(400, 'invalid_code', 'Código inválido. Confira o aplicativo autenticador.');
      }
      await query(db,
        `update public.user_totp
            set secret_enc = pending_secret_enc, pending_secret_enc = null,
                enabled_at = now(), last_used_step = $2, updated_at = now()
          where user_id = $1`, [req.user!.id, step]);
      await query(db, 'delete from public.user_recovery_codes where user_id = $1', [req.user!.id]);
      for (const code of codes) {
        await query(db,
          'insert into public.user_recovery_codes(user_id, code_hash) values ($1, $2)',
          [req.user!.id, sha256Hex(normalizeRecoveryCode(code))]);
      }
    });
    // Códigos de recuperação aparecem UMA vez; no banco só o hash.
    return { enabled: true, recovery_codes: codes };
  });

  app.post('/auth/2fa/disable', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({
      password: z.string().min(1).max(200), code: z.string().min(6).max(32),
    }), req);
    await tx(null, (db) => hitSensitiveLimit(db, req.user!.id, '2fa-disable'));
    const user = await tx(null, (db) => one<{ password_hash: string }>(db,
      'select password_hash from public.users where id = $1', [req.user!.id]));
    if (!user || !(await verifyPassword(b.password, user.password_hash))) {
      throw new ApiError(401, 'invalid_credentials', 'Senha incorreta.');
    }
    await tx(null, async (db) => {
      if (!(await consumeTwoFactorCode(db, req.user!.id, b.code))) {
        throw new ApiError(400, 'invalid_code', 'Código inválido. Confira o aplicativo autenticador.');
      }
      await query(db, 'delete from public.user_totp where user_id = $1', [req.user!.id]);
      await query(db, 'delete from public.user_recovery_codes where user_id = $1', [req.user!.id]);
    });
    return { enabled: false };
  });

  // Troca de senha logado: senha atual + política nova; derruba as outras
  // sessões (sv + refresh) e devolve um par novo para este aparelho.
  app.post('/auth/change-password', { preHandler: requireAuth() }, async (req) => {
    const b = parseBody(z.object({
      current_password: z.string().min(1).max(200),
      new_password: z.string().min(10).max(200),
      code: z.string().min(6).max(20).optional(),
    }), req);
    await tx(null, (db) => hitSensitiveLimit(db, req.user!.id, 'change-password'));
    const issue = passwordIssue(b.new_password, req.user!.email);
    if (issue) throw new ApiError(400, 'weak_password', issue);
    const user = await tx(null, (db) => one<{ password_hash: string }>(db,
      'select password_hash from public.users where id = $1', [req.user!.id]));
    if (!user || !(await verifyPassword(b.current_password, user.password_hash))) {
      throw new ApiError(401, 'invalid_credentials', 'Senha atual incorreta.');
    }
    if (await verifyPassword(b.new_password, user.password_hash)) {
      throw new ApiError(400, 'weak_password', 'A nova senha precisa ser diferente da atual.');
    }
    // 2FA ativo: trocar a senha exige o código (step-up) — sessão
    // roubada + senha conhecida não derruba o dono mantendo acesso.
    const totp = await tx(null, (db) => one<{ enabled_at: Date | null }>(db,
      'select enabled_at from public.user_totp where user_id = $1', [req.user!.id]));
    if (totp?.enabled_at) {
      if (!b.code) throw new ApiError(400, 'two_factor_required', 'Digite o código do aplicativo autenticador para trocar a senha.');
      const ok = await tx(null, (db) => consumeTwoFactorCode(db, req.user!.id, b.code!));
      if (!ok) throw new ApiError(400, 'invalid_code', 'Código inválido. Confira o aplicativo autenticador.');
    }
    const passwordHash = await hashPassword(b.new_password);
    const tokens = await tx(null, async (db) => {
      await query(db,
        'update public.users set password_hash = $2, session_version = session_version + 1 where id = $1',
        [req.user!.id, passwordHash]);
      await query(db,
        'update public.refresh_tokens set revoked_at = now() where user_id = $1 and revoked_at is null',
        [req.user!.id]);
      return issueTokens(db, req.user!);
    });
    return { ok: true, ...tokens };
  });
}
