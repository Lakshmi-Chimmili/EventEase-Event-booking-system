# EventEase — Limited-Capacity Event Booking System

A concurrency-safe event booking backend and frontend built with **Node.js**, **Express**, and **PostgreSQL** (with zero-config persisted `@electric-sql/pglite` fallback for local development and testing).

## How the Guarantees (G1–G5) Are Enforced

- **G1 — No oversell, ever (Database Guarantee)**
  - Every hold acquisition runs inside a database transaction (`BEGIN` ... `COMMIT`), acquires a row-level lock on the event (`SELECT ... FROM events WHERE id = $1 FOR UPDATE`), and executes an atomic conditional update:
    `UPDATE events SET remaining_seats = remaining_seats - $2 WHERE id = $1 AND remaining_seats >= $2`.
  - The `events` table also enforces `CHECK (remaining_seats >= 0 AND remaining_seats <= capacity)`.
  - All transactions lock tables in deterministic order (`events` -> `holds` -> `bookings`) to prevent deadlocks.

- **G2 — Holds release themselves**
  - **Lazy expiry**: Before reading event availability, placing a hold, confirming, or cancelling, `expireHoldsForEvent` atomically marks expired `ACTIVE` holds as `EXPIRED` and adds their seats back to `events.remaining_seats`.
  - **Background sweeper**: A periodic sweeper (`sweepExpiredHolds`, every 5s) reclaims expired holds across events even when no user is actively viewing them.

- **G3 — Confirm is idempotent**
  - `POST /api/holds/:id/confirm` requires an `Idempotency-Key` header.
  - The `bookings` table enforces `UNIQUE (user_id, idempotency_key)` and `hold_id UNIQUE`.
  - Retrying with the same key returns the stored booking (`200 OK`, `idempotentReplay: true`) without creating a second booking or double-counting seats.

- **G4 — Owners only**
  - Every confirm and cancel endpoint verifies `record.user_id === req.user.id` server-side from the verified JWT and returns `403 Forbidden` if another user attempts to act on it.

- **G5 — The books reconcile**
  - At every point in time: `remaining_seats === capacity - active_holds - confirmed_bookings`.

## Local Setup

```bash
npm install
npm test
npm start
```

Open `http://localhost:3000`.

## Deploying to Render (or Railway / Fly.io + Neon)

1. Push this repository to GitHub.
2. On [Render](https://render.com), choose **New -> Blueprint** and connect your GitHub repo (`render.yaml` provisions both the Node web service and a managed PostgreSQL database).
3. Or deploy to any Node host with `DATABASE_URL` and `JWT_SECRET` set in environment variables.
