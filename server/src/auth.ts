import { remember } from './access';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config';
import { one, query, tx, type Db } from './db';
import { ApiError } from './errors';

export type Role = 'merchant' | 'courier' | 'admin' | 'superadmin';

export interface AuthedUser {
  id: string;
  email: string;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthedUser;
  }
}

// ---------------------------------------------------------------- senhas
const BCRYPT_COST = 12; // bcrypt com salt aleatório por senha; custo 12
export const hashPassword = (plain: string) => bcrypt.hash(plain, BCRYPT_COST);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);
/** Hash antigo (custo menor) é refeito no próximo login com a senha certa. */
export function passwordNeedsRehash(hash: string): boolean {
  try { return bcrypt.getRounds(hash) < BCRYPT_COST; } catch { return false; }
}
// Comparação dummy quando o e-mail não existe (não vaza existência por timing).
const DUMMY_HASH = bcrypt.hashSync('go-delivery-dummy-password', BCRYPT_COST);
export const verifyDummy = (plain: string) => bcrypt.compare(plain, DUMMY_HASH);

// ---------------------------------------------------------------- JWT HS256
// Implementação mínima e auditável (sem dependência): header.payload.assinatura.
const ACCESS_TTL_S = 3600; // 1 h
const b64url = (buf: Buffer) => buf.toString('base64url');

function signJwt(payload: Record<string, unknown>): string {
  const header = b64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = crypto.createHmac('sha256', config.jwtSecret).update(`${header}.${body}`).digest();
  return `${header}.${body}.${b64url(sig)}`;
}

function verifyJwt(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = crypto.createHmac('sha256', config.jwtSecret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Desafio 2FA: JWT curto (5 min) emitido após a senha certa; só serve
 *  para trocar pelo par de tokens apresentando o código do autenticador.
 *  purpose próprio — nunca aceito como access token (sem sv/role válidos
 *  para loadUser via requireAuth: sub existe, então o purpose é conferido
 *  explicitamente lá). */
export function signTwoFactorChallenge(userId: string): string {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({ sub: userId, purpose: '2fa', iat: now, exp: now + 300 });
}
export function verifyTwoFactorChallenge(token: string): string | null {
  const payload = verifyJwt(token);
  if (!payload || payload.purpose !== '2fa' || typeof payload.sub !== 'string') return null;
  return payload.sub;
}

// ------------------------------------------------- refresh/reset (hash SHA-256)
export const sha256Hex = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const newOpaqueToken = () => crypto.randomBytes(32).toString('hex');
// Sessão persistente (decisão do dono): o usuário só desloga se tocar em
// Sair. Refresh de 365 dias com rotação deslizante — cada uso (abrir o app
// com access vencido, 401 transparente) emite um novo de 365 dias, então na
// prática a sessão não expira por inatividade. Derrubam a sessão apenas:
// Sair (revoga), troca de senha (session_version + revogação), conta
// bloqueada/desativada e reuso de refresh revogado (proteção anti-roubo).
export const REFRESH_TTL_DAYS = 365;

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
}

export async function issueTokens(db: Db, user: { id: string; email: string; role: Role }): Promise<TokenPair> {
  const now = Math.floor(Date.now() / 1000);
  // sv = users.session_version: trocar a senha incrementa a versão e os
  // access tokens antigos morrem na hora (loadUser confere), sem esperar o TTL.
  const row = await one<{ session_version: number }>(
    db, 'select session_version from public.users where id = $1', [user.id]);
  const access_token = signJwt({
    sub: user.id, email: user.email, role: user.role, sv: row?.session_version ?? 0,
    iat: now, exp: now + ACCESS_TTL_S,
  });
  const refresh_token = newOpaqueToken();
  await query(
    db,
    `insert into public.refresh_tokens(user_id, token_hash, expires_at)
     values ($1, $2, now() + make_interval(days => $3))`,
    [user.id, sha256Hex(refresh_token), REFRESH_TTL_DAYS],
  );
  return { access_token, refresh_token, token_type: 'Bearer', expires_in: ACCESS_TTL_S };
}

/** Rotação: revoga o refresh apresentado e emite um par novo. Reuso de token
 *  já revogado derruba todas as sessões do usuário (sinal de roubo). */
export async function rotateRefreshToken(refreshToken: string): Promise<{ user: AuthedUser; tokens: TokenPair }> {
  const result = await tx(null, async (db) => {
    const row = await one<{ id: string; user_id: string; expires_at: Date; revoked_at: Date | null }>(
      db, 'select id, user_id, expires_at, revoked_at from public.refresh_tokens where token_hash = $1 for update',
      [sha256Hex(refreshToken)],
    );
    if (!row) return null;
    if (row.revoked_at) {
      // Reuso: revoga tudo e COMMITA antes de responder 401 (lançar aqui
      // desfaria a revogação no rollback).
      await query(db, 'update public.refresh_tokens set revoked_at = now() where user_id = $1 and revoked_at is null', [row.user_id]);
      return null;
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
    }
    const user = await loadUser(db, row.user_id);
    if (!user) throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
    await query(db, 'update public.refresh_tokens set revoked_at = now() where id = $1', [row.id]);
    const tokens = await issueTokens(db, user);
    return { user, tokens };
  });
  if (!result) throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
  return result;
}

export async function revokeRefreshToken(refreshToken: string): Promise<void> {
  await tx(null, (db) =>
    query(db, 'update public.refresh_tokens set revoked_at = now() where token_hash = $1 and revoked_at is null',
      [sha256Hex(refreshToken)]),
  );
}

/** Perfil ativo para o token apresentado. Bloqueio/suspensão/banimento e
 *  membro admin desativado derrubam também o access token (não só o refresh);
 *  sv (session_version) amarra o token à senha vigente. Sem sv = rotação de
 *  refresh, onde a posse do refresh token é a credencial. */
export async function loadUser(db: Db, userId: string, sessionVersion?: number, allowBlocked = false): Promise<AuthedUser | null> {
  const row = await one<{ id: string; email: string; role: Role }>(
    db,
    `select u.id, u.email, p.role from public.users u
     join public.profiles p on p.id = u.id
     left join public.admin_members a on a.user_id = u.id
     where u.id = $1 and u.deleted_at is null and p.deleted_at is null
       and (p.blocked_at is null or $3::boolean) and p.banned_at is null
       and (p.suspended_until is null or p.suspended_until <= now())
       and (p.role <> 'admin' or a.active)
       and ($2::int is null or u.session_version = $2)`,
    [userId, sessionVersion ?? null, allowBlocked],
  );
  return row ?? null;
}

const tokenSessionVersion = (payload: Record<string, unknown>): number =>
  typeof payload.sv === 'number' && Number.isInteger(payload.sv) ? payload.sv : 0;

// ------------------------------------------------------------ preHandlers
function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization ?? '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/** Exige Bearer válido e perfil ativo; opcionalmente exige o papel. */
export function requireAuth(role?: Role, opts?: { allowBlocked?: boolean }) {
  return async (req: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const token = bearerToken(req);
    const payload = token ? verifyJwt(token) : null;
    if (!payload || typeof payload.sub !== 'string' || payload.purpose) {
      throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
    }
    const user = await tx(null, (db) => loadUser(db, payload.sub as string, tokenSessionVersion(payload), opts?.allowBlocked));
    if (!user) {
      // Bloqueado vê o motivo (403), não "sessão expirada"; demais casos 401.
      const blocked = await tx(null, (db) => loadUser(db, payload.sub as string, tokenSessionVersion(payload), true));
      if (blocked) throw new ApiError(403, 'account_blocked', 'Conta bloqueada. Fale com o suporte da GO Delivery.');
      throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
    }
    if (role && user.role !== role) {
      throw new ApiError(403, 'forbidden_role', 'Seu perfil não tem acesso a esta área.');
    }
    if (user.role === 'courier') await tx(null, db => remember(db, req, user.id));
    req.user = user;
  };
}

/** Usuário autenticado ou null (rotas públicas com auth opcional, ex.: arquivos). */
export async function optionalUser(req: FastifyRequest): Promise<AuthedUser | null> {
  const token = bearerToken(req);
  const payload = token ? verifyJwt(token) : null;
  if (!payload || typeof payload.sub !== 'string' || payload.purpose) return null;
  return tx(null, (db) => loadUser(db, payload.sub as string, tokenSessionVersion(payload)));
}

export function clientIp(req: FastifyRequest): string {
  return req.ip || 'unknown';
}

/** Comparação em tempo constante para segredos de webhook. */
export function safeEqual(a: string, b: string): boolean {
  const ea = Buffer.from(a);
  const eb = Buffer.from(b);
  return ea.length === eb.length && crypto.timingSafeEqual(ea, eb);
}
