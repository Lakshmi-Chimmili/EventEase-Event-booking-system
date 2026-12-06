import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { SCHEMA_SQL } from './schema.js';

const { Pool } = pg;

/**
 * Creates a database handle backed by either:
 * - PostgreSQL (`pg.Pool`) when `databaseUrl` is provided, or
 * - Embedded PostgreSQL (`@electric-sql/pglite`) on disk/memory for local dev and tests.
 */
export async function createDatabase(options = {}) {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;

  if (databaseUrl) {
    const sslRequired =
      process.env.PGSSLMODE === 'require' ||
      databaseUrl.includes('sslmode=require') ||
      databaseUrl.includes('neon.tech') ||
      databaseUrl.includes('render.com') ||
      databaseUrl.includes('supabase.co');

    const pool = new Pool({
      connectionString: databaseUrl,
      ssl: sslRequired ? { rejectUnauthorized: false } : false,
      max: Number(process.env.PG_POOL_MAX || 20),
    });

    await pool.query(SCHEMA_SQL);

    return {
      mode: 'postgres',
      query: (text, params = []) => pool.query(text, params),
      withTransaction: async (fn) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(client);
          await client.query('COMMIT');
          return result;
        } catch (err) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // Ignore rollback errors after failed statement
          }
          throw err;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }

  // Local persisted PGlite fallback when DATABASE_URL is not configured.
  // Lazy-loaded so production Postgres deployments don't allocate PGlite WASM memory.
  const { PGlite } = await import('@electric-sql/pglite');
  const dataDir =
    options.pgliteDir ??
    process.env.PGLITE_DIR ??
    path.join(os.tmpdir(), 'eventease-pgdata');
  if (dataDir !== 'memory://' && !dataDir.startsWith('memory://')) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const pglite = new PGlite(dataDir);
  await pglite.exec(SCHEMA_SQL);

  // PGlite uses a single connection; serialize transactions to keep BEGIN/COMMIT atomic
  let mutex = Promise.resolve();
  const runExclusive = (task) => {
    const next = mutex.then(task, task);
    mutex = next.catch(() => {});
    return next;
  };

  return {
    mode: 'pglite',
    query: (text, params = []) => runExclusive(() => pglite.query(text, params)),
    withTransaction: (fn) =>
      runExclusive(async () => {
        await pglite.query('BEGIN');
        try {
          const result = await fn({
            query: (text, params = []) => pglite.query(text, params),
          });
          await pglite.query('COMMIT');
          return result;
        } catch (err) {
          try {
            await pglite.query('ROLLBACK');
          } catch {
            // Ignore rollback errors
          }
          throw err;
        }
      }),
    close: () => pglite.close(),
  };
}
