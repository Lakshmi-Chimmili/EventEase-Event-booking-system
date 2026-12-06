import { hashPassword } from './auth.js';

const SAMPLE_EVENTS = [
  {
    name: 'Symphony Under the Stars',
    description: 'Music • Sunset Park Amphitheater, Los Angeles',
    capacity: 60,
  },
  {
    name: 'Champions League Screening Night',
    description: 'Sports • SkyDome Arena Lounge, Toronto',
    capacity: 40,
  },
  {
    name: 'Culinary Delights Festival',
    description: 'Food & Culinary • Gourmet Plaza, San Francisco',
    capacity: 50,
  },
  {
    name: 'Artistry Unveiled: Modern Art Expo',
    description: 'Art & Design • Vogue Hall, New York',
    capacity: 30,
  },
];

export async function seedSampleEventsIfEmpty(db) {
  const { rows: countRows } = await db.query(`SELECT COUNT(*)::int AS cnt FROM events`);
  if (countRows[0].cnt > 0) return;

  const email = 'organizer@eventease.local';
  let organizerId;

  const existingUser = await db.query(`SELECT id FROM users WHERE email = $1`, [email]);
  if (existingUser.rowCount > 0) {
    organizerId = existingUser.rows[0].id;
  } else {
    const inserted = await db.query(
      `INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id`,
      [email, 'EventEase Curated', hashPassword('demo-organizer-pass-123')]
    );
    organizerId = inserted.rows[0].id;
  }

  for (const ev of SAMPLE_EVENTS) {
    await db.query(
      `INSERT INTO events (organizer_id, name, description, capacity, remaining_seats)
       VALUES ($1, $2, $3, $4, $4)`,
      [organizerId, ev.name, ev.description, ev.capacity]
    );
  }
}
