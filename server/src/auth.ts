import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config';
import { one, query, tx, type Db } from './db';
import { ApiError } from './errors';

export type Role = 'merchant' | 'courier' | 'admin';

export interface AuthedUser {
  id: string;
  email: string;
  role: Role;
  blocked?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthedUser;
  }
}

// ---------------------------------------------------------------- senhas
const BCRYPT_COST = 11; // bcryptjs (JS puro): equilíbrio custo/segurança em 1 GB de RAM
export const hashPassword = (plain: string) => bcrypt.hash(plain, BCRYPT_COST);
export const verifyPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);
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

// ------------------------------------------------- refresh/reset (hash SHA-256)
export const sha256Hex = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const newOpaqueToken = () => crypto.randomBytes(32).toString('hex');
const REFRESH_TTL_DAYS = 30;

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
}

export async function issueTokens(db: Db, user: { id: string; email: string; role: Role }): Promise<TokenPair> {
  const now = Math.floor(Date.now() / 1000);
  const access_token = signJwt({
    sub: user.id, email: user.email, role: user.role, iat: now, exp: now + ACCESS_TTL_S,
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

export async function loadUser(db: Db, userId: string): Promise<AuthedUser | null> {
  const row = await one<{ id: string; email: string; role: Role; blocked: boolean }>(
    db,
    `select u.id, u.email, p.role, (p.blocked_at is not null) as blocked from public.users u
     join public.profiles p on p.id = u.id
     where u.id = $1 and u.deleted_at is null and p.deleted_at is null`,
    [userId],
  );
  return row ?? null;
}

// ------------------------------------------------------------ preHandlers
function bearerToken(req: FastifyRequest): string | null {
  const header = req.headers.authorization ?? '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/** Exige Bearer válido e perfil ativo; opcionalmente exige o papel. */
export function requireAuth(role?: Role) {
  return async (req: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const token = bearerToken(req);
    const payload = token ? verifyJwt(token) : null;
    if (!payload || typeof payload.sub !== 'string') {
      throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
    }
    const user = await tx(null, (db) => loadUser(db, payload.sub as string));
    if (!user) throw new ApiError(401, 'not_authenticated', 'Sua sessão expirou. Entre novamente.');
    // conta bloqueada só consegue ler o próprio perfil (tela de bloqueio) e sair
    if (user.blocked && !(req.method === 'GET' && req.url.split('?')[0] === '/me')) {
      throw new ApiError(403, 'account_blocked', 'Conta bloqueada. Fale com o suporte da GO Delivery.');
    }
    if (role && user.role !== role) {
      throw new ApiError(403, 'forbidden_role', 'Seu perfil não tem acesso a esta área.');
    }
    req.user = user;
  };
}

/** Usuário autenticado ou null (rotas públicas com auth opcional, ex.: arquivos). */
export async function optionalUser(req: FastifyRequest): Promise<AuthedUser | null> {
  const token = bearerToken(req);
  const payload = token ? verifyJwt(token) : null;
  if (!payload || typeof payload.sub !== 'string') return null;
  return tx(null, (db) => loadUser(db, payload.sub as string));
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
