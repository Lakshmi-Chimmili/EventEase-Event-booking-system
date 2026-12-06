import { hashPassword } from './auth.js';

const SAMPLE_EVENTS = [
  {
    name: 'Rhythm & Beats Music Festival',
    description: 'Music • Sunset Park, Los Angeles, CA',
    capacity: 80,
  },
  {
    name: 'Symphony Under the Stars',
    description: 'Music • Grand Amphitheater, Los Angeles, CA',
    capacity: 60,
  },
  {
    name: 'Champions League Screening Night',
    description: 'Sports • SkyDome Stadium, Toronto, ON',
    capacity: 50,
  },
  {
    name: 'Culinary Delights Festival',
    description: 'Food & Culinary • Gourmet Plaza, San Francisco, CA',
    capacity: 45,
  },
  {
    name: 'Artistry Unveiled: Modern Art Expo',
    description: 'Art & Design • Vogue Hall, New York, NY',
    capacity: 40,
  },
  {
    name: 'Runway Revolution Showcase',
    description: 'Fashion • Spring Trends Runway Hall',
    capacity: 35,
  },
  {
    name: 'Tech Future Expo',
    description: 'Technology • Innovation Panel Center',
    capacity: 100,
  },
  {
    name: 'Global Wellness Summit',
    description: 'Wellness • Harmony Retreat Pavilion',
    capacity: 55,
  },
  {
    name: 'Echo Beats Live Concert',
    description: 'Music • Echo Arena Downtown',
    capacity: 70,
  },
];

export async function seedSampleEventsIfEmpty(db) {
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

  const { rows: existingEvents } = await db.query(`SELECT name FROM events`);
  const existingNames = new Set(existingEvents.map((e) => e.name));

  for (const ev of SAMPLE_EVENTS) {
    if (existingNames.has(ev.name)) continue;
    await db.query(
      `INSERT INTO events (organizer_id, name, description, capacity, remaining_seats)
       VALUES ($1, $2, $3, $4, $4)`,
      [organizerId, ev.name, ev.description, ev.capacity]
    );
  }
}
