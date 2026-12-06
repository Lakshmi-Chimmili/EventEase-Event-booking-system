import 'dotenv/config';
import { createDatabase } from './db.js';
import { createApp } from './app.js';
import { sweepExpiredHolds } from './bookingService.js';
import { seedSampleEventsIfEmpty } from './seed.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const SWEEP_INTERVAL_MS = Number(process.env.SWEEP_INTERVAL_MS || 30000);

process.on('uncaughtException', (err) => {
  console.error('[fatal] Uncaught exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('[fatal] Unhandled rejection:', reason);
});

async function main() {
  const db = await createDatabase();
  if (db.mode === 'pglite' && process.env.NODE_ENV === 'production') {
    console.warn(
      '[warn] DATABASE_URL is not set; running with embedded PGlite. Set DATABASE_URL in Render for persistent PostgreSQL and lower memory usage.'
    );
  }
  const app = createApp(db, { seedOnFirstRead: true });

  const sweeper = setInterval(() => {
    if (typeof db.isInitialized === 'function' && !db.isInitialized()) {
      return;
    }
    sweepExpiredHolds(db).catch((err) => {
      console.error('Hold sweeper error:', err);
    });
  }, SWEEP_INTERVAL_MS);
  sweeper.unref();

  const memMonitor = setInterval(() => {
    const mem = process.memoryUsage();
    const rssMb = Math.round(mem.rss / 1024 / 1024);
    const heapMb = Math.round(mem.heapUsed / 1024 / 1024);
    if (rssMb >= 380) {
      console.warn(`[memory] High RSS warning: rss=${rssMb}MB heapUsed=${heapMb}MB db=${db.mode}`);
    }
  }, 60000);
  memMonitor.unref();

  const server = app.listen(PORT, HOST, () => {
    const rssMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    console.log(
      `EventEase server listening on http://localhost:${PORT} (bound to ${HOST}:${PORT}, db=${db.mode}, rss=${rssMb}MB)`
    );
    if (db.mode === 'postgres') {
      seedSampleEventsIfEmpty(db).catch((err) => {
        console.error('Sample event seeding error:', err);
      });
    }
  });

  const shutdown = async () => {
    clearInterval(sweeper);
    clearInterval(memMonitor);
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
