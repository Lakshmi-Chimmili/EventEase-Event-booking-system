import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { SCHEMA_SQL } from './schema.js';

const { Pool } = pg;

// Module-level singletons to prevent duplicate database/WASM initialization
let sharedPostgresDb = null;
let sharedPostgresInitPromise = null;
const pgliteSingletons = new Map();

async function initPostgres(databaseUrl) {
  const sslRequired =
    process.env.PGSSLMODE === 'require' ||
    databaseUrl.includes('sslmode=require') ||
    databaseUrl.includes('neon.tech') ||
    databaseUrl.includes('render.com') ||
    databaseUrl.includes('supabase.co');

  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: sslRequired ? { rejectUnauthorized: false } : false,
    max: Number(process.env.PG_POOL_MAX || 10),
    idleTimeoutMillis: 30000,
  });

  await pool.query(SCHEMA_SQL);
  const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  console.log(`[db] PostgreSQL pool connected (rss=${rssMb}MB)`);

  return {
    mode: 'postgres',
    isInitialized: () => true,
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
    close: async () => {
      sharedPostgresDb = null;
      sharedPostgresInitPromise = null;
      await pool.end();
    },
  };
}

function createLazyPgliteHandle(dataDir, { isSingleton = false } = {}) {
  let pglite = null;
  let initPromise = null;
  let mutex = Promise.resolve();

  const ensureReady = async () => {
    if (pglite) return pglite;
    if (!initPromise) {
      initPromise = (async () => {
        const { PGlite } = await import('@electric-sql/pglite');
        if (dataDir !== 'memory://' && !dataDir.startsWith('memory://')) {
          fs.mkdirSync(dataDir, { recursive: true });
        }
        const instance = new PGlite(dataDir, { relaxedDurability: true });
        await instance.exec(SCHEMA_SQL);
        pglite = instance;
        const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
        console.log(`[db] PGlite initialized at ${dataDir} (rss=${rssMb}MB)`);
        return instance;
      })().catch((err) => {
        console.error('[db] PGlite initialization failed:', err);
        initPromise = null;
        throw err;
      });
    }
    return initPromise;
  };

  const runExclusive = (task) => {
    const next = mutex.then(task, task);
    mutex = next.catch(() => {});
    return next;
  };

  return {
    mode: 'pglite',
    isInitialized: () => Boolean(pglite),
    query: (text, params = []) =>
      runExclusive(async () => {
        const instance = await ensureReady();
        return instance.query(text, params);
      }),
    withTransaction: (fn) =>
      runExclusive(async () => {
        const instance = await ensureReady();
        await instance.query('BEGIN');
        try {
          const result = await fn({
            query: (text, params = []) => instance.query(text, params),
          });
          await instance.query('COMMIT');
          return result;
        } catch (err) {
          try {
            await instance.query('ROLLBACK');
          } catch {
            // Ignore rollback errors
          }
          throw err;
        }
      }),
    close: async () => {
      if (isSingleton) {
        pgliteSingletons.delete(dataDir);
      }
      if (initPromise) {
        try {
          const instance = await initPromise;
          await instance.close();
        } catch {
          // Ignore close errors if initialization failed
        }
        pglite = null;
        initPromise = null;
      }
    },
  };
}

/**
 * Creates or returns a shared database handle backed by either:
 * - PostgreSQL (`pg.Pool`) when `databaseUrl` is provided, or
 * - Lazy-loaded, singleton-shared `@electric-sql/pglite` when `DATABASE_URL` is unset.
 */
export async function createDatabase(options = {}) {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;

  if (databaseUrl) {
    if (!options.databaseUrl) {
      if (sharedPostgresDb) return sharedPostgresDb;
      if (!sharedPostgresInitPromise) {
        sharedPostgresInitPromise = initPostgres(databaseUrl)
          .then((db) => {
            sharedPostgresDb = db;
            return db;
          })
          .catch((err) => {
            sharedPostgresInitPromise = null;
            throw err;
          });
      }
      return sharedPostgresInitPromise;
    }
    return initPostgres(databaseUrl);
  }

  const dataDir =
    options.pgliteDir ??
    process.env.PGLITE_DIR ??
    path.join(os.tmpdir(), 'eventease-pgdata');

  // Keep in-memory test instances isolated; share disk-backed PGlite as a singleton
  if (dataDir === 'memory://' || dataDir.startsWith('memory://')) {
    return createLazyPgliteHandle(dataDir, { isSingleton: false });
  }

  if (!pgliteSingletons.has(dataDir)) {
    pgliteSingletons.set(dataDir, createLazyPgliteHandle(dataDir, { isSingleton: true }));
  }
  return pgliteSingletons.get(dataDir);
}
