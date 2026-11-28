// BUG-PAST-PROGRAMME — the single source of truth for "can this programme
// still be enrolled in?".
//
// Before this module nothing ever treated a programme as over: every layer
// gated on group_programmes.status = 'active', which no job ever moves to
// 'completed', so a programme whose sessions were all in the past stayed
// listed, enrolable and payable.
//
// Rules (approved Step 0):
//   - A programme has ENDED once the end time of its last non-cancelled
//     session has passed, in Europe/London.
//   - With no usable session rows, it has ended once its ends_at DATE is over
//     in London.
//   - With no usable session rows and no ends_at (rolling), it never ends.
//   - Missing or unreadable dates default to OPEN — a real parent is never
//     blocked from a live programme because of bad data.
//
// Pure: callers pass the rows and a nowMs, so the same function runs in the
// enrolment API routes (authoritative) and the public pages (display).
//
// Session times are naive UK wall-clock (BUG-66), so every comparison goes
// through src/lib/time/london.ts — never `new Date('YYYY-MM-DDTHH:mm')`.
//
// Extension point: `ProgrammeClosedReason` is a union and
// `programmeBookability` returns the first reason that applies. A future
// late-join policy adds its own reason and check there; callers that only
// read `.open` need no change.

import { expandSessionBlocks } from '@/lib/availability/campSlots'
import { londonSessionToMs, londonTodayDateString, nextDateString } from '@/lib/time/london'

/** The session columns the rules need. `slots` is only present on camp rows. */
export interface BookabilitySession {
  session_date: string
  start_time: string | null
  end_time: string | null
  status: string
  slots?: unknown
}

export interface BookabilityInput {
  sessions: readonly BookabilitySession[]
  /** group_programmes.ends_at — a timestamptz carrying the last session DATE. */
  endsAt: string | null
}

export type ProgrammeClosedReason = 'ended'

export interface ProgrammeBookability {
  open: boolean
  reason: ProgrammeClosedReason | null
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * The instant a session finishes — the end of its LAST time block (a camp day
 * runs to the end of its final slot). null when the row has no usable date or
 * times.
 */
export function sessionEndMs(session: BookabilitySession): number | null {
  if (!DATE_RE.test(session.session_date)) return null
  const date = session.session_date.slice(0, 10)
  let latest: number | null = null
  for (const block of expandSessionBlocks(session)) {
    // A block that does not end after it starts (overnight or inverted row
    // times) has no end we can place on this date — treat it as unreadable.
    if (block.endTime <= block.startTime) return null
    const ms = londonSessionToMs(date, block.endTime)
    if (!Number.isFinite(ms)) return null
    if (latest === null || ms > latest) latest = ms
  }
  return latest
}

/**
 * The instant the programme is over, or null when it has no end we can
 * establish (rolling, or unreadable data — both mean "still open").
 */
export function programmeEndMs(input: BookabilityInput): number | null {
  let latest: number | null = null
  for (const session of input.sessions) {
    if (session.status === 'cancelled') continue
    const ms = sessionEndMs(session)
    // One unreadable live row means we cannot know when the programme ends:
    // default to open rather than risk closing a live programme.
    if (ms === null) return null
    if (latest === null || ms > latest) latest = ms
  }
  if (latest !== null) return latest

  if (!input.endsAt) return null
  const endsAtMs = Date.parse(input.endsAt)
  if (!Number.isFinite(endsAtMs)) return null
  // ends_at is written as midnight of the last session date by a UTC server
  // (Vercel), so the London calendar date of that instant is the date itself.
  // The programme is over when that London day is over.
  const lastDay = londonTodayDateString(endsAtMs)
  const ms = londonSessionToMs(nextDateString(lastDay), '00:00')
  return Number.isFinite(ms) ? ms : null
}

/** Whether a new enrolment may be taken for this programme at `nowMs`. */
export function programmeBookability(input: BookabilityInput, nowMs: number): ProgrammeBookability {
  const endMs = programmeEndMs(input)
  if (endMs !== null && nowMs >= endMs) return { open: false, reason: 'ended' }
  return { open: true, reason: null }
}

// ─── Per-session cutoff (step 1c) ─────────────────────────────────────────────

/** One bookable time block of a session: its date and wall-clock times. */
export interface SessionBlockTimes {
  /** 'YYYY-MM-DD' (group_programme_sessions.session_date). */
  date: string
  /** 'HH:MM' or 'HH:MM:SS'. */
  startTime: string | null | undefined
  /** 'HH:MM' or 'HH:MM:SS'. */
  endTime: string | null | undefined
}

/**
 * Whether a single session block can no longer be bought at `nowMs`.
 *
 * A session stays bookable until its END time in Europe/London — a session in
 * progress, or later today, is still on sale; one that finished this morning
 * is not. (The previous rule compared calendar dates in the server's time
 * zone, so a finished session stayed buyable for the rest of the day.)
 *
 * When the times cannot be read (missing, malformed, or not ending after they
 * start) it falls back to the calendar date in London: over only once that
 * day has passed — the old date-level rule, on the right clock.
 */
export function isSessionBlockOver(block: SessionBlockTimes, nowMs: number): boolean {
  if (!DATE_RE.test(block.date)) return false
  const date = block.date.slice(0, 10)
  const start = block.startTime ? block.startTime.slice(0, 5) : null
  const end = block.endTime ? block.endTime.slice(0, 5) : null
  if (start && end && TIME_RE.test(start) && TIME_RE.test(end) && end > start) {
    const endMs = londonSessionToMs(date, end)
    if (Number.isFinite(endMs)) return nowMs >= endMs
  }
  return date < londonTodayDateString(nowMs)
}
