# PROMPTS.md — AI Collaboration Log

This log records how AI was used during development, what mistakes were caught, and how they were resolved.

## 1. Initial Architecture & Database Guarantees
- **Prompt / Goal**: Design a PostgreSQL schema and transaction flow for limited-capacity event booking that enforces G1–G5 at the database level.
- **What worked**: Using `SELECT ... FOR UPDATE` on `events` + conditional `UPDATE ... WHERE remaining_seats >= $2` + `CHECK (remaining_seats >= 0 AND remaining_seats <= capacity)`, plus `UNIQUE (user_id, idempotency_key)` on `bookings`.
- **Mistake caught**: The initial schema included `CREATE EXTENSION IF NOT EXISTS pgcrypto;` for `gen_random_uuid()`. When running the test suite against PostgreSQL/PGlite, it failed with `extension "pgcrypto" is not available (0A000)`. Since PostgreSQL 13+ provides `gen_random_uuid()` natively in core without any extension, removing `CREATE EXTENSION IF NOT EXISTS pgcrypto;` fixed the schema across both PGlite and hosted Postgres.

## 2. Lock Ordering & Deadlock Prevention
- **Design check**: If `confirmHold` or `cancelHold` locked `holds` before `events`, while `placeHold` locked `events` before `holds`, concurrent requests could deadlock.
- **Fix**: Read `hold.event_id` without a lock first, then always acquire locks in the order `events` -> `holds` -> `bookings`.

## 3. Add Your Next Steps Here
- *(Document any deployment issues, load-testing observations against your hosted PostgreSQL instance, or UI/UX tweaks you make before submitting.)*
