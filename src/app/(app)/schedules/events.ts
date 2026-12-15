// ---------------------------------------------------------------------------
// Schedules tab — shared constants
//
// Plain module (no "use server" / "use client") so it can be imported by both
// the server page/actions and the client forms. Keeping the schedule-event
// column definitions and the status options here keeps the add/edit form
// inputs and the schedule table headers in sync, and keeps the DB values in
// one place. Divisions and the team shape are reused from the Teams tab.
// ---------------------------------------------------------------------------

// The registration status of a scheduled event, as offered in the dropdown.
export type EventStatus =
  | "registered"
  | "payment_requested"
  | "paid"
  | "waitlisted"
  | "rainout"
  | "refund";

// Ordered as the money moves: the spot is held, the entry fee has been asked
// for, the entry fee has gone out. Waitlisted / Rain Out / Refund are the ways
// out of that run and sit after it.
export const STATUSES: { value: EventStatus; label: string }[] = [
  { value: "registered", label: "Registered" },
  { value: "payment_requested", label: "Payment Requested" },
  { value: "paid", label: "Paid" },
  { value: "waitlisted", label: "Waitlisted" },
  { value: "rainout", label: "Rain Out" },
  { value: "refund", label: "Refund" },
];

export const DEFAULT_STATUS: EventStatus = "registered";

// Derived from STATUSES so it can never drift from the offered options.
export function isEventStatus(value: string): value is EventStatus {
  return STATUSES.some((s) => s.value === value);
}

export function statusLabel(value: string): string {
  return STATUSES.find((s) => s.value === value)?.label ?? value;
}

/**
 * Whether a scheduled event's cost counts toward the money a team has spent.
 * A "refund" credits the money back, so a refunded event drops out of the
 * Schedules "Total Cost", the Budgets scheduled cost (raising the balance), and
 * the Homeplate at-risk figures. Every other status still counts its cost.
 *
 * Keep this in sync with the SQL that sums scheduled cost, which excludes
 * refunds with `status <> 'refund'`.
 */
export function eventCostCounts(status: EventStatus): boolean {
  return status !== "refund";
}

// ---------------------------------------------------------------------------
// Payment tracking
//
// The entry fee's `cost` says what a tournament costs; these say how it was
// settled. All three are optional — an event nobody has paid for yet simply
// leaves them empty — and they're club-internal, so the parent-facing printout
// drops them (see `internal` on EventField).
// ---------------------------------------------------------------------------

// How a tournament's entry fee was paid, as offered in the dropdown. Named
// with the Event prefix to stay distinct from the Payment Tracker tab's own
// (narrower) payment types, which track player dues rather than entry fees.
export type EventPaymentType = "cash" | "check" | "venmo" | "credit" | "other";

export const EVENT_PAYMENT_TYPES: { value: EventPaymentType; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "check", label: "Check" },
  { value: "venmo", label: "Venmo" },
  { value: "credit", label: "Credit" },
  { value: "other", label: "Other" },
];

// Derived from the list so it can never drift from the offered options.
export function isEventPaymentType(value: string): value is EventPaymentType {
  return EVENT_PAYMENT_TYPES.some((t) => t.value === value);
}

export function eventPaymentTypeLabel(value: string): string {
  return EVENT_PAYMENT_TYPES.find((t) => t.value === value)?.label ?? value;
}

// An event/tournament field. `key` is BOTH the form input name and the DB
// column, so the add-event form, the server insert, and the schedule table
// stay aligned. `status` is handled separately (an inline dropdown), so it is
// not part of this list.
export type EventFieldType = "text" | "date" | "money" | "select";

export type EventField = {
  key: string;
  label: string;
  type: EventFieldType;
  placeholder?: string;
  required?: boolean;
  /** Options for a `select` field, in display order. Blank means "not set". */
  options?: { value: string; label: string }[];
  /**
   * A club-internal money column — what the tournament cost and how it was
   * paid. The Schedules tab shows them all; the parent-facing printout drops
   * them (see PARENT_EVENT_FIELDS).
   */
  internal?: boolean;
};

export const EVENT_FIELDS: EventField[] = [
  { key: "event_host", label: "Event Host", type: "text", placeholder: "e.g. USSSA" },
  { key: "event_date", label: "Start Date", type: "date" },
  { key: "event_end_date", label: "End Date", type: "date" },
  {
    key: "event_name",
    label: "Event Name",
    type: "text",
    placeholder: "e.g. Summer Slam",
    required: true,
  },
  { key: "location", label: "Location", type: "text", placeholder: "City, ST" },
  { key: "cost", label: "Cost", type: "money", placeholder: "500.00", internal: true },
  {
    key: "payment_type",
    label: "Payment Type",
    type: "select",
    options: EVENT_PAYMENT_TYPES,
    internal: true,
  },
  {
    key: "check_number",
    label: "Check #",
    type: "text",
    placeholder: "e.g. 1042",
    internal: true,
  },
  { key: "paid_on", label: "Date Paid", type: "date", internal: true },
];

// ---------------------------------------------------------------------------
// Notes
//
// Free-text notes on an event — hotel block, gate fee, who's driving, what the
// director said. Kept out of EVENT_FIELDS on purpose: those drive one table
// column each, and a paragraph doesn't fit a column. Notes get their own
// full-width box in the add/edit forms and an expandable panel under the row.
// Club-internal, like the money columns, so the parent printout leaves them off.
// ---------------------------------------------------------------------------

// Matches the Hotels tab's notes cap: room for a real paragraph, not a novel.
export const EVENT_NOTES_MAX = 2000;

// The columns the parent-facing printout shows: everything except the
// club-internal money ones. A printed schedule is handed to families, so it
// stays to hosts, dates, locations and event names.
export const PARENT_EVENT_FIELDS = EVENT_FIELDS.filter((f) => !f.internal);

// Column index of the money "cost" field within EVENT_FIELDS. The Schedules
// table's "Total Cost" footer row uses it to place the total under the Cost
// column no matter how many fields precede it.
export const COST_FIELD_INDEX = EVENT_FIELDS.findIndex((f) => f.type === "money");

// Header/label for the status dropdown. Shared by the schedule table header
// and the add/edit form field labels so they stay in sync; kept short since
// the dropdown now offers five options.
export const STATUS_HEADER = "Status";

// Schedule table headers, in order: every event field, then the status
// dropdown, then a per-team total. The Actions column has no visible label.
export const SCHEDULE_HEADERS = [
  ...EVENT_FIELDS.map((f) => f.label),
  STATUS_HEADER,
];

// Shape returned by the schedule query (snake_case columns from Postgres).
// `cost` comes back as text (NUMERIC cast to text) so we format it ourselves
// and sum it without floating-point surprises. The three payment columns are
// null until someone records how the entry fee was settled.
export type ScheduleEventRow = {
  id: number;
  team_id: number;
  event_host: string | null;
  event_date: string | null;
  event_end_date: string | null;
  event_name: string;
  location: string | null;
  cost: string | null;
  payment_type: EventPaymentType | null;
  check_number: string | null;
  paid_on: string | null;
  notes: string | null;
  status: EventStatus;
};

// A team as shown in the Schedules tab: the roster count is replaced with the
// number of scheduled events.
export type ScheduleTeamRow = {
  id: number;
  name: string;
  division: string;
  sport: string;
  event_count: number;
  roster_group_count: number;
};

// ---------------------------------------------------------------------------
// Groups / playing-time rotation
//
// Each event can carry a "group" — the subset of the team's roster that's
// attending that tournament. Rather than store a row per (event, player), we
// store only the deviations from the default: a player is attending an event
// unless there's an event_attendance row marking them as not attending. That
// keeps the common case (take most of the roster, bench a few) to a handful of
// rows and means a brand-new event starts with the whole roster attending.
// ---------------------------------------------------------------------------

// A roster player as shown in an event's Groups panel. `roster_group` is the
// standing group (1..N) the coach has assigned the player to for
// position-balanced rotations, or null when they haven't been grouped yet.
export type GroupPlayer = {
  id: number;
  team_id: number;
  player_name: string;
  primary_position: string | null;
  roster_group: number | null;
};

// One (event, player) attendance decision, as returned from the DB. Only
// rows where attending = false are meaningful for counting (they mark a
// benched player); everything else defaults to attending.
export type AttendanceRow = {
  event_id: number;
  player_id: number;
  attending: boolean;
};

// ---------------------------------------------------------------------------
// Roster groups
//
// A coach can split the roster into standing groups (Group 1, Group 2, …) so
// that position needs — a catcher and a pitcher in each — are paired up. Each
// event then travels a combination of groups (e.g. Groups 1 & 2 one weekend,
// 1 & 3 the next), which sets who's attending without toggling players one by
// one. Group membership lives on the player (players.roster_group); which
// groups play an event lives in event_groups; per-player exceptions still live
// in event_attendance and always win.
// ---------------------------------------------------------------------------

// The most groups a coach can split a roster into. Kept small — a travel roster
// rarely needs more than a handful of position-balanced groups.
export const MAX_ROSTER_GROUPS = 8;

// One row of event_groups: a group number set to play a given event. An event
// with no rows falls back to the legacy "whole roster attends unless benched".
export type EventGroupRow = {
  event_id: number;
  group_number: number;
};

// Normalise the group selection to a plain array. Accepts either a Set (client
// optimistic state) or an array (server data) so both sides share the resolver.
function toGroupArray(
  selectedGroups: ReadonlySet<number> | readonly number[] | null | undefined,
): readonly number[] {
  if (!selectedGroups) return [];
  return Array.isArray(selectedGroups) ? selectedGroups : [...selectedGroups];
}

/**
 * Whether a player attends an event, absent any per-player override — i.e. what
 * the event's group selection alone dictates. If the event has groups picked, a
 * player attends only when their roster group is one of them (ungrouped players
 * sit); with no groups picked, everyone attends (the legacy default).
 */
export function groupBaseline(
  rosterGroup: number | null,
  selectedGroups: ReadonlySet<number> | readonly number[] | null | undefined,
): boolean {
  const groups = toGroupArray(selectedGroups);
  if (groups.length === 0) return true;
  return rosterGroup != null && groups.includes(rosterGroup);
}

/**
 * Resolve whether a player is attending an event.
 *
 * Precedence:
 *   1. An explicit per-player override (an event_attendance row) always wins —
 *      it's the coach's exception for this one player at this one event.
 *   2. Otherwise the event's group selection decides (see groupBaseline).
 *
 * `override` is the stored attending value when a row exists, or null/undefined
 * when there isn't one.
 */
export function resolveAttending(
  rosterGroup: number | null,
  override: boolean | null | undefined,
  selectedGroups: ReadonlySet<number> | readonly number[] | null | undefined,
): boolean {
  if (override != null) return override;
  return groupBaseline(rosterGroup, selectedGroups);
}

// "Group 3", "Groups 1 & 2", "Groups 1, 2 & 4" — for the panel heading/badge.
export function groupsLabel(groups: readonly number[]): string {
  const sorted = [...new Set(groups)].sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const noun = sorted.length === 1 ? "Group" : "Groups";
  if (sorted.length === 1) return `${noun} ${sorted[0]}`;
  const head = sorted.slice(0, -1).join(", ");
  return `${noun} ${head} & ${sorted[sorted.length - 1]}`;
}

// Per-player attendance summary across a team's scheduled events, used by the
// rotation planner's live fairness readout.
export type PlayerAttendance = {
  id: number;
  player_name: string;
  attending: number; // number of the team's events this player is attending
  roster_group?: number | null; // standing group, when the team uses groups
};

// Result of the rotation math: given a roster size, how many players are taken
// to each tournament, and a per-player target, how many tournaments are needed
// and how evenly the playing time comes out.
export type RotationPlan = {
  valid: boolean;
  rosterSize: number; // N
  perEvent: number; // S, clamped to the roster size
  target: number; // T
  tournamentsNeeded: number; // Y = ceil(N * T / S)
  totalSlots: number; // S * Y — total player-appearances available
  minPlays: number; // everyone plays at least this many over Y tournaments
  playersAtMax: number; // this many players play one extra (minPlays + 1)
  benchPerEvent: number; // N - S players rest each tournament
};

/**
 * Work out how many tournaments to schedule so every player reaches a target
 * number of appearances, taking a fixed number of players to each one.
 *
 * The core identity: each tournament offers `perEvent` player-slots, and the
 * roster needs `rosterSize * target` slots in total for everyone to hit the
 * target, so the minimum number of tournaments is
 *
 *     ceil(rosterSize * target / perEvent)
 *
 * With that many tournaments the `perEvent * tournaments` slots are shared out
 * as evenly as possible: everyone plays at least `minPlays`, and `playersAtMax`
 * of them play one more. `perEvent` is clamped to the roster — you can't take
 * more players than you have.
 *
 * Example: 15 on the roster, take 12 each time, target 4 → 5 tournaments, and
 * because 12 × 5 = 60 = 15 × 4 exactly, every player plays 4 and sits once.
 */
export function planRotation(
  rosterSize: number,
  perEvent: number,
  target: number,
): RotationPlan {
  const N = Math.max(0, Math.floor(rosterSize));
  const S = Math.min(Math.max(0, Math.floor(perEvent)), N);
  const T = Math.max(0, Math.floor(target));
  const benchPerEvent = Math.max(0, N - S);

  if (N === 0 || S === 0 || T === 0) {
    return {
      valid: false,
      rosterSize: N,
      perEvent: S,
      target: T,
      tournamentsNeeded: 0,
      totalSlots: 0,
      minPlays: 0,
      playersAtMax: 0,
      benchPerEvent,
    };
  }

  const tournamentsNeeded = Math.ceil((N * T) / S);
  const totalSlots = S * tournamentsNeeded;
  const minPlays = Math.floor(totalSlots / N);
  const playersAtMax = totalSlots - minPlays * N; // remainder plays minPlays + 1

  return {
    valid: true,
    rosterSize: N,
    perEvent: S,
    target: T,
    tournamentsNeeded,
    totalSlots,
    minPlays,
    playersAtMax,
    benchPerEvent,
  };
}

// --- formatting helpers ----------------------------------------------------
//
// Deterministic (no locale/timezone lookups) so server-rendered and
// client-rendered output always match — the schedule rows hydrate as client
// components, so a locale-dependent formatter could cause a mismatch.

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** "2026-07-21" -> "Jul 21, 2026". Empty/invalid -> em dash. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/** Parse a stored cost (string|number|null) to a number of cents, or 0. */
export function costToCents(value: string | number | null | undefined): number {
  if (value == null || value === "") return 0;
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Format cents as "$1,234.50". */
export function formatCents(cents: number): string {
  const whole = Math.trunc(cents / 100);
  const rem = Math.abs(cents % 100).toString().padStart(2, "0");
  const withCommas = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${withCommas}.${rem}`;
}

/** Format a stored cost value for a table cell. Empty -> em dash. */
export function formatMoney(value: string | number | null | undefined): string {
  if (value == null || value === "") return "—";
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  if (!Number.isFinite(n)) return "—";
  return formatCents(Math.round(n * 100));
}
