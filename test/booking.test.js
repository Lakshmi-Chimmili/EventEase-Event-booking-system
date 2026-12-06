import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/db.js';
import { createApp } from '../src/app.js';
import { sweepExpiredHolds } from '../src/bookingService.js';

let db;
let server;
let baseUrl;

async function req(path, { method = 'GET', token, body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function signupUser(email, name, password = 'password123') {
  const res = await req('/api/auth/signup', {
    method: 'POST',
    body: { email, name, password },
  });
  assert.equal(res.status, 201, `Signup failed: ${JSON.stringify(res.data)}`);
  return res.data;
}

function assertReconciled(event) {
  assert.equal(
    event.remaining_seats,
    event.capacity - event.active_holds - event.confirmed_bookings,
    `Books did not reconcile for event ${event.id}: remaining=${event.remaining_seats}, cap=${event.capacity}, active=${event.active_holds}, confirmed=${event.confirmed_bookings}`
  );
}

describe('EventEase Booking Guarantees (G1-G5)', { skip: !process.env.DATABASE_URL && 'DATABASE_URL not set' }, () => {
  before(async () => {
    db = await createDatabase();
    const app = createApp(db);
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
  });

  it('requires authentication for protected endpoints', async () => {
    const res = await req('/api/events');
    assert.equal(res.status, 401);
  });

  it('G1: never oversells under concurrent hold rush', async () => {
    const organizer = await signupUser('org-g1@example.com', 'Organizer G1');
    const evRes = await req('/api/events', {
      method: 'POST',
      token: organizer.token,
      body: { name: 'G1 Rush Concert', capacity: 5 },
    });
    assert.equal(evRes.status, 201);
    const eventId = evRes.data.event.id;

    // Create 10 users and fire 20 concurrent hold requests for 1 seat each
    const users = await Promise.all(
      Array.from({ length: 10 }, (_, i) => signupUser(`rush-${i}@example.com`, `Rusher ${i}`))
    );

    const attempts = Array.from({ length: 20 }, (_, i) =>
      req(`/api/events/${eventId}/holds`, {
        method: 'POST',
        token: users[i % users.length].token,
        body: { seats: 1, ttlSeconds: 120 },
      })
    );

    const results = await Promise.all(attempts);
    const succeeded = results.filter((r) => r.status === 201);
    const conflicted = results.filter((r) => r.status === 409);

    assert.equal(succeeded.length, 5, 'Exactly 5 seats should be held');
    assert.equal(conflicted.length, 15, 'Remaining 15 requests should fail with 409');

    const check = await req(`/api/events/${eventId}`, { token: organizer.token });
    assert.equal(check.data.event.remaining_seats, 0);
    assert.equal(check.data.event.active_holds, 5);
    assert.equal(check.data.event.confirmed_bookings, 0);
    assertReconciled(check.data.event);
  });

  it('G2: holds release themselves when TTL expires', async () => {
    const user = await signupUser('user-g2@example.com', 'User G2');
    const evRes = await req('/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'G2 Expiring Bus', capacity: 3 },
    });
    const eventId = evRes.data.event.id;

    const holdRes = await req(`/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { seats: 3, ttlSeconds: 1 },
    });
    assert.equal(holdRes.status, 201);
    const holdId = holdRes.data.hold.id;

    // Immediately sold out
    const failHold = await req(`/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { seats: 1 },
    });
    assert.equal(failHold.status, 409);

    // Wait for 1s TTL to lapse
    await new Promise((r) => setTimeout(r, 1250));

    // Sweeper or lazy expiry on read should release the 3 seats
    await sweepExpiredHolds(db);
    const evAfter = await req(`/api/events/${eventId}`, { token: user.token });
    assert.equal(evAfter.data.event.remaining_seats, 3);
    assert.equal(evAfter.data.event.active_holds, 0);
    assertReconciled(evAfter.data.event);

    // Confirming the expired hold must fail
    const confirmExpired = await req(`/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'expired-key-1' },
    });
    assert.equal(confirmExpired.status, 409);

    // Seats are bookable again
    const newHold = await req(`/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { seats: 2, ttlSeconds: 60 },
    });
    assert.equal(newHold.status, 201);
  });

  it('G3: confirm is idempotent with the same Idempotency-Key', async () => {
    const user = await signupUser('user-g3@example.com', 'User G3');
    const evRes = await req('/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'G3 Workshop', capacity: 4 },
    });
    const eventId = evRes.data.event.id;

    const holdRes = await req(`/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { seats: 2, ttlSeconds: 120 },
    });
    const holdId = holdRes.data.hold.id;
    const idemKey = 'idem-confirm-abc-123';

    const first = await req(`/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': idemKey },
    });
    assert.equal(first.status, 201);
    assert.equal(first.data.idempotentReplay, false);

    // Retry 5 times concurrently with the same idempotency key
    const retries = await Promise.all(
      Array.from({ length: 5 }, () =>
        req(`/api/holds/${holdId}/confirm`, {
          method: 'POST',
          token: user.token,
          headers: { 'Idempotency-Key': idemKey },
        })
      )
    );

    for (const r of retries) {
      assert.equal(r.status, 200);
      assert.equal(r.data.idempotentReplay, true);
      assert.equal(r.data.booking.id, first.data.booking.id);
    }

    // Confirming the same hold with a DIFFERENT idempotency key must fail (409)
    const diffKey = await req(`/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'different-key-999' },
    });
    assert.equal(diffKey.status, 409);

    const evAfter = await req(`/api/events/${eventId}`, { token: user.token });
    assert.equal(evAfter.data.event.remaining_seats, 2);
    assert.equal(evAfter.data.event.active_holds, 0);
    assert.equal(evAfter.data.event.confirmed_bookings, 2);
    assertReconciled(evAfter.data.event);
  });

  it('G4: enforces owners-only on confirm and cancel server-side', async () => {
    const owner = await signupUser('owner-g4@example.com', 'Owner G4');
    const attacker = await signupUser('attacker-g4@example.com', 'Attacker G4');

    const evRes = await req('/api/events', {
      method: 'POST',
      token: owner.token,
      body: { name: 'G4 Private Event', capacity: 5 },
    });
    const eventId = evRes.data.event.id;

    const holdRes = await req(`/api/events/${eventId}/holds`, {
      method: 'POST',
      token: owner.token,
      body: { seats: 2 },
    });
    const holdId = holdRes.data.hold.id;

    // Attacker tries to confirm or cancel owner's hold
    const atkConfirm = await req(`/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: attacker.token,
      headers: { 'Idempotency-Key': 'atk-key-1' },
    });
    assert.equal(atkConfirm.status, 403);

    const atkCancelHold = await req(`/api/holds/${holdId}/cancel`, {
      method: 'POST',
      token: attacker.token,
    });
    assert.equal(atkCancelHold.status, 403);

    // Owner confirms hold
    const ownerConfirm = await req(`/api/holds/${holdId}/confirm`, {
      method: 'POST',
      token: owner.token,
      headers: { 'Idempotency-Key': 'owner-key-1' },
    });
    assert.equal(ownerConfirm.status, 201);
    const bookingId = ownerConfirm.data.booking.id;

    // Attacker tries to cancel owner's booking
    const atkCancelBooking = await req(`/api/bookings/${bookingId}/cancel`, {
      method: 'POST',
      token: attacker.token,
    });
    assert.equal(atkCancelBooking.status, 403);

    // Attacker's My Bookings does not contain owner's hold or booking
    const atkMine = await req('/api/me/bookings', { token: attacker.token });
    assert.equal(atkMine.data.holds.length, 0);
    assert.equal(atkMine.data.bookings.length, 0);
  });

  it('G5: books reconcile across hold, confirm, cancel hold, and cancel booking', async () => {
    const user = await signupUser('user-g5@example.com', 'User G5');
    const evRes = await req('/api/events', {
      method: 'POST',
      token: user.token,
      body: { name: 'G5 Reconciliation Event', capacity: 10 },
    });
    const eventId = evRes.data.event.id;

    // Hold 4 seats (remaining: 6)
    const h1 = await req(`/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { seats: 4 },
    });
    // Hold 3 seats (remaining: 3)
    const h2 = await req(`/api/events/${eventId}/holds`, {
      method: 'POST',
      token: user.token,
      body: { seats: 3 },
    });

    let check = await req(`/api/events/${eventId}`, { token: user.token });
    assert.equal(check.data.event.remaining_seats, 3);
    assert.equal(check.data.event.active_holds, 7);
    assertReconciled(check.data.event);

    // Confirm h1 (4 seats)
    const b1 = await req(`/api/holds/${h1.data.hold.id}/confirm`, {
      method: 'POST',
      token: user.token,
      headers: { 'Idempotency-Key': 'g5-k1' },
    });
    assert.equal(b1.status, 201);

    // Cancel h2 (3 seats)
    const c2 = await req(`/api/holds/${h2.data.hold.id}/cancel`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(c2.status, 200);

    check = await req(`/api/events/${eventId}`, { token: user.token });
    assert.equal(check.data.event.remaining_seats, 6);
    assert.equal(check.data.event.active_holds, 0);
    assert.equal(check.data.event.confirmed_bookings, 4);
    assertReconciled(check.data.event);

    // Cancel booking b1 (4 seats) -> all 10 seats restored
    const cb1 = await req(`/api/bookings/${b1.data.booking.id}/cancel`, {
      method: 'POST',
      token: user.token,
    });
    assert.equal(cb1.status, 200);

    check = await req(`/api/events/${eventId}`, { token: user.token });
    assert.equal(check.data.event.remaining_seats, 10);
    assert.equal(check.data.event.active_holds, 0);
    assert.equal(check.data.event.confirmed_bookings, 0);
    assertReconciled(check.data.event);
  });
});
