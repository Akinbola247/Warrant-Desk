import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function connect(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 });
}

export async function inTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

/** Applies every migration in src/migrations not yet applied, in name order. */
export async function migrate(db: Db): Promise<string[]> {
  const dir = join(import.meta.dirname, 'migrations');
  await db.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set((await db.query('select name from schema_migrations')).rows.map((r) => r.name));
  const applied: string[] = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    await inTx(db, async (tx) => {
      await tx.query(readFileSync(join(dir, f), 'utf8'));
      await tx.query('insert into schema_migrations(name) values ($1)', [f]);
    });
    applied.push(f);
  }
  return applied;
}
