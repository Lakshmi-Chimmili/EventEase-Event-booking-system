export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const DEFAULT_HOLD_TTL_SECONDS = Number(process.env.HOLD_TTL_SECONDS || 120);

/**
 * Expires any ACTIVE holds for `eventId` whose `expires_at <= now()`,
 * returning their seats to `events.remaining_seats`.
 * Caller MUST already hold `FOR UPDATE` lock on `events` row `eventId`.
 */
export async function expireHoldsForEvent(client, eventId) {
  const result = await client.query(
    `
    WITH expired AS (
      UPDATE holds
      SET status = 'EXPIRED', updated_at = now()
      WHERE event_id = $1
        AND status = 'ACTIVE'
        AND expires_at <= now()
      RETURNING seats
    ),
    total AS (
      SELECT COALESCE(SUM(seats), 0)::int AS released_seats FROM expired
    )
    UPDATE events
    SET remaining_seats = remaining_seats + total.released_seats
    FROM total
    WHERE events.id = $1 AND total.released_seats > 0
    RETURNING events.remaining_seats
    `,
    [eventId]
  );
  return result.rowCount > 0 ? result.rows[0].remaining_seats : null;
}

/**
 * Sweeps all events that currently have expired ACTIVE holds.
 * Locks each event row in deterministic `event_id` order to avoid deadlocks.
 */
export async function sweepExpiredHolds(db) {
  const { rows } = await db.query(
    `
    SELECT DISTINCT event_id
    FROM holds
    WHERE status = 'ACTIVE' AND expires_at <= now()
    ORDER BY event_id
    `
  );

  let sweptEvents = 0;
  for (const row of rows) {
    await db.withTransaction(async (client) => {
      await client.query(`SELECT id FROM events WHERE id = $1 FOR UPDATE`, [row.event_id]);
      const updated = await expireHoldsForEvent(client, row.event_id);
      if (updated !== null) sweptEvents += 1;
    });
  }
  return sweptEvents;
}

export async function createEvent(db, { organizerId, name, description = '', capacity }) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cap = Number(capacity);
  if (!cleanName) throw new AppError(400, 'Event name is required');
  if (!Number.isInteger(cap) || cap <= 0) {
    throw new AppError(400, 'Capacity must be a positive integer');
  }

  const { rows } = await db.query(
    `
    INSERT INTO events (organizer_id, name, description, capacity, remaining_seats)
    VALUES ($1, $2, $3, $4, $4)
    RETURNING *
    `,
    [organizerId, cleanName, String(description || '').trim(), cap]
  );
  return rows[0];
}

export async function listEvents(db) {
  await sweepExpiredHolds(db);

  const { rows } = await db.query(
    `
    SELECT
      e.*,
      u.name AS organizer_name,
      COALESCE(h.active_holds, 0)::int AS active_holds,
      COALESCE(b.confirmed_bookings, 0)::int AS confirmed_bookings
    FROM events e
    JOIN users u ON u.id = e.organizer_id
    LEFT JOIN (
      SELECT event_id, SUM(seats) AS active_holds
      FROM holds
      WHERE status = 'ACTIVE' AND expires_at > now()
      GROUP BY event_id
    ) h ON h.event_id = e.id
    LEFT JOIN (
      SELECT event_id, SUM(seats) AS confirmed_bookings
      FROM bookings
      WHERE status = 'CONFIRMED'
      GROUP BY event_id
    ) b ON b.event_id = e.id
    ORDER BY e.created_at DESC
    `
  );
  return rows;
}

export async function getEvent(db, eventId) {
  return db.withTransaction(async (client) => {
    const lockRes = await client.query(`SELECT id FROM events WHERE id = $1 FOR UPDATE`, [eventId]);
    if (lockRes.rowCount === 0) return null;

    await expireHoldsForEvent(client, eventId);

    const { rows } = await client.query(
      `
      SELECT
        e.*,
        u.name AS organizer_name,
        COALESCE(h.active_holds, 0)::int AS active_holds,
        COALESCE(b.confirmed_bookings, 0)::int AS confirmed_bookings
      FROM events e
      JOIN users u ON u.id = e.organizer_id
      LEFT JOIN (
        SELECT event_id, SUM(seats) AS active_holds
        FROM holds
        WHERE status = 'ACTIVE' AND expires_at > now()
        GROUP BY event_id
      ) h ON h.event_id = e.id
      LEFT JOIN (
        SELECT event_id, SUM(seats) AS confirmed_bookings
        FROM bookings
        WHERE status = 'CONFIRMED'
        GROUP BY event_id
      ) b ON b.event_id = e.id
      WHERE e.id = $1
      `,
      [eventId]
    );
    return rows[0] || null;
  });
}

export async function placeHold(db, { eventId, userId, seats, ttlSeconds = DEFAULT_HOLD_TTL_SECONDS }) {
  const seatCount = Number(seats);
  const ttl = Number(ttlSeconds);

  if (!Number.isInteger(seatCount) || seatCount <= 0) {
    throw new AppError(400, 'Seats must be a positive integer');
  }
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 3600) {
    throw new AppError(400, 'TTL must be between 1 and 3600 seconds');
  }

  return db.withTransaction(async (client) => {
    // 1. Lock the event row first (consistent lock order: events -> holds -> bookings)
    const eventRes = await client.query(
      `SELECT id, capacity, remaining_seats FROM events WHERE id = $1 FOR UPDATE`,
      [eventId]
    );
    if (eventRes.rowCount === 0) {
      throw new AppError(404, 'Event not found');
    }

    // 2. Reclaim any expired holds for this event inside the same transaction
    await expireHoldsForEvent(client, eventId);

    // 3. Atomic conditional decrement guarded by DB row lock + WHERE remaining_seats >= $2 + CHECK constraint
    const decRes = await client.query(
      `
      UPDATE events
      SET remaining_seats = remaining_seats - $2
      WHERE id = $1 AND remaining_seats >= $2
      RETURNING remaining_seats
      `,
      [eventId, seatCount]
    );

    if (decRes.rowCount === 0) {
      throw new AppError(409, 'Not enough seats available');
    }

    // 4. Create the ACTIVE hold with server-computed expiry timestamp
    const holdRes = await client.query(
      `
      INSERT INTO holds (event_id, user_id, seats, status, expires_at)
      VALUES ($1, $2, $3, 'ACTIVE', now() + make_interval(secs => $4))
      RETURNING *
      `,
      [eventId, userId, seatCount, ttl]
    );

    return {
      hold: holdRes.rows[0],
      remaining_seats: decRes.rows[0].remaining_seats,
    };
  });
}

export async function confirmHold(db, { holdId, userId, idempotencyKey }) {
  const key = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  if (!key) {
    throw new AppError(400, 'Idempotency-Key header is required');
  }

  return db.withTransaction(async (client) => {
    // 1. Idempotency check: return stored booking if (user_id, idempotency_key) already exists
    const existingRes = await client.query(
      `SELECT * FROM bookings WHERE user_id = $1 AND idempotency_key = $2`,
      [userId, key]
    );
    if (existingRes.rowCount > 0) {
      const existing = existingRes.rows[0];
      if (existing.hold_id !== holdId) {
        throw new AppError(409, 'Idempotency key already used for a different hold');
      }
      return { booking: existing, idempotentReplay: true };
    }

    // 2. Read hold metadata to check existence, ownership, and get event_id for lock ordering
    const metaRes = await client.query(
      `SELECT id, event_id, user_id FROM holds WHERE id = $1`,
      [holdId]
    );
    if (metaRes.rowCount === 0) {
      throw new AppError(404, 'Hold not found');
    }
    const meta = metaRes.rows[0];
    if (meta.user_id !== userId) {
      throw new AppError(403, 'Forbidden: you do not own this hold');
    }

    // 3. Lock event row first, expire stale holds, then lock hold row
    await client.query(`SELECT id FROM events WHERE id = $1 FOR UPDATE`, [meta.event_id]);
    await expireHoldsForEvent(client, meta.event_id);

    const holdRes = await client.query(`SELECT * FROM holds WHERE id = $1 FOR UPDATE`, [holdId]);
    const hold = holdRes.rows[0];

    if (hold.status === 'CONFIRMED') {
      throw new AppError(409, 'Hold is already confirmed');
    }
    if (hold.status === 'EXPIRED') {
      throw new AppError(409, 'Hold has expired');
    }
    if (hold.status === 'CANCELLED') {
      throw new AppError(409, 'Hold was cancelled');
    }

    // 4. Transition hold to CONFIRMED and insert booking
    await client.query(
      `UPDATE holds SET status = 'CONFIRMED', updated_at = now() WHERE id = $1`,
      [hold.id]
    );

    const insertRes = await client.query(
      `
      INSERT INTO bookings (hold_id, event_id, user_id, seats, status, idempotency_key)
      VALUES ($1, $2, $3, $4, 'CONFIRMED', $5)
      ON CONFLICT (user_id, idempotency_key) DO NOTHING
      RETURNING *
      `,
      [hold.id, hold.event_id, userId, hold.seats, key]
    );

    if (insertRes.rowCount === 0) {
      const replayRes = await client.query(
        `SELECT * FROM bookings WHERE user_id = $1 AND idempotency_key = $2`,
        [userId, key]
      );
      return { booking: replayRes.rows[0], idempotentReplay: true };
    }

    return { booking: insertRes.rows[0], idempotentReplay: false };
  });
}

export async function cancelHold(db, { holdId, userId }) {
  return db.withTransaction(async (client) => {
    const metaRes = await client.query(
      `SELECT id, event_id, user_id FROM holds WHERE id = $1`,
      [holdId]
    );
    if (metaRes.rowCount === 0) {
      throw new AppError(404, 'Hold not found');
    }
    const meta = metaRes.rows[0];
    if (meta.user_id !== userId) {
      throw new AppError(403, 'Forbidden: you do not own this hold');
    }

    await client.query(`SELECT id FROM events WHERE id = $1 FOR UPDATE`, [meta.event_id]);
    await expireHoldsForEvent(client, meta.event_id);

    const holdRes = await client.query(`SELECT * FROM holds WHERE id = $1 FOR UPDATE`, [holdId]);
    const hold = holdRes.rows[0];

    if (hold.status !== 'ACTIVE') {
      throw new AppError(409, `Cannot cancel hold with status ${hold.status}`);
    }

    const updatedHoldRes = await client.query(
      `UPDATE holds SET status = 'CANCELLED', updated_at = now() WHERE id = $1 RETURNING *`,
      [hold.id]
    );

    const eventRes = await client.query(
      `
      UPDATE events
      SET remaining_seats = remaining_seats + $2
      WHERE id = $1
      RETURNING remaining_seats
      `,
      [hold.event_id, hold.seats]
    );

    return {
      hold: updatedHoldRes.rows[0],
      remaining_seats: eventRes.rows[0].remaining_seats,
    };
  });
}

export async function cancelBooking(db, { bookingId, userId }) {
  return db.withTransaction(async (client) => {
    const metaRes = await client.query(
      `SELECT id, event_id, user_id FROM bookings WHERE id = $1`,
      [bookingId]
    );
    if (metaRes.rowCount === 0) {
      throw new AppError(404, 'Booking not found');
    }
    const meta = metaRes.rows[0];
    if (meta.user_id !== userId) {
      throw new AppError(403, 'Forbidden: you do not own this booking');
    }

    await client.query(`SELECT id FROM events WHERE id = $1 FOR UPDATE`, [meta.event_id]);

    const bookingRes = await client.query(`SELECT * FROM bookings WHERE id = $1 FOR UPDATE`, [bookingId]);
    const booking = bookingRes.rows[0];

    if (booking.status !== 'CONFIRMED') {
      throw new AppError(409, 'Booking is already cancelled');
    }

    const updatedBookingRes = await client.query(
      `UPDATE bookings SET status = 'CANCELLED', updated_at = now() WHERE id = $1 RETURNING *`,
      [booking.id]
    );

    const eventRes = await client.query(
      `
      UPDATE events
      SET remaining_seats = remaining_seats + $2
      WHERE id = $1
      RETURNING remaining_seats
      `,
      [booking.event_id, booking.seats]
    );

    return {
      booking: updatedBookingRes.rows[0],
      remaining_seats: eventRes.rows[0].remaining_seats,
    };
  });
}

export async function getMyHoldsAndBookings(db, userId) {
  await sweepExpiredHolds(db);

  const [holdsRes, bookingsRes] = await Promise.all([
    db.query(
      `
      SELECT h.*, e.name AS event_name, e.capacity AS event_capacity, e.remaining_seats AS event_remaining_seats
      FROM holds h
      JOIN events e ON e.id = h.event_id
      WHERE h.user_id = $1
      ORDER BY h.created_at DESC
      `,
      [userId]
    ),
    db.query(
      `
      SELECT b.*, e.name AS event_name, e.capacity AS event_capacity, e.remaining_seats AS event_remaining_seats
      FROM bookings b
      JOIN events e ON e.id = b.event_id
      WHERE b.user_id = $1
      ORDER BY b.created_at DESC
      `,
      [userId]
    ),
  ]);

  return {
    holds: holdsRes.rows,
    bookings: bookingsRes.rows,
  };
}
