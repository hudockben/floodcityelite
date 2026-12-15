import { sql } from "@/lib/db";
import { currentTenant } from "@/lib/tenant";
import { ensureTeamsSchema } from "../teams/schema";

// Ensure the `schedule_events` table exists before the Schedules tab reads or
// writes it. Like the Teams tab's schema helper, this lets the feature work on
// a database that was set up before the table existed (e.g. a deployed Neon DB)
// without a separate migration step. The DDL mirrors db/schema.sql and
// db/setup.mjs and is idempotent.
//
// Memoized per server instance and per organization: the DDL runs once per cold
// start per organization. The key matters because each organization has its own
// database — provision() runs against whichever one the request belongs to, so a
// single shared memo would let the organization that happened to warm the
// instance provision itself and hand every later request from the other one an
// already-resolved promise, skipping its DDL (and the widened status CHECK and
// attendance clean-up below) entirely. If a provision fails (e.g. a transient
// connection error), only that organization's memo is cleared, so it can retry
// on a later request without re-running the other's.
const ensured = new Map<string, Promise<void>>();

export async function ensureSchedulesSchema(): Promise<void> {
  const { code } = await currentTenant();
  let pending = ensured.get(code);
  if (!pending) {
    pending = provision().catch((err) => {
      ensured.delete(code);
      throw err;
    });
    ensured.set(code, pending);
  }
  return pending;
}

async function provision(): Promise<void> {
  // schedule_events references teams(id), so make sure teams (and its parent
  // companies) exist first.
  await ensureTeamsSchema();

  const db = sql();

  await db`
    CREATE TABLE IF NOT EXISTS schedule_events (
      id              SERIAL PRIMARY KEY,
      team_id         INTEGER       NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
      event_host      VARCHAR(160),
      event_date      DATE,
      event_end_date  DATE,
      event_name      VARCHAR(200)  NOT NULL,
      location        VARCHAR(200),
      cost            NUMERIC(10, 2),
      payment_type    VARCHAR(16)
                        CHECK (payment_type IN ('cash', 'check', 'venmo', 'credit', 'other')),
      check_number    VARCHAR(40),
      paid_on         DATE,
      notes           TEXT,
      status          VARCHAR(32)   NOT NULL DEFAULT 'registered'
                        CHECK (status IN ('registered', 'payment_requested', 'paid',
                                          'waitlisted', 'rainout', 'refund')),
      created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
      updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now()
    )
  `;

  await db`CREATE INDEX IF NOT EXISTS idx_schedule_events_team_id ON schedule_events (team_id)`;

  // Add the tournament end date to databases whose schedule_events table
  // predates it. Nullable and idempotent, mirroring db/setup.mjs.
  await db`ALTER TABLE schedule_events ADD COLUMN IF NOT EXISTS event_end_date DATE`;

  // Widen the status CHECK to allow the Rain Out / Refund / Payment Requested
  // options on databases created before they existed. Postgres names an unnamed
  // inline column CHECK <table>_<column>_check, so drop that and re-add the full
  // option list.
  //
  // The column has to grow first: it was VARCHAR(16) and 'payment_requested' is
  // 17 characters, so on an older database the CHECK would pass and the INSERT
  // would still fail on the length. Widening is metadata-only and re-runnable.
  await db`ALTER TABLE schedule_events ALTER COLUMN status TYPE VARCHAR(32)`;
  await db`ALTER TABLE schedule_events DROP CONSTRAINT IF EXISTS schedule_events_status_check`;
  await db`
    ALTER TABLE schedule_events
      ADD CONSTRAINT schedule_events_status_check
      CHECK (status IN ('registered', 'payment_requested', 'paid',
                        'waitlisted', 'rainout', 'refund'))
  `;

  // Payment tracking on the event row: how the entry fee was settled, the
  // check number when it went out by check, and the date it was paid. Added
  // here (nullable, idempotent) so a database whose schedule_events predates
  // them picks them up on the next cold start, mirroring db/setup.mjs. The
  // CHECK is dropped and re-added by name so this is safe to run every time.
  await db`ALTER TABLE schedule_events ADD COLUMN IF NOT EXISTS payment_type VARCHAR(16)`;
  await db`ALTER TABLE schedule_events ADD COLUMN IF NOT EXISTS check_number VARCHAR(40)`;
  await db`ALTER TABLE schedule_events ADD COLUMN IF NOT EXISTS paid_on DATE`;
  await db`ALTER TABLE schedule_events DROP CONSTRAINT IF EXISTS schedule_events_payment_type_check`;
  await db`
    ALTER TABLE schedule_events
      ADD CONSTRAINT schedule_events_payment_type_check
      CHECK (payment_type IN ('cash', 'check', 'venmo', 'credit', 'other'))
  `;

  // Free-text notes on an event (hotel block, gate fee, who's driving…).
  // Nullable and idempotent, so a database whose schedule_events predates it
  // picks it up on the next cold start, mirroring db/setup.mjs.
  await db`ALTER TABLE schedule_events ADD COLUMN IF NOT EXISTS notes TEXT`;

  // Event groups (playing-time rotation). One row per (event, player) that has
  // been explicitly decided; a player is attending an event unless a row marks
  // them attending = false. Storing only the decisions keeps the common case
  // (bench a few players) cheap and lets a new event default to the full
  // roster. Cascades from both the event and the player.
  await db`
    CREATE TABLE IF NOT EXISTS event_attendance (
      id          SERIAL PRIMARY KEY,
      event_id    INTEGER     NOT NULL REFERENCES schedule_events(id) ON DELETE CASCADE,
      player_id   INTEGER     NOT NULL REFERENCES players(id) ON DELETE CASCADE,
      attending   BOOLEAN     NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (event_id, player_id)
    )
  `;

  await db`CREATE INDEX IF NOT EXISTS idx_event_attendance_event_id ON event_attendance (event_id)`;
  await db`CREATE INDEX IF NOT EXISTS idx_event_attendance_player_id ON event_attendance (player_id)`;

  // Which standing roster groups play a given event. When a coach picks, say,
  // Groups 1 & 2 for a weekend, those group numbers are stored here and drive
  // who's attending (players whose roster_group is selected play; the rest
  // sit), leaving event_attendance to hold only per-player exceptions. An event
  // with no rows keeps the legacy "whole roster attends unless benched"
  // behaviour. Cascades when the event is removed.
  await db`
    CREATE TABLE IF NOT EXISTS event_groups (
      id            SERIAL      PRIMARY KEY,
      event_id      INTEGER     NOT NULL REFERENCES schedule_events(id) ON DELETE CASCADE,
      group_number  SMALLINT    NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (event_id, group_number)
    )
  `;

  await db`CREATE INDEX IF NOT EXISTS idx_event_groups_event_id ON event_groups (event_id)`;

  // Normalise redundant attendance rows left by the earlier per-player toggle.
  // The old code persisted an attending = true row whenever a coach re-included
  // a benched player, and hid those rows by only reading attending = false — so
  // they were harmless then. Now that a stored row overrides the group baseline,
  // a stale true row would wrongly force a player to attend once their team
  // starts picking groups. Drop the redundant ones: on an event with no group
  // selection the baseline is "everyone attends", so an attending = true row
  // equals the baseline and removing it changes no resolved attendance. Real
  // "bring an out-of-group player in" exceptions live on events that DO have a
  // group selection and are left untouched. Safe to run every cold start — new
  // writes never create a redundant true row (setAttendanceAction drops a row
  // that matches the baseline), so this only ever clears the legacy backlog.
  await db`
    DELETE FROM event_attendance a
    WHERE a.attending = true
      AND NOT EXISTS (
        SELECT 1 FROM event_groups g WHERE g.event_id = a.event_id
      )
  `;
}
