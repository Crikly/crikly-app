// LATE-JOIN-1 — the one-line description of what a programme enrolment buys.
//
// Used by the checkout summary (before payment) and the confirmation email
// (after payment), so both describe the same purchase in the same words:
//
//   per-session                       "3 sessions"
//   block, joined from the start      "Whole programme · 6 sessions"
//   block, joined late, full price    "Whole programme · 6 sessions · joining from session 3"
//   block, joined late, pro-rata      "4 remaining sessions · joining from session 3"
//
// Pure wording — it never computes or changes an amount.

export interface EnrolmentSummaryInput {
  /** group_programme_enrolments.payment_model. */
  paymentModel: 'block' | 'per_session'
  /** group_programme_enrolments.sessions_paid_for. */
  sessionsPaidFor: number | null
  /** group_programme_enrolments.joined_at_session_number (1 = from the start). */
  joinedAtSessionNumber?: number | null
  /** group_programme_enrolments.late_join_policy — the rule snapshot at purchase. */
  lateJoinPolicy?: string | null
}

function sessions(count: number): string {
  return `${count} session${count !== 1 ? 's' : ''}`
}

export function enrolmentSessionsSummary(input: EnrolmentSummaryInput): string {
  const paid = input.sessionsPaidFor ?? 0
  if (input.paymentModel !== 'block') return sessions(paid)

  const joinedAt = input.joinedAtSessionNumber ?? 1
  const joinedLate = Number.isInteger(joinedAt) && joinedAt > 1
  const whole = `Whole programme${paid > 0 ? ` · ${sessions(paid)}` : ''}`
  if (!joinedLate) return whole

  const joining = `joining from session ${joinedAt}`
  // Pro-rated: sessions_paid_for is the REMAINING count, not the whole block.
  if (input.lateJoinPolicy === 'pro_rata' && paid > 0) {
    return `${paid} remaining session${paid !== 1 ? 's' : ''} · ${joining}`
  }
  return `${whole} · ${joining}`
}
