import fs from 'node:fs';
import path from 'node:path';
import { Pool, types, type PoolClient, type QueryResultRow } from 'pg';
import { config } from './config';
import { mapPgError } from './errors';

// Centavos são bigint no banco; valores cabem com folga em Number.
types.setTypeParser(types.builtins.INT8, (v) => Number(v));
types.setTypeParser(types.builtins.NUMERIC, (v) => Number(v));

export const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.databasePoolMax,
  // Flood/consulta travada não segura o pool para sempre.
  connectionTimeoutMillis: 5_000,
  statement_timeout: 30_000,
  idleTimeoutMillis: 30_000,
});

export type Db = Pick<PoolClient, 'query'>;

export async function query<T extends QueryResultRow = QueryResultRow>(
  db: Db, text: string, params: unknown[] = [],
): Promise<T[]> {
  try {
    const res = await db.query(text, params as never[]);
    return res.rows as T[];
  } catch (e) {
    throw mapPgError(e);
  }
}

export async function one<T extends QueryResultRow = QueryResultRow>(
  db: Db, text: string, params: unknown[] = [],
): Promise<T | null> {
  const rows = await query<T>(db, text, params);
  return rows[0] ?? null;
}

/**
 * Transação por requisição. Com userId, define app.user_id via SET LOCAL
 * (set_config(..., true)) — é o que auth_uid()/require_role() leem nas
 * funções SQL, substituindo o auth.uid() do Supabase.
 */
export async function tx<T>(userId: string | null, fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    if (userId) await client.query(`select set_config('app.user_id', $1, true)`, [userId]);
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => undefined);
    throw mapPgError(e);
  } finally {
    client.release();
  }
}

/** Rate limit genérico (janela de 1 min) — função hit_rate_limit do banco. */
export async function hitRateLimit(db: Db, key: string, maxPerMinute: number): Promise<boolean> {
  const row = await one<{ ok: boolean }>(db, 'select public.hit_rate_limit($1, $2) as ok', [key, maxPerMinute]);
  return row?.ok === true;
}

/**
 * Runner de migrations no boot: aplica server/migrations/*.sql em ordem,
 * uma transação por arquivo, registrando em schema_migrations (idempotente).
 * Advisory lock evita corrida se duas instâncias subirem juntas.
 */
export async function runMigrations(log: (msg: string) => void): Promise<void> {
  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [727_001]);
    await client.query(
      `create table if not exists public.schema_migrations (
         name text primary key, applied_at timestamptz not null default now())`,
    );
    const applied = new Set(
      (await client.query('select name from public.schema_migrations')).rows.map((r) => r.name as string),
    );
    for (const file of files) {
      if (applied.has(file)) continue;
      log(`aplicando migration ${file}`);
      try {
        await client.query('begin');
        await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
        await client.query('insert into public.schema_migrations(name) values ($1)', [file]);
        await client.query('commit');
      } catch (e) {
        await client.query('rollback').catch(() => undefined);
        throw e;
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock($1)', [727_001]).catch(() => undefined);
    client.release();
  }
}
