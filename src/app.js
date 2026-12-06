import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { hashPassword, verifyPassword, signToken, requireAuth } from './auth.js';
import { seedSampleEventsIfEmpty } from './seed.js';
import {
  AppError,
  createEvent,
  listEvents,
  getEvent,
  placeHold,
  confirmHold,
  cancelHold,
  cancelBooking,
  getMyHoldsAndBookings,
} from './bookingService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(id, label = 'ID') {
  if (!UUID_RE.test(String(id || ''))) {
    throw new AppError(400, `Invalid ${label}`);
  }
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

export function createApp(db, options = {}) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  let seedPromise = null;
  const ensureSeeded = () => {
    if (!options.seedOnFirstRead) return Promise.resolve();
    if (!seedPromise) {
      seedPromise = seedSampleEventsIfEmpty(db).catch((err) => {
        console.error('Sample event seeding error:', err);
        seedPromise = null;
      });
    }
    return seedPromise;
  };

  app.get('/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      status: 'up',
      dbMode: db.mode,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, dbMode: db.mode });
  });

  // --- Auth ---
  app.post(
    '/api/auth/signup',
    asyncHandler(async (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const name = String(req.body?.name || '').trim();
      const password = String(req.body?.password || '');

      if (!email || !email.includes('@')) {
        throw new AppError(400, 'Valid email is required');
      }
      if (!name) {
        throw new AppError(400, 'Name is required');
      }
      if (password.length < 6) {
        throw new AppError(400, 'Password must be at least 6 characters');
      }

      const passwordHash = hashPassword(password);
      try {
        const { rows } = await db.query(
          `
          INSERT INTO users (email, name, password_hash)
          VALUES ($1, $2, $3)
          RETURNING id, email, name, created_at
          `,
          [email, name, passwordHash]
        );
        const user = rows[0];
        const token = signToken(user);
        return res.status(201).json({ token, user });
      } catch (err) {
        if (err.code === '23505') {
          throw new AppError(409, 'An account with this email already exists');
        }
        throw err;
      }
    })
  );

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const email = String(req.body?.email || '').trim().toLowerCase();
      const password = String(req.body?.password || '');

      if (!email || !password) {
        throw new AppError(400, 'Email and password are required');
      }

      const { rows } = await db.query(
        `SELECT id, email, name, password_hash, created_at FROM users WHERE email = $1`,
        [email]
      );
      if (rows.length === 0 || !verifyPassword(password, rows[0].password_hash)) {
        throw new AppError(401, 'Invalid email or password');
      }

      const { password_hash: _, ...user } = rows[0];
      const token = signToken(user);
      return res.json({ token, user });
    })
  );

  app.post(
    '/api/auth/oauth',
    asyncHandler(async (req, res) => {
      const provider = String(req.body?.provider || '').trim().toLowerCase();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const name = String(req.body?.name || '').trim();

      if (!['google', 'facebook'].includes(provider)) {
        throw new AppError(400, 'Unsupported OAuth provider');
      }
      if (!email || !email.includes('@')) {
        throw new AppError(400, 'Valid email is required');
      }

      const existing = await db.query(
        `SELECT id, email, name, created_at FROM users WHERE email = $1`,
        [email]
      );

      let user;
      if (existing.rowCount > 0) {
        user = existing.rows[0];
      } else {
        const displayName = name || email.split('@')[0];
        const randomPassHash = hashPassword(`${provider}-${Date.now()}-${Math.random()}`);
        const inserted = await db.query(
          `
          INSERT INTO users (email, name, password_hash)
          VALUES ($1, $2, $3)
          RETURNING id, email, name, created_at
          `,
          [email, displayName, randomPassHash]
        );
        user = inserted.rows[0];
      }

      const token = signToken(user);
      return res.json({ token, user, provider });
    })
  );

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // --- Events ---
  app.get(
    '/api/events',
    requireAuth,
    asyncHandler(async (_req, res) => {
      await ensureSeeded();
      const events = await listEvents(db);
      res.json({ events });
    })
  );

  app.post(
    '/api/events',
    requireAuth,
    asyncHandler(async (req, res) => {
      const event = await createEvent(db, {
        organizerId: req.user.id,
        name: req.body?.name,
        description: req.body?.description,
        capacity: req.body?.capacity,
      });
      res.status(201).json({ event });
    })
  );

  app.get(
    '/api/events/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      assertUuid(req.params.id, 'event ID');
      const event = await getEvent(db, req.params.id);
      if (!event) throw new AppError(404, 'Event not found');
      res.json({ event });
    })
  );

  // --- Holds ---
  app.post(
    '/api/events/:id/holds',
    requireAuth,
    asyncHandler(async (req, res) => {
      assertUuid(req.params.id, 'event ID');
      const result = await placeHold(db, {
        eventId: req.params.id,
        userId: req.user.id,
        seats: req.body?.seats,
        ttlSeconds: req.body?.ttlSeconds,
      });
      res.status(201).json(result);
    })
  );

  app.post(
    '/api/holds/:id/confirm',
    requireAuth,
    asyncHandler(async (req, res) => {
      assertUuid(req.params.id, 'hold ID');
      const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey;
      const result = await confirmHold(db, {
        holdId: req.params.id,
        userId: req.user.id,
        idempotencyKey,
      });
      res.status(result.idempotentReplay ? 200 : 201).json(result);
    })
  );

  app.post(
    '/api/holds/:id/cancel',
    requireAuth,
    asyncHandler(async (req, res) => {
      assertUuid(req.params.id, 'hold ID');
      const result = await cancelHold(db, {
        holdId: req.params.id,
        userId: req.user.id,
      });
      res.json(result);
    })
  );

  app.delete(
    '/api/holds/:id',
    requireAuth,
    asyncHandler(async (req, res) => {
      assertUuid(req.params.id, 'hold ID');
      const result = await cancelHold(db, {
        holdId: req.params.id,
        userId: req.user.id,
      });
      res.json(result);
    })
  );

  // --- Bookings ---
  app.post(
    '/api/bookings/:id/cancel',
    requireAuth,
    asyncHandler(async (req, res) => {
      assertUuid(req.params.id, 'booking ID');
      const result = await cancelBooking(db, {
        bookingId: req.params.id,
        userId: req.user.id,
      });
      res.json(result);
    })
  );

  app.get(
    '/api/me/bookings',
    requireAuth,
    asyncHandler(async (req, res) => {
      const data = await getMyHoldsAndBookings(db, req.user.id);
      res.json(data);
    })
  );

  // --- Static Frontend ---
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(express.static(publicDir));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  // --- Error Handler ---
  app.use((err, _req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Unhandled error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
