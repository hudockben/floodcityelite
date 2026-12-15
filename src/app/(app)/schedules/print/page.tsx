import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { getSession } from "@/lib/session";
import { resolveDivision, sportLabel } from "../../teams/divisions";
import { resolveSeason, type Season } from "../../teams/seasons";
import { ensureSchedulesSchema } from "../schema";
import {
  PARENT_EVENT_FIELDS,
  formatDate,
  resolveAttending,
  type AttendanceRow,
  type EventField,
  type EventGroupRow,
  type GroupPlayer,
  type ScheduleEventRow,
  type ScheduleTeamRow,
} from "../events";
import PrintControls from "./print-controls";

export const dynamic = "force-dynamic";

// The printed schedule is parent-facing, so it deliberately leaves out every
// money total and the registration status that the on-screen Schedules tab
// shows. PARENT_EVENT_FIELDS drops the club-internal columns along with them —
// the cost, and how, when and by which check the entry fee was paid. Each
// event's notes print in a last column (see notesFor below).
const PRINT_EVENT_FIELDS = PARENT_EVENT_FIELDS;

// An event's notes as they print, or null when it has none.
function notesFor(event: ScheduleEventRow): string | null {
  const notes = event.notes?.trim();
  return notes ? notes : null;
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// Deterministic "Month D, YYYY" for the generated-on line (UTC, no locale).
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
function todayLabel(): string {
  const d = new Date();
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

// Compact "Jul 3" for the rotation grid's column headers (dates only, no year
// or locale so it stays narrow and matches the deterministic date handling).
const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
function shortDate(iso: string | null): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return "";
  return `${MONTHS_SHORT[Number(m[2]) - 1]} ${Number(m[3])}`;
}

/** Format a single schedule cell the way the on-screen table does: dates as
 *  "Jul 21, 2026", everything else verbatim; empty -> em dash. The cost column
 *  is dropped from the printout entirely, so money isn't handled here. */
function cellValue(
  field: EventField,
  event: ScheduleEventRow,
): string {
  const value = event[field.key as keyof ScheduleEventRow];
  if (value == null || value === "") return "—";
  if (field.type === "date") return formatDate(String(value));
  return String(value);
}

export default async function SchedulesPrintPage({
  searchParams,
}: {
  searchParams: Promise<{
    division?: string | string[];
    team?: string | string[];
    year?: string | string[];
  }>;
}) {
  const session = await getSession();
  if (!session) redirect("/");

  const params = await searchParams;
  const division = resolveDivision(firstParam(params.division));
  const teamParam = firstParam(params.team);
  const teamId = teamParam ? Number.parseInt(teamParam, 10) : null;
  const yearRaw = firstParam(params.year);
  const yearParam = yearRaw ? Number.parseInt(yearRaw, 10) : null;

  let teams: ScheduleTeamRow[] = [];
  let events: ScheduleEventRow[] = [];
  let roster: GroupPlayer[] = [];
  let attendance: AttendanceRow[] = [];
  let eventGroups: EventGroupRow[] = [];
  let season: Season | null = null;
  let loadError = false;

  try {
    await ensureSchedulesSchema();

    const resolved = await resolveSeason(
      session.companyId,
      division.slug,
      yearParam,
    );
    season = resolved.current;
    const seasonId = resolved.current.id;

    const [teamRows, eventRows, playerRows, attendanceRows, groupRows] =
      await Promise.all([
        sql()`
          SELECT
            t.id,
            t.name,
            t.division,
            t.sport,
            t.roster_group_count,
            (SELECT count(*) FROM schedule_events e WHERE e.team_id = t.id)::int AS event_count
          FROM teams t
          WHERE t.company_id = ${session.companyId}
            AND t.season_id = ${seasonId}
          ORDER BY t.name
        `,
        sql()`
          SELECT
            e.id,
            e.team_id,
            e.event_host,
            e.event_date::text AS event_date,
            e.event_end_date::text AS event_end_date,
            e.event_name,
            e.location,
            e.cost::text AS cost,
            e.payment_type,
            e.check_number,
            e.paid_on::text AS paid_on,
            e.notes,
            e.status
          FROM schedule_events e
          JOIN teams t ON t.id = e.team_id
          WHERE t.company_id = ${session.companyId}
            AND t.season_id = ${seasonId}
          ORDER BY t.name, e.event_date NULLS LAST, e.id
        `,
        // Roster for each team so the rotation grid can list every player.
        sql()`
          SELECT p.id, p.team_id, p.player_name, p.primary_position, p.roster_group
          FROM players p
          JOIN teams t ON t.id = p.team_id
          WHERE t.company_id = ${session.companyId}
            AND t.season_id = ${seasonId}
          ORDER BY t.name, p.player_name
        `,
        // Every per-player exception (attending true or false); overrides the
        // group baseline for that one player at that one event.
        sql()`
          SELECT a.event_id, a.player_id, a.attending
          FROM event_attendance a
          JOIN schedule_events e ON e.id = a.event_id
          JOIN teams t ON t.id = e.team_id
          WHERE t.company_id = ${session.companyId}
            AND t.season_id = ${seasonId}
        `,
        // Which standing groups play each event — the attendance baseline.
        sql()`
          SELECT g.event_id, g.group_number
          FROM event_groups g
          JOIN schedule_events e ON e.id = g.event_id
          JOIN teams t ON t.id = e.team_id
          WHERE t.company_id = ${session.companyId}
            AND t.season_id = ${seasonId}
        `,
      ]);

    teams = teamRows as ScheduleTeamRow[];
    events = eventRows as ScheduleEventRow[];
    roster = playerRows as GroupPlayer[];
    attendance = attendanceRows as AttendanceRow[];
    eventGroups = groupRows as EventGroupRow[];
  } catch (err) {
    console.error("Schedules print load error:", err);
    loadError = true;
  }

  // Narrow to a single team when ?team= is supplied (per-team print).
  if (teamId != null && Number.isFinite(teamId)) {
    teams = teams.filter((t) => t.id === teamId);
  }
  const teamIds = new Set(teams.map((t) => t.id));

  const eventsByTeam = new Map<number, ScheduleEventRow[]>();
  for (const e of events) {
    if (!teamIds.has(e.team_id)) continue;
    const list = eventsByTeam.get(e.team_id);
    if (list) list.push(e);
    else eventsByTeam.set(e.team_id, [e]);
  }

  // Roster per team, and who's sitting out each event, for the rotation grid.
  const playersByTeam = new Map<number, GroupPlayer[]>();
  for (const p of roster) {
    if (!teamIds.has(p.team_id)) continue;
    const list = playersByTeam.get(p.team_id);
    if (list) list.push(p);
    else playersByTeam.set(p.team_id, [p]);
  }

  // Per-player exceptions and each event's group selection, combined into a
  // single attendance resolver (mirrors the on-screen Schedules tab).
  const overridesByEvent = new Map<number, Map<number, boolean>>();
  for (const a of attendance) {
    let map = overridesByEvent.get(a.event_id);
    if (!map) {
      map = new Map<number, boolean>();
      overridesByEvent.set(a.event_id, map);
    }
    map.set(a.player_id, a.attending);
  }

  const groupsByEvent = new Map<number, number[]>();
  for (const g of eventGroups) {
    const list = groupsByEvent.get(g.event_id);
    if (list) list.push(g.group_number);
    else groupsByEvent.set(g.event_id, [g.group_number]);
  }

  const isPlaying = (eventId: number, player: GroupPlayer): boolean =>
    resolveAttending(
      player.roster_group,
      overridesByEvent.get(eventId)?.get(player.id),
      groupsByEvent.get(eventId),
    );

  // Total number of events across the teams being printed (all of them, or the
  // single one for a per-team print). Costs are intentionally left off the
  // parent-facing printout, so there's no money total here.
  const eventTotal = teams.reduce(
    (n, t) => n + (eventsByTeam.get(t.id) ?? []).length,
    0,
  );

  const backHref = season
    ? `/schedules?division=${division.slug}&year=${season.year}`
    : `/schedules?division=${division.slug}`;
  const divisionScope = season
    ? `${season.year} ${division.label}`
    : division.label;
  const scopeLabel =
    teams.length === 1 && teamId != null ? teams[0].name : divisionScope;

  return (
    <div className="print-view">
      <PrintControls backHref={backHref} />

      <article className="print-doc">
        <header className="print-doc-head">
          <div>
            {/* The organization the signed-in user belongs to, not a
                hard-coded club — the portal serves more than one. */}
            <p className="print-brand">{session.companyName}</p>
            <h1 className="print-doc-title">Tournament Schedule</h1>
            <p className="print-doc-scope">{scopeLabel}</p>
          </div>
          <p className="print-doc-meta">
            Generated {todayLabel()}
            <br />
            {session.companyName}
          </p>
        </header>

        {loadError ? (
          <p className="print-note">
            Couldn&apos;t load the schedule. Please return to the Schedules tab
            and try again.
          </p>
        ) : teams.length === 0 ? (
          <p className="print-note">No teams to report in {division.label}.</p>
        ) : (
          <>
            {teams.map((t) => {
              const teamEvents = eventsByTeam.get(t.id) ?? [];
              const teamPlayers = playersByTeam.get(t.id) ?? [];
              // Only give a team the Notes column when one of its events has
              // notes, so a team with none doesn't print a column of dashes.
              const showNotes = teamEvents.some((e) => notesFor(e) != null);
              return (
                <section className="print-team" key={t.id}>
                  <div className="print-team-head">
                    <h2 className="print-team-name">{t.name}</h2>
                    <span className="print-badge">{sportLabel(t.sport)}</span>
                    <span className="print-team-count">
                      {teamEvents.length}{" "}
                      {teamEvents.length === 1 ? "event" : "events"}
                    </span>
                  </div>

                  {teamEvents.length === 0 ? (
                    <p className="print-note small">
                      No tournaments scheduled.
                    </p>
                  ) : (
                    <div className="print-scroll">
                      {/* A table wider than the paper scrolls inside the
                          report on a phone rather than bursting out of it.
                          Inert when printing — see @media screen. */}
                      <table className="print-sched">
                        <thead>
                          <tr>
                            {PRINT_EVENT_FIELDS.map((f) => (
                              <th key={f.key}>{f.label}</th>
                            ))}
                            {showNotes ? (
                              <th className="col-notes">Notes</th>
                            ) : null}
                          </tr>
                        </thead>
                        <tbody>
                          {teamEvents.map((e) => (
                            <tr key={e.id}>
                              {PRINT_EVENT_FIELDS.map((f) => (
                                <td
                                  key={f.key}
                                  className={
                                    f.key === "event_name"
                                      ? "col-name"
                                      : f.type === "date"
                                        ? "col-date"
                                        : undefined
                                  }
                                >
                                  {cellValue(f, e)}
                                </td>
                              ))}
                              {showNotes ? (
                                <td className="col-notes">
                                  {notesFor(e) ?? "—"}
                                </td>
                              ) : null}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Rotation grid: every roster player against every
                      tournament, with a ✓ where they're playing plus per-player
                      and per-tournament totals — the "who's playing and when"
                      sheet. Only shown when there's a roster and a schedule. */}
                  {teamPlayers.length > 0 && teamEvents.length > 0 ? (
                    (() => {
                      const usesGroups = teamPlayers.some(
                        (p) => p.roster_group != null,
                      );
                      return (
                        <div className="print-groups">
                          <h3 className="print-groups-title">
                            Who&apos;s playing
                          </h3>
                          <div className="print-grid-scroll">
                            <table className="print-grid">
                              <thead>
                                <tr>
                                  <th className="pg-player">Player</th>
                                  {usesGroups ? (
                                    <th className="pg-grp">Grp</th>
                                  ) : null}
                                  {teamEvents.map((e) => (
                                    <th key={e.id} className="pg-evt">
                                      <span className="pg-evt-date">
                                        {shortDate(e.event_date) || "—"}
                                      </span>
                                      <span className="pg-evt-name">
                                        {e.event_name}
                                      </span>
                                    </th>
                                  ))}
                                  <th className="pg-total">Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                {teamPlayers.map((p) => {
                                  const played = teamEvents.filter((e) =>
                                    isPlaying(e.id, p),
                                  ).length;
                                  return (
                                    <tr key={p.id}>
                                      <td className="pg-player">
                                        {p.player_name}
                                      </td>
                                      {usesGroups ? (
                                        <td className="pg-grp">
                                          {p.roster_group != null
                                            ? p.roster_group
                                            : "—"}
                                        </td>
                                      ) : null}
                                      {teamEvents.map((e) => {
                                        const playing = isPlaying(e.id, p);
                                        return (
                                          <td
                                            key={e.id}
                                            className={
                                              playing ? "pg-in" : "pg-out"
                                            }
                                          >
                                            {playing ? "✓" : "–"}
                                          </td>
                                        );
                                      })}
                                      <td className="pg-total">{played}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                              <tfoot>
                                <tr>
                                  <td className="pg-player">Playing</td>
                                  {usesGroups ? (
                                    <td className="pg-grp" />
                                  ) : null}
                                  {teamEvents.map((e) => {
                                    const count = teamPlayers.reduce(
                                      (n, p) => n + (isPlaying(e.id, p) ? 1 : 0),
                                      0,
                                    );
                                    return (
                                      <td key={e.id} className="pg-count">
                                        {count}
                                      </td>
                                    );
                                  })}
                                  <td className="pg-total" />
                                </tr>
                              </tfoot>
                            </table>
                          </div>
                          <p className="print-groups-legend">
                            ✓ = playing · Total = tournaments per player
                            {usesGroups ? " · Grp = roster group" : ""}
                          </p>
                        </div>
                      );
                    })()
                  ) : null}
                </section>
              );
            })}

            {teams.length > 1 ? (
              <section className="print-grand">
                <span className="print-grand-label">
                  {division.label} — {eventTotal}{" "}
                  {eventTotal === 1 ? "event" : "events"} across {teams.length}{" "}
                  {teams.length === 1 ? "team" : "teams"}
                </span>
              </section>
            ) : null}
          </>
        )}
      </article>
    </div>
  );
}
