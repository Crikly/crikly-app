// LATE-JOIN-1 — the single source of truth for "what does a parent who joins a
// block programme after it has started pay, and may they join at all?".
//
// The coach chooses one rule per block programme
// (group_programmes.late_join_policy, migration 057):
//   not_allowed — closed to new parents once the first session has started
//   full_price  — late joiners pay the whole block price (the default, and the
//                 behaviour of every programme before this rule existed)
//   pro_rata    — late joiners pay for the remaining sessions only (BR-18)
//
// Rules (approved Step 0):
//   - A session is GONE once its START time has passed, in Europe/London. A
//     session already under way is not charged for and is not the session the
//     parent joins at.
//   - Total and remaining are counted from the non-cancelled session rows —
//     never from block_session_count (typed separately, can drift) and never
//     from price_per_session_pence (it holds the BLOCK price on block
//     programmes).
//   - Pro-rata is one multiply-then-divide in integer pence, rounded half-up:
//     round(block_price × remaining / total). It can never exceed the block
//     price and equals it exactly before the first session.
//   - A pro-rata amount under MIN_LATE_JOIN_AMOUNT_PENCE closes the programme
//     to late joiners (Stripe's minimum charge; a fee larger than the payout).
//   - When the schedule cannot be read (no rows, or a live row with unusable
//     times) we cannot tell that the programme has started: it stays open at
//     the full block price — the same fail-open rule as bookability.ts.
//
// This module is deliberately SEPARATE from bookability.ts: the ended-programme
// guard there is untouched and still runs first. Callers apply both.
//
// Pure: callers pass the rows and a nowMs, so the enrolment routes
// (authoritative) and the public pages (display) can never disagree.

import { expandSessionBlocks } from '@/lib/availability/campSlots'
import { londonSessionToMs } from '@/lib/time/london'
import type { BookabilitySession } from '@/lib/programmes/bookability'

export const LATE_JOIN_POLICIES = ['not_allowed', 'full_price', 'pro_rata'] as const

export type LateJoinPolicy = (typeof LATE_JOIN_POLICIES)[number]

/** The rule every programme has until its coach chooses otherwise. */
export const DEFAULT_LATE_JOIN_POLICY: LateJoinPolicy = 'full_price'

/** A pro-rata coach amount below this closes the programme to late joiners. */
export const MIN_LATE_JOIN_AMOUNT_PENCE = 100

export function isLateJoinPolicy(value: unknown): value is LateJoinPolicy {
  return typeof value === 'string' && (LATE_JOIN_POLICIES as readonly string[]).includes(value)
}

/**
 * Narrow a stored value to a policy. Anything missing or unrecognised is the
 * default (full price) — a programme is never closed or re-priced because of
 * bad data.
 */
export function parseLateJoinPolicy(value: unknown): LateJoinPolicy {
  return isLateJoinPolicy(value) ? value : DEFAULT_LATE_JOIN_POLICY
}

export type LateJoinClosedReason =
  /** not_allowed, and the first session has started. */
  | 'late_join_not_allowed'
  /** pro_rata, and every session has started — nothing left to pay for. */
  | 'no_sessions_remaining'
  /** pro_rata, and the amount for the remaining sessions is under the minimum. */
  | 'amount_below_minimum'

export interface LateJoinInput {
  policy: LateJoinPolicy
  /** group_programmes.block_price_pence — the coach price for the whole block. */
  blockPricePence: number
  /** Every session row of the programme (cancelled rows are skipped here). */
  sessions: readonly BookabilitySession[]
}

export interface LateJoinQuote {
  /** Whether a new block enrolment may be taken at `nowMs`. */
  open: boolean
  reason: LateJoinClosedReason | null
  /** True once the first session has started (London). */
  started: boolean
  /** Non-cancelled sessions. 0 when the schedule could not be read. */
  totalSessions: number
  /** Sessions that have not started yet. 0 when the schedule could not be read. */
  remainingSessions: number
  /**
   * 1-based number of the first session the parent can attend. 1 when the
   * programme has not started or the schedule could not be read.
   */
  joinSessionNumber: number
  /** COACH amount in integer pence (commission is added on top by the caller). null when closed. */
  coachAmountPence: number | null
  /** True only when coachAmountPence was reduced for the remaining sessions. */
  proRated: boolean
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d/

/**
 * The instant a session begins — the start of its FIRST time block. null when
 * the row has no usable date or times.
 */
export function sessionStartMs(session: BookabilitySession): number | null {
  if (!DATE_RE.test(session.session_date)) return null
  const date = session.session_date.slice(0, 10)
  let earliest: number | null = null
  for (const block of expandSessionBlocks(session)) {
    // A malformed time is unreadable, not an error: the London conversion
    // throws on a non-numeric time, and this must fail open, never crash.
    if (!TIME_RE.test(block.startTime)) return null
    const ms = londonSessionToMs(date, block.startTime)
    if (!Number.isFinite(ms)) return null
    if (earliest === null || ms < earliest) earliest = ms
  }
  return earliest
}

/** round(blockPrice × remaining / total), half-up, integer pence. */
export function proRataAmountPence(blockPricePence: number, remaining: number, total: number): number {
  return Math.round((blockPricePence * remaining) / total)
}

function fullPriceQuote(
  blockPricePence: number,
  shape: Pick<LateJoinQuote, 'started' | 'totalSessions' | 'remainingSessions' | 'joinSessionNumber'>,
): LateJoinQuote {
  return { open: true, reason: null, coachAmountPence: blockPricePence, proRated: false, ...shape }
}

/**
 * Price and gate a new block enrolment at `nowMs`.
 *
 * The caller must already have applied the ended-programme guard
 * (programmeBookability) — this function only answers the late-join question.
 */
export function lateJoinQuote(input: LateJoinInput, nowMs: number): LateJoinQuote {
  const starts: number[] = []
  let readable = true
  for (const session of input.sessions) {
    if (session.status === 'cancelled') continue
    const ms = sessionStartMs(session)
    if (ms === null) {
      readable = false
      break
    }
    starts.push(ms)
  }

  // No usable schedule: we cannot tell that the programme has started.
  if (!readable || starts.length === 0) {
    return fullPriceQuote(input.blockPricePence, {
      started: false,
      totalSessions: 0,
      remainingSessions: 0,
      joinSessionNumber: 1,
    })
  }

  const total = starts.length
  const startedCount = starts.filter((ms) => nowMs >= ms).length
  const remaining = total - startedCount

  if (startedCount === 0) {
    return fullPriceQuote(input.blockPricePence, {
      started: false,
      totalSessions: total,
      remainingSessions: total,
      joinSessionNumber: 1,
    })
  }

  const shape = {
    started: true,
    totalSessions: total,
    remainingSessions: remaining,
    // With every session started there is no later session to join at; the
    // last one (still in progress — the ended guard has already passed) is it.
    joinSessionNumber: Math.min(startedCount + 1, total),
  }
  const closed = (reason: LateJoinClosedReason): LateJoinQuote => ({
    open: false,
    reason,
    coachAmountPence: null,
    proRated: false,
    ...shape,
  })

  if (input.policy === 'not_allowed') return closed('late_join_not_allowed')
  if (input.policy === 'full_price') return fullPriceQuote(input.blockPricePence, shape)

  // pro_rata
  if (remaining === 0) return closed('no_sessions_remaining')
  const amount = proRataAmountPence(input.blockPricePence, remaining, total)
  if (amount < MIN_LATE_JOIN_AMOUNT_PENCE) return closed('amount_below_minimum')
  return { open: true, reason: null, coachAmountPence: amount, proRated: true, ...shape }
}
