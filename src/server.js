import 'dotenv/config';
import { createDatabase } from './db.js';
import { createApp } from './app.js';
import { sweepExpiredHolds } from './bookingService.js';
import { seedSampleEventsIfEmpty } from './seed.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const SWEEP_INTERVAL_MS = Number(process.env.SWEEP_INTERVAL_MS || 5000);

async function main() {
  const db = await createDatabase();
  const app = createApp(db);

  const sweeper = setInterval(() => {
    sweepExpiredHolds(db).catch((err) => {
      console.error('Hold sweeper error:', err);
    });
  }, SWEEP_INTERVAL_MS);
  sweeper.unref();

  const server = app.listen(PORT, HOST, () => {
    console.log(`EventEase server listening on http://localhost:${PORT} (bound to ${HOST}:${PORT}, db=${db.mode})`);
    seedSampleEventsIfEmpty(db).catch((err) => {
      console.error('Sample event seeding error:', err);
    });
  });

  const shutdown = async () => {
    clearInterval(sweeper);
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
