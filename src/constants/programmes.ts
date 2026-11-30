import type { LateJoinPolicy } from '@/lib/programmes/late-join'

// BUG-PAST-PROGRAMME: wording shown in place of the enrol button once a
// programme has ended. Approved wording (Lasith, Step 0 decision 5) — change
// it here so the programme page and the checkout stay in step.
export const PROGRAMME_ENDED_LABEL = 'This programme has ended'

// ─── LATE-JOIN-1: the coach's late-join rule ──────────────────────────────────
//
// Plain-language wording for the three rules (group_programmes.late_join_policy).
// One source for the coach forms, the coach programme drawer and the parent
// pages, so they can never describe the same rule differently.

/** The question the coach answers when choosing a rule. */
export const LATE_JOIN_QUESTION = 'Can parents join after the programme has started?'

export const LATE_JOIN_HELP =
  'You can change this at any time. It never changes what parents who have already booked paid.'

interface LateJoinOptionCopy {
  /** Option title on the coach form. */
  title: string
  /** One-line explanation under the title. */
  description: string
  /** Short value for summaries ("Late joining: …"). */
  short: string
}

/** Display order on the coach form: the default (today's behaviour) first. */
export const LATE_JOIN_OPTION_ORDER: readonly LateJoinPolicy[] = ['full_price', 'pro_rata', 'not_allowed']

export const LATE_JOIN_OPTIONS: Record<LateJoinPolicy, LateJoinOptionCopy> = {
  full_price: {
    title: 'Yes, at the full price',
    description: 'Parents who join late pay the whole block price, even though some sessions have passed.',
    short: 'Allowed at the full price',
  },
  pro_rata: {
    title: 'Yes, for the remaining sessions only',
    description: 'Parents who join late pay only for the sessions still to come.',
    short: 'Allowed, remaining sessions only',
  },
  not_allowed: {
    title: 'No, close it once it starts',
    description: 'New parents cannot book after the first session has started.',
    short: 'Not allowed',
  },
}

/** Shown to parents in place of the enrol button when the rule closes a started programme. */
export const LATE_JOIN_CLOSED_LABEL = 'This programme has started and is closed to new joiners'
