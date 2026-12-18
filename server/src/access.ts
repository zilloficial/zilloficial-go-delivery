import type { FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { pool, query, one, type Db } from './db';
import { ApiError } from './errors';

function key(req: FastifyRequest) {
  const id = req.headers['x-go-device'];
  return typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id)
    ? createHash('sha256').update(id).digest('hex') : null;
}
export async function remember(db: Db, req: FastifyRequest, id: string) {
  await query(db, `insert into public.go_last_access(user_id,ip,device_hash)
    select id,$2::inet,$3 from public.profiles where id=$1 and role='courier' and blocked_at is null and deleted_at is null
    on conflict(user_id) do update set ip=excluded.ip,
      device_hash=coalesce(excluded.device_hash,go_last_access.device_hash),seen_at=now()
    where go_last_access.ip<>excluded.ip or (excluded.device_hash is not null and go_last_access.device_hash is distinct from excluded.device_hash)`,
    [id,req.ip,key(req)]);
}
export async function gate(req: FastifyRequest) {
  const path = req.routeOptions.url ?? '';
  if (req.method==='OPTIONS' || path==='/health' || path.startsWith('/webhooks/')) return;
  if (path==='/auth/login' || path.startsWith('/admin/')) await query(pool,'select public.go_expire_suspensions()');
  const row = await one<{denied:boolean}>(pool,'select public.go_denied($1::inet,$2) as denied',[req.ip,key(req)]);
  if (row?.denied) throw new ApiError(403,'access_banned','Acesso bloqueado. Entre em contato com o suporte GOLEVA.');
}
