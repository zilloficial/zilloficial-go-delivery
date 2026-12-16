import { remember } from '../access';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  clientIp, hashPassword, issueTokens, revokeRefreshToken, rotateRefreshToken,
  sha256Hex, verifyDummy, verifyPassword, type Role,
} from '../auth';
import { config } from '../config';
import { hitRateLimit, one, query, tx } from '../db';
import { ApiError } from '../errors';
import { digits, parseBody } from './helpers';
import { isValidCpf } from '../cpf';
import { assertStoreCnae, isValidCNPJ, saveCnaeCheck } from './merchant';

const SignupBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(200),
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

export function authRoutes(app: FastifyInstance): void {
  app.post('/auth/signup', async (req, reply) => {
    const b = parseBody(SignupBody, req);
    const email = b.email.trim().toLowerCase();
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
    let result;
    try {
    result = await tx(null, async (db) => {
      // v1 sem SMTP: conta nasce confirmada (REQUIRE_EMAIL_CONFIRMATION=true
      // passa a exigir confirmação — TODO: enviar e-mail ao ligar o SMTP).
      const user = await one<{ id: string }>(
        db,
        `insert into public.users(email, password_hash, email_confirmed_at)
         values ($1, $2, case when $3 then null else now() end) returning id`,
        [email, passwordHash, config.requireEmailConfirmation],
      );
      await query(db, 'select public.provision_user($1, $2::jsonb)', [user!.id, JSON.stringify(metadata)]);
      if (cnae) await saveCnaeCheck(db, user!.id, cnae);
      if (metadata.role === 'courier') await remember(db, req, user!.id);
      const role = metadata.role as Role;
      const tokens = config.requireEmailConfirmation
        ? null
        : await issueTokens(db, { id: user!.id, email, role });
      return { id: user!.id, role, tokens };
    });
    } catch (e) {
      // Sem oráculo de existência: duplicidade vira resposta genérica.
      if (e instanceof ApiError && e.code === 'email_already_registered')
        throw new ApiError(409, 'signup_unavailable', 'Não foi possível concluir o cadastro com estes dados. Se já tiver conta, faça login ou recupere a senha.');
      throw e;
    }
    return reply.code(201).send({
      user: { id: result.id, email, role: result.role },
      email_confirmation_required: config.requireEmailConfirmation,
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
    await tx(null, async (db) => {
      if (!(await hitRateLimit(db, `login:email:${email}`, 5)) ||
          !(await hitRateLimit(db, `login:ip:${clientIp(req)}`, 20))) {
        throw new ApiError(429, 'too_many_requests', 'Muitas tentativas. Aguarde um minuto e tente de novo.');
      }
    });
    const row = await tx(null, (db) =>
      one<{ id: string; email: string; password_hash: string; email_confirmed_at: Date | null; role: Role; blocked_at: Date | null; suspended_until: Date | null; banned_at: Date | null }>(
        db,
        `select u.id, u.email, u.password_hash, u.email_confirmed_at, p.role, p.blocked_at, p.suspended_until, p.banned_at
         from public.users u join public.profiles p on p.id = u.id
         where lower(u.email) = $1 and u.deleted_at is null and p.deleted_at is null`,
        [email],
      ),
    );
    if (!row) {
      await verifyDummy(b.password);
      throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha incorretos');
    }
    if (!(await verifyPassword(b.password, row.password_hash))) {
      throw new ApiError(401, 'invalid_credentials', 'E-mail ou senha incorretos');
    }
    if (row.blocked_at || row.banned_at ||
        (row.suspended_until && new Date(row.suspended_until).getTime() > Date.now())) {
      throw new ApiError(403, 'account_blocked', 'Conta bloqueada. Fale com o suporte da GO Delivery.');
    }
    if (!row.email_confirmed_at) {
      throw new ApiError(403, 'email_not_confirmed', 'Confirme seu e-mail antes de entrar.');
    }
    const tokens = await tx(null, async db => {
      if (row.role === 'courier') await remember(db, req, row.id);
      return issueTokens(db, { id: row.id, email: row.email, role: row.role });
    });
    return { ...tokens, user: { id: row.id, email: row.email, role: row.role } };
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
        // TODO(SMTP): enviar o token por e-mail. Sem SMTP, só registramos que
        // foi gerado — o token NUNCA vai para log nem para a resposta.
        req.log.info({ user_id: user.id }, 'token de redefinição de senha gerado (aguardando SMTP)');
      }
    });
    // Resposta sempre igual, exista a conta ou não.
    return { ok: true };
  });

  app.post('/auth/reset-password', async (req) => {
    const b = parseBody(
      z.object({ token: z.string().min(10).max(200), password: z.string().min(8).max(200) }), req);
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
}
