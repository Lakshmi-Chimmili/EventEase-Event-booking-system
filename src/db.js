import pg from 'pg';
import { SCHEMA_SQL } from './schema.js';

const { Pool } = pg;

let sharedDb = null;
let sharedInitPromise = null;

async function initPostgres(databaseUrl) {
  const sslRequired =
    process.env.PGSSLMODE === 'require' ||
    process.env.NODE_ENV === 'production' ||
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
  console.log(`[db] Neon/PostgreSQL pool connected (rss=${rssMb}MB)`);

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
      sharedDb = null;
      sharedInitPromise = null;
      await pool.end();
    },
  };
}

/**
 * Creates or returns the shared PostgreSQL (`pg.Pool`) database handle
 * using `DATABASE_URL` (e.g. Neon PostgreSQL).
 */
export async function createDatabase(options = {}) {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      'DATABASE_URL environment variable is required. Set it to your Neon PostgreSQL connection string.'
    );
  }

  if (!options.databaseUrl) {
    if (sharedDb) return sharedDb;
    if (!sharedInitPromise) {
      sharedInitPromise = initPostgres(databaseUrl)
        .then((db) => {
          sharedDb = db;
          return db;
        })
        .catch((err) => {
          sharedInitPromise = null;
          throw err;
        });
    }
    return sharedInitPromise;
  }

  return initPostgres(databaseUrl);
}
