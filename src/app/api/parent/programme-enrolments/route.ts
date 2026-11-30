// BUG-79 — POST /api/parent/programme-enrolments
//
// Authed (signed-in parent) programme-enrolment checkout. Mirrors
// POST /api/parent/bookings in the same way POST /api/guest/programme-enrolments
// mirrors POST /api/guest/bookings: creates a payment_status='pending'
// enrolment attached to the parent's REAL user_profiles row and a Stripe
// PaymentIntent, then returns the client secret for the Payment Element. The
// Stripe webhook (payment_intent.succeeded) flips the enrolment to
// payment_status='succeeded' and claims the spot (BR-06).
//
// A SEPARATE endpoint from the guest route by design (same Lasith decision as
// /api/parent/bookings, 16 Aug): different auth context (RLS session vs
// provisional profile creation) and no guest-details handling. Price
// derivation, capacity and slot reservation are copied 1:1 from the guest
// route so the two cannot disagree on money.
//
// Security non-negotiables:
//   - Auth is checked with the RLS-respecting server client
//     (requireParentContext). No provisional user_profiles row is EVER
//     created here, and no rollback path touches user_profiles.
//   - Money writes use the service-role client (payment_intents is
//     service-role-only by RLS design); amounts are re-derived from
//     group_programmes / group_programme_sessions and commission is added
//     ON TOP (BR-01). Integer pence only (BR-10).
//   - No card data ever touches this route — Stripe Elements collects it.
//   - PROGRAMME-CHILD-PICKER: an optional childProfileId links the enrolment
//     to one of the parent's saved children. It arrives in the JSON body
//     (never a URL) and MUST belong to THIS parent — verified with the RLS
//     client, anything else is a 403 (same rule as /api/parent/bookings).
//
// Confirmation email: the enrolment webhook path sends to
// intent.metadata.guest_email. For an authed enrolment those metadata values
// are filled from the SESSION (auth user email + profile full_name) — never
// from the client body — so the webhook/email system is untouched.

import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { getStripe } from '@/lib/stripe/client'
import { parseSelectionList, type SlotSelection } from '@/lib/booking/slot-selection'
import { expandSessionBlocks } from '@/lib/availability/campSlots'
import {
  isSessionBlockOver,
  programmeBookability,
  type BookabilitySession,
} from '@/lib/programmes/bookability'
import { lateJoinQuote, parseLateJoinPolicy, type LateJoinQuote } from '@/lib/programmes/late-join'
import { generateBookingReference, computeBookingTotals } from '@/lib/booking/guest-checkout'
import { requireParentContext } from '@/lib/auth/require-parent'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const LOG = '[POST /api/parent/programme-enrolments]'

type PaymentType = 'per_session' | 'block_upfront'

interface ParentEnrolmentInput {
  coachId: string
  programmeId: string
  paymentType: PaymentType
  /** Deduped (sessionId, slotIndex) pairs — identity only, never price. */
  selections: SlotSelection[]
  /** Who the programme is for — REQUIRED (BUG-20 parity with the guest route). */
  participantName: string
  participantAge: number | null
  /** PROGRAMME-CHILD-PICKER: the parent's saved child this enrolment is for,
   * or null for a one-off typed participant. Ownership verified server-side. */
  childProfileId: string | null
  idempotencyToken: string | null
  /**
   * LATE-JOIN-1: the parent total (integer pence) the checkout page showed.
   * Never used as a price — only compared with the server's own figure so a
   * parent is never charged an amount they were not shown. Block path only.
   */
  expectedTotalPence: number | null
}

function badRequest(error: string): NextResponse {
  return NextResponse.json({ error }, { status: 400 })
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Narrow the untrusted JSON body to ParentEnrolmentInput. No `any`. */
function parseBody(raw: unknown): ParentEnrolmentInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const b = raw as Record<string, unknown>

  if (typeof b.coachId !== 'string' || b.coachId.length === 0) return null
  if (typeof b.programmeId !== 'string' || b.programmeId.length === 0) return null
  if (b.paymentType !== 'per_session' && b.paymentType !== 'block_upfront') return null

  let selections: SlotSelection[] = []
  if (b.paymentType === 'per_session') {
    if (!Array.isArray(b.selectedSessionIds) || b.selectedSessionIds.length === 0) return null
    if (!b.selectedSessionIds.every((s) => typeof s === 'string' && s.length > 0)) return null
    const parsed = parseSelectionList(b.selectedSessionIds as string[])
    if (!parsed || parsed.length === 0) return null
    selections = parsed
  }

  if (
    typeof b.participantName !== 'string' ||
    b.participantName.trim().length === 0 ||
    b.participantName.trim().length > 100
  ) {
    return null
  }

  let participantAge: number | null = null
  if (b.participantAge !== undefined && b.participantAge !== null) {
    if (
      typeof b.participantAge !== 'number' ||
      !Number.isInteger(b.participantAge) ||
      b.participantAge < 1 ||
      b.participantAge > 99
    ) {
      return null
    }
    participantAge = b.participantAge
  }

  let childProfileId: string | null = null
  if (b.childProfileId !== undefined && b.childProfileId !== null) {
    if (typeof b.childProfileId !== 'string' || !UUID_RE.test(b.childProfileId)) return null
    childProfileId = b.childProfileId
  }

  // LATE-JOIN-1: optional; when present it must be a whole number of pence.
  let expectedTotalPence: number | null = null
  if (b.expectedTotalPence !== undefined && b.expectedTotalPence !== null) {
    if (
      typeof b.expectedTotalPence !== 'number' ||
      !Number.isInteger(b.expectedTotalPence) ||
      b.expectedTotalPence < 0
    ) {
      return null
    }
    expectedTotalPence = b.expectedTotalPence
  }

  const token =
    typeof b.idempotencyToken === 'string' &&
    b.idempotencyToken.length > 0 &&
    b.idempotencyToken.length <= 100
      ? b.idempotencyToken
      : null

  return {
    coachId: b.coachId,
    programmeId: b.programmeId,
    paymentType: b.paymentType,
    selections,
    participantName: b.participantName.trim(),
    participantAge,
    childProfileId,
    idempotencyToken: token,
    expectedTotalPence,
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  // 1. Parse + validate the untrusted body.
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return badRequest('invalid_body')
  }
  const input = parseBody(body)
  if (!input) return badRequest('invalid_body')

  // 2. Auth — parent role + parent_profiles row, via the RLS-respecting
  //    server client (401/403/404 handled by the shared gate).
  const rls = await createClient()
  const { context, error: authError } = await requireParentContext(rls)
  if (authError) return authError

  // 2a. Child ownership (PROGRAMME-CHILD-PICKER): a linked child profile must
  //     belong to THIS parent and be live. RLS scopes the read; a missing row
  //     covers both foreign and deleted ids without leaking which.
  if (input.childProfileId) {
    const { data: ownedChild, error: childError } = await rls
      .from('child_profiles')
      .select('id')
      .eq('parent_profile_id', context.parentProfile.id)
      .is('deleted_at', null)
      .eq('id', input.childProfileId)
      .maybeSingle()
    if (childError) {
      console.error(`${LOG} child_profiles ownership read failed:`, childError)
      return NextResponse.json({ error: 'internal_error' }, { status: 500 })
    }
    if (!ownedChild) {
      return NextResponse.json({ error: 'child_not_found' }, { status: 403 })
    }
  }

  const supabase = createAdminClient()

  // 2b. Idempotency: a retried submit returns the existing enrolment +
  //     PaymentIntent. The token is a client-chosen bearer, so the replay
  //     additionally requires the existing enrolment to belong to THIS user —
  //     a foreign token never fetches someone else's client secret; it just
  //     burns to a per-enrolment key.
  const idempotencyKey = input.idempotencyToken
    ? `parent-enrolment-${input.idempotencyToken}`
    : null
  let tokenKeyBurned = false
  if (idempotencyKey) {
    const { data: existingPi } = await supabase
      .from('payment_intents')
      .select('stripe_payment_intent_id, enrolment_id')
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle()

    if (existingPi?.enrolment_id) {
      const { data: existingEnrolment } = await supabase
        .from('group_programme_enrolments')
        .select('enrolment_reference, booked_by_user_id, parent_total_pence')
        .eq('id', existingPi.enrolment_id)
        .maybeSingle()

      if (existingEnrolment && existingEnrolment.booked_by_user_id !== context.userProfile.id) {
        tokenKeyBurned = true
      } else if (
        existingEnrolment &&
        input.expectedTotalPence !== null &&
        existingEnrolment.parent_total_pence !== input.expectedTotalPence
      ) {
        // LATE-JOIN-1: never replay an intent for a total the parent is no
        // longer being shown. A pro-rata price falls each time a session starts,
        // so a retry that confirms a different total must get a fresh attempt
        // (priced now, under a fresh Stripe key) — not the stored secret.
        tokenKeyBurned = true
      } else if (existingEnrolment) {
        try {
          const pi = await getStripe().paymentIntents.retrieve(existingPi.stripe_payment_intent_id)
          if (pi.status === 'canceled') {
            tokenKeyBurned = true
          } else if (pi.client_secret) {
            return NextResponse.json({
              clientSecret: pi.client_secret,
              enrolmentReference: existingEnrolment.enrolment_reference,
              enrolmentId: existingPi.enrolment_id,
            })
          }
        } catch (err) {
          console.error(`${LOG} idempotent PI retrieve failed:`, err)
          tokenKeyBurned = true
        }
      }
    }
  }

  // 3. Confirm the coach is real and bookable.
  const { data: coach, error: coachError } = await supabase
    .from('coach_profiles')
    .select('id, is_profile_live, is_paused, is_suspended, deleted_at')
    .eq('id', input.coachId)
    .is('deleted_at', null)
    .maybeSingle()

  if (coachError) {
    console.error(`${LOG} coach lookup failed:`, coachError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
  if (!coach || !coach.is_profile_live || coach.is_paused || coach.is_suspended) {
    return NextResponse.json({ error: 'coach_unavailable' }, { status: 404 })
  }

  // 4. Fetch the programme; it must be active and belong to this coach.
  const { data: programme, error: programmeError } = await supabase
    .from('group_programmes')
    .select(
      'id, coach_profile_id, payment_type, price_per_session_pence, block_price_pence, block_session_count, max_spots, current_spots, currency, status, deleted_at, camp_mode, ends_at, late_join_policy',
    )
    .eq('id', input.programmeId)
    .is('deleted_at', null)
    .maybeSingle()

  if (programmeError) {
    console.error(`${LOG} programme lookup failed:`, programmeError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
  if (!programme || programme.status !== 'active' || programme.coach_profile_id !== input.coachId) {
    return NextResponse.json({ error: 'programme_unavailable' }, { status: 404 })
  }
  if (programme.payment_type !== input.paymentType) {
    return badRequest('payment_type_mismatch')
  }

  // BUG-PAST-PROGRAMME: a block enrolment buys the whole programme, so it is
  // refused once the programme has ended (last non-cancelled session over, in
  // Europe/London). Runs BEFORE pricing, the enrolment insert and the Stripe
  // intent — nothing is written and nothing is charged. A programme that has
  // started but not ended stays open (approved option D). The per-session
  // path is guarded per selected session below. Camp + block is never a valid
  // sale (rejected as camp_block_unsupported in pricing), so it skips the read.
  // LATE-JOIN-1: the schedule read below is kept for the late-join quote in
  // the pricing step, so the block path still makes exactly one sessions read.
  let blockSchedule: BookabilitySession[] = []
  if (input.paymentType === 'block_upfront' && !programme.camp_mode) {
    const { data: scheduleRows, error: scheduleError } = await supabase
      .from('group_programme_sessions')
      .select('session_date, start_time, end_time, status, slots')
      .eq('group_programme_id', programme.id)

    if (scheduleError) {
      console.error(`${LOG} programme sessions lookup failed:`, scheduleError)
      return NextResponse.json({ error: 'internal_error' }, { status: 500 })
    }
    const bookability = programmeBookability(
      { sessions: scheduleRows ?? [], endsAt: programme.ends_at },
      Date.now(),
    )
    if (!bookability.open) {
      return NextResponse.json({ error: 'programme_ended' }, { status: 409 })
    }
    blockSchedule = scheduleRows ?? []
  }

  // 5. Re-derive the canonical COACH price server-side (never trust the
  //    client). Identical to the guest route — BUG-23 per-(session, slot)
  //    pricing; commission is added ON TOP in step 6.
  let coachAmountPence: number
  let sessionsPaidFor: number | null = null
  // LATE-JOIN-1: set on the block path only.
  let lateJoin: LateJoinQuote | null = null
  let validSelections: { sessionId: string; slotIndex: number; price_pence: number }[] = []

  if (input.paymentType === 'per_session') {
    const pricePer = programme.price_per_session_pence
    if (pricePer === null || pricePer <= 0) return badRequest('session_price_unavailable')

    const sessionIds = [...new Set(input.selections.map((s) => s.sessionId))]
    const { data: sessionRows, error: sessionError } = await supabase
      .from('group_programme_sessions')
      .select('id, session_date, status, start_time, end_time, slots')
      .eq('group_programme_id', programme.id)
      .in('id', sessionIds)

    if (sessionError) {
      console.error(`${LOG} session lookup failed:`, sessionError)
      return NextResponse.json({ error: 'internal_error' }, { status: 500 })
    }

    // BUG-PAST-PROGRAMME 1c: a session is bookable until its END time in
    // Europe/London (checked per selected block in the loop below) — not for
    // the whole calendar day, and not on the server's UTC date.
    const nowMs = Date.now()
    const usableById = new Map(
      (sessionRows ?? []).filter((s) => s.status === 'scheduled').map((s) => [s.id, s]),
    )

    for (const sel of input.selections) {
      const session = usableById.get(sel.sessionId)
      if (!session) {
        return NextResponse.json({ error: 'invalid_sessions' }, { status: 409 })
      }
      const blocks = programme.camp_mode ? expandSessionBlocks(session) : []
      const blockCount = programme.camp_mode ? Math.max(1, blocks.length) : 1
      if (sel.slotIndex >= blockCount) {
        return NextResponse.json({ error: 'invalid_sessions' }, { status: 409 })
      }
      // The selected block's own times (a camp afternoon outlives its
      // morning); non-camp sessions are the row's single interval.
      const block = blocks[sel.slotIndex]
      const over = isSessionBlockOver(
        {
          date: session.session_date,
          startTime: block?.startTime ?? session.start_time,
          endTime: block?.endTime ?? session.end_time,
        },
        nowMs,
      )
      if (over) {
        return NextResponse.json({ error: 'invalid_sessions' }, { status: 409 })
      }
    }

    validSelections = input.selections.map((s) => ({
      sessionId: s.sessionId,
      slotIndex: s.slotIndex,
      price_pence: pricePer,
    }))
    sessionsPaidFor = validSelections.length
    coachAmountPence = pricePer * validSelections.length
  } else {
    if (programme.camp_mode) {
      return badRequest('camp_block_unsupported')
    }
    const blockPrice = programme.block_price_pence
    if (blockPrice === null || blockPrice <= 0) return badRequest('block_price_unavailable')

    // LATE-JOIN-1 (BR-18): the coach's late-join rule decides whether a
    // programme that has STARTED (first session start passed, Europe/London)
    // can still be bought, and at what coach price. Runs after the ended
    // guard and BEFORE the commission lookup, the enrolment insert and the
    // Stripe intent — a refusal writes nothing and charges nothing. A
    // programme that has not started, or whose coach has not chosen a rule
    // (default full_price), prices exactly as before: the whole block price.
    lateJoin = lateJoinQuote(
      {
        policy: parseLateJoinPolicy(programme.late_join_policy),
        blockPricePence: blockPrice,
        sessions: blockSchedule,
      },
      Date.now(),
    )
    if (!lateJoin.open || lateJoin.coachAmountPence === null) {
      return NextResponse.json({ error: 'late_join_closed' }, { status: 409 })
    }
    coachAmountPence = lateJoin.coachAmountPence
    // Pro-rata buys the remaining sessions only; otherwise the whole block.
    sessionsPaidFor = lateJoin.proRated
      ? lateJoin.remainingSessions
      : (programme.block_session_count ?? null)
  }

  // 6. Commission + total (BR-01/BR-02) — rate from platform_config, never hardcoded.
  const { data: config, error: configError } = await supabase
    .from('platform_config')
    .select('default_commission_rate')
    .limit(1)
    .single()

  if (configError || !config) {
    console.error(`${LOG} platform_config lookup failed:`, configError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }

  const commissionRate = Number(config.default_commission_rate)
  if (!Number.isFinite(commissionRate) || commissionRate < 0) {
    console.error(`${LOG} invalid commission rate:`, config.default_commission_rate)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
  const { commissionPence, parentTotalPence } = computeBookingTotals(coachAmountPence, commissionRate)
  const currency = programme.currency || 'GBP'

  // LATE-JOIN-1: never charge a figure the parent was not shown. If the
  // checkout sent the total it displayed and ours differs (a session started,
  // or the coach changed the rule or price, since the page loaded), refuse
  // before anything is written. A reduced (pro-rata) price is only ever
  // charged to a client that confirmed it — an older client that sends no
  // figure is refused rather than charged an amount it did not display.
  if (lateJoin) {
    const mismatch =
      input.expectedTotalPence !== null && input.expectedTotalPence !== parentTotalPence
    const unconfirmedProRata = lateJoin.proRated && input.expectedTotalPence === null
    if (mismatch || unconfirmedProRata) {
      return NextResponse.json(
        { error: 'price_changed', totalPence: parentTotalPence },
        { status: 409 },
      )
    }
  }

  // 7. Capacity — same semantics as the guest route (camp = per-slot via
  //    reserve_camp_slot_sessions in step 9; non-camp = programme-level check).
  if (!programme.camp_mode && programme.current_spots >= programme.max_spots) {
    return NextResponse.json({ error: 'spots_taken' }, { status: 409 })
  }

  // 8. Create the enrolment in payment_status='pending', attached to the
  //    parent's REAL profile. No provisional user is created (BUG-79).
  //    child_profile_id is the ownership-verified pick from step 2a, or null
  //    for a typed one-off participant (PROGRAMME-CHILD-PICKER).
  const reference = generateBookingReference(new Date().getUTCFullYear())

  const { data: enrolment, error: enrolmentError } = await supabase
    .from('group_programme_enrolments')
    .insert({
      programme_id: programme.id,
      booked_by_user_id: context.userProfile.id,
      child_profile_id: input.childProfileId,
      player_profile_id: null,
      payment_type: 'platform',
      payment_model: input.paymentType === 'block_upfront' ? 'block' : 'per_session',
      block_amount_pence: input.paymentType === 'block_upfront' ? coachAmountPence : null,
      sessions_paid_for: sessionsPaidFor,
      // LATE-JOIN-1: which session the participant joins at, and a snapshot
      // of the coach's rule at purchase (audit — the amounts below are what
      // was charged, so a later rule change never touches this enrolment).
      // Block path only; per-session rows keep the column defaults.
      ...(lateJoin
        ? {
            joined_at_session_number: lateJoin.joinSessionNumber,
            late_join_policy: parseLateJoinPolicy(programme.late_join_policy),
          }
        : {}),
      participant_name: input.participantName,
      participant_age: input.participantAge,
      status: 'active',
      payment_status: 'pending',
      enrolment_reference: reference,
      coach_amount_pence: coachAmountPence,
      commission_pence: commissionPence,
      parent_total_pence: parentTotalPence,
      commission_rate: commissionRate,
      currency,
    })
    .select('id')
    .single()

  if (enrolmentError || !enrolment) {
    console.error(`${LOG} enrolment insert failed:`, enrolmentError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }

  // Rollback marks the enrolment failed/cancelled (soft, never hard DELETE).
  // user_profiles is NEVER touched — this is a real account.
  const softFailEnrolment = async (): Promise<void> => {
    const { error } = await supabase
      .from('group_programme_enrolments')
      .update({ payment_status: 'failed', status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', enrolment.id)
    if (error) console.error(`${LOG} rollback enrolment soft-fail failed:`, error)
  }

  // 9. Per-session: record exactly which (session, slot) pairs were paid for.
  if (input.paymentType === 'per_session') {
    if (programme.camp_mode) {
      const { data: reserveResult, error: reserveError } = await supabase.rpc(
        'reserve_camp_slot_sessions',
        {
          p_enrolment_id: enrolment.id,
          p_price_pence: validSelections[0]?.price_pence ?? 0,
          p_selections: validSelections.map((s) => ({
            sessionId: s.sessionId,
            slotIndex: s.slotIndex,
          })),
        },
      )

      if (reserveError) {
        console.error(`${LOG} slot reservation failed:`, reserveError)
        await softFailEnrolment()
        return NextResponse.json({ error: 'internal_error' }, { status: 500 })
      }

      const reserve = reserveResult as { ok: boolean; full?: { sessionId: string; slotIndex: number }[] }
      if (!reserve.ok) {
        await softFailEnrolment()
        return NextResponse.json(
          { error: 'slot_full', full: reserve.full ?? [] },
          { status: 409 },
        )
      }
    } else {
      const { error: sessionsInsertError } = await supabase
        .from('group_programme_enrolment_sessions')
        .insert(
          validSelections.map((s) => ({
            enrolment_id: enrolment.id,
            group_programme_session_id: s.sessionId,
            price_pence: s.price_pence,
          })),
        )

      if (sessionsInsertError) {
        console.error(`${LOG} enrolment sessions insert failed:`, sessionsInsertError)
        await softFailEnrolment()
        return NextResponse.json({ error: 'internal_error' }, { status: 500 })
      }
    }
  }

  // 10. Stripe PaymentIntent for the full parent total. Key prefers the
  //     client-stable token (retry reuses the intent); falls back to the
  //     enrolment UUID when absent or burned.
  const piKey =
    idempotencyKey && !tokenKeyBurned ? idempotencyKey : `parent-enrolment-${enrolment.id}`

  // Confirmation recipient — from the SESSION, never the client body. The
  // enrolment webhook reads guest_email/guest_name; filling them here keeps
  // the webhook + email system untouched.
  const { data: bookerProfile } = await supabase
    .from('user_profiles')
    .select('full_name')
    .eq('id', context.userProfile.id)
    .maybeSingle()
  const recipientEmail = context.user.email ?? ''
  const recipientName = bookerProfile?.full_name ?? ''
  if (!recipientEmail) {
    // The enrolment webhook skips the email when guest_email is absent —
    // surface it here so a charged-but-unnotified parent is never silent.
    console.error(`${LOG} no session email for user profile ${context.userProfile.id}; confirmation email will not send`)
  }

  let paymentIntent: Stripe.PaymentIntent
  try {
    const stripe = getStripe()
    paymentIntent = await stripe.paymentIntents.create(
      {
        amount: parentTotalPence,
        currency: currency.toLowerCase(),
        payment_method_types: ['card'],
        metadata: {
          enrolment_id: enrolment.id,
          enrolment_reference: reference,
          programme_id: programme.id,
          coach_id: input.coachId,
          ...(recipientEmail ? { guest_email: recipientEmail } : {}),
          ...(recipientName ? { guest_name: recipientName } : {}),
          participant_name: input.participantName,
          ...(input.participantAge !== null
            ? { participant_age: String(input.participantAge) }
            : {}),
        },
      },
      { idempotencyKey: piKey },
    )
  } catch (err) {
    console.error(`${LOG} Stripe PaymentIntent creation failed:`, err)
    await softFailEnrolment()
    return NextResponse.json({ error: 'payment_init_failed' }, { status: 502 })
  }

  if (!paymentIntent.client_secret) {
    console.error(`${LOG} PaymentIntent has no client_secret`)
    await softFailEnrolment()
    return NextResponse.json({ error: 'payment_init_failed' }, { status: 502 })
  }

  // 11. Persist the payment_intents audit row keyed on enrolment_id.
  const { error: piError } = await supabase.from('payment_intents').insert({
    enrolment_id: enrolment.id,
    stripe_payment_intent_id: paymentIntent.id,
    amount_pence: parentTotalPence,
    currency,
    status: 'pending',
    stripe_status: paymentIntent.status,
    application_fee_pence: commissionPence,
    coach_transfer_amount_pence: coachAmountPence,
    idempotency_key: piKey,
  })

  if (piError) {
    console.error(`${LOG} payment_intents insert failed:`, piError)
    try {
      await getStripe().paymentIntents.cancel(paymentIntent.id)
    } catch (cancelErr) {
      console.error(`${LOG} failed to cancel orphaned PI:`, cancelErr)
    }
    await softFailEnrolment()
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }

  return NextResponse.json({
    clientSecret: paymentIntent.client_secret,
    enrolmentReference: reference,
    enrolmentId: enrolment.id,
  })
}
