// P-00c-ENROL — POST /api/guest/programme-enrolments
//
// Guest (logged-out) programme enrolment checkout. Mirrors POST /api/guest/bookings
// exactly: creates a provisional user, a pending_payment enrolment, and a Stripe
// PaymentIntent, then returns the client secret for the Payment Element. The Stripe
// webhook (payment_intent.succeeded) flips the enrolment to payment_status='succeeded'
// and atomically claims a programme spot (BR-06 instant confirmation).
//
// Security non-negotiables (identical to the 1-to-1 guest route):
//   - Service-role client ONLY. Provisional users have no auth credentials.
//   - Money is NEVER trusted from the client. We re-derive the canonical price from
//     group_programmes / group_programme_sessions and add commission ON TOP (BR-01).
//   - All amounts are integer pence. Stripe is charged parent_total_pence.
//   - No card data ever touches this route — Stripe Elements collects it.
//
// Funds flow (same MVP shape as /api/guest/bookings, approved P-00c-ENROL S0):
// a plain PaymentIntent for the full parent_total; the coach/commission split is
// recorded on payment_intents for the payout system to action later.

import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createAdminClient } from '@/lib/supabase/admin'
import { getStripe } from '@/lib/stripe/client'
import { parseSelectionList, type SlotSelection } from '@/lib/booking/slot-selection'
import { expandSessionBlocks } from '@/lib/availability/campSlots'
import {
  isSessionBlockOver,
  programmeBookability,
  type BookabilitySession,
} from '@/lib/programmes/bookability'
import { lateJoinQuote, parseLateJoinPolicy, type LateJoinQuote } from '@/lib/programmes/late-join'
import {
  generateBookingReference,
  computeBookingTotals,
  isValidEmail,
} from '@/lib/booking/guest-checkout'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PROVISIONAL_MONTHS = 6

type PaymentType = 'per_session' | 'block_upfront'

interface GuestDetails {
  fullName: string
  email: string
  phone: string
  address: string
  townCity: string
  postcode: string
}

interface EnrolmentInput {
  coachId: string
  programmeId: string
  paymentType: PaymentType
  /** Deduped (sessionId, slotIndex) pairs — identity only, never price. */
  selections: SlotSelection[]
  /** Who the programme is for — REQUIRED (BUG-20, mirrors UX-16 on bookings). */
  participantName: string
  /** Age in years. Optional — children have it, adult players may not. */
  participantAge: number | null
  idempotencyToken: string | null
  /**
   * LATE-JOIN-1: the parent total (integer pence) the checkout page showed.
   * Never used as a price — only compared with the server's own figure so a
   * parent is never charged an amount they were not shown. Block path only.
   */
  expectedTotalPence: number | null
  guest: GuestDetails
}

function badRequest(error: string): NextResponse {
  return NextResponse.json({ error }, { status: 400 })
}

/** Narrow the untrusted JSON body to EnrolmentInput. No `any`. */
function parseBody(raw: unknown): EnrolmentInput | null {
  if (typeof raw !== 'object' || raw === null) return null
  const b = raw as Record<string, unknown>
  const g = b.guest as Record<string, unknown> | undefined

  if (typeof b.coachId !== 'string' || b.coachId.length === 0) return null
  if (typeof b.programmeId !== 'string' || b.programmeId.length === 0) return null
  if (b.paymentType !== 'per_session' && b.paymentType !== 'block_upfront') return null

  // selectedSessionIds: required + non-empty for per_session; ignored for
  // block. Entries are slot-selection wire strings — "uuid" (slot 0) or
  // "uuid.N" (camp block N, BUG-23). parseSelectionList rejects the whole
  // body on any malformed entry and dedupes by (session, slot) PAIR so a
  // tampered body can't pay once but list a slot twice.
  let selections: SlotSelection[] = []
  if (b.paymentType === 'per_session') {
    if (!Array.isArray(b.selectedSessionIds) || b.selectedSessionIds.length === 0) return null
    if (!b.selectedSessionIds.every((s) => typeof s === 'string' && s.length > 0)) return null
    const parsed = parseSelectionList(b.selectedSessionIds as string[])
    if (!parsed || parsed.length === 0) return null
    selections = parsed
  }

  if (typeof g !== 'object' || g === null) return null
  if (typeof g.fullName !== 'string' || g.fullName.trim().length === 0) return null
  if (!isValidEmail(g.email)) return null

  // BUG-20: participant name is REQUIRED for every guest enrolment — it is
  // what the coach's roster shows ("who am I coaching?"). Length-bounded like
  // other free text; mirrors POST /api/guest/bookings (UX-16).
  if (
    typeof b.participantName !== 'string' ||
    b.participantName.trim().length === 0 ||
    b.participantName.trim().length > 100
  ) {
    return null
  }

  // Age is optional (adult players may omit it) but must be a sane integer
  // when present — mirrors the migration-039 DB CHECK (1–99).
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
    idempotencyToken: token,
    expectedTotalPence,
    guest: {
      fullName: g.fullName.trim(),
      email: (g.email as string).trim().toLowerCase(),
      phone: typeof g.phone === 'string' ? g.phone.trim() : '',
      address: typeof g.address === 'string' ? g.address.trim() : '',
      townCity: typeof g.townCity === 'string' ? g.townCity.trim() : '',
      postcode: typeof g.postcode === 'string' ? g.postcode.trim() : '',
    },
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

  const supabase = createAdminClient()

  // 1b. Idempotency: a client retry with the same token returns the existing
  //     enrolment + PaymentIntent instead of creating orphans.
  const idempotencyKey = input.idempotencyToken ? `guest-enrolment-${input.idempotencyToken}` : null
  // LATE-JOIN-1: set when the token's stored intent must not be replayed; the
  // fresh attempt then uses a per-enrolment Stripe key (the token's key is
  // spent — Stripe would reject it with a different amount).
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
        .select('enrolment_reference, parent_total_pence')
        .eq('id', existingPi.enrolment_id)
        .maybeSingle()

      // LATE-JOIN-1: never replay an intent for a total the parent is no
      // longer being shown. A pro-rata price falls each time a session starts,
      // so a retry that confirms a different total must get a fresh attempt
      // (priced now, under a fresh Stripe key) — not the stored secret.
      const totalNoLongerShown =
        !!existingEnrolment &&
        input.expectedTotalPence !== null &&
        existingEnrolment.parent_total_pence !== input.expectedTotalPence

      if (totalNoLongerShown) {
        tokenKeyBurned = true
      } else {
        try {
          const pi = await getStripe().paymentIntents.retrieve(existingPi.stripe_payment_intent_id)
          if (pi.client_secret && existingEnrolment) {
            return NextResponse.json({
              clientSecret: pi.client_secret,
              enrolmentReference: existingEnrolment.enrolment_reference,
              enrolmentId: existingPi.enrolment_id,
            })
          }
        } catch (err) {
          console.error('[POST /api/guest/programme-enrolments] idempotent PI retrieve failed:', err)
          // Fall through and let a fresh attempt proceed.
        }
      }
    }
  }

  // 2. Confirm the coach is real and bookable.
  const { data: coach, error: coachError } = await supabase
    .from('coach_profiles')
    .select('id, is_profile_live, is_paused, is_suspended, deleted_at')
    .eq('id', input.coachId)
    .is('deleted_at', null)
    .maybeSingle()

  if (coachError) {
    console.error('[POST /api/guest/programme-enrolments] coach lookup failed:', coachError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
  if (!coach || !coach.is_profile_live || coach.is_paused || coach.is_suspended) {
    return NextResponse.json({ error: 'coach_unavailable' }, { status: 404 })
  }

  // 3. Fetch the programme; it must be active and belong to this coach.
  const { data: programme, error: programmeError } = await supabase
    .from('group_programmes')
    .select(
      'id, coach_profile_id, payment_type, price_per_session_pence, block_price_pence, block_session_count, max_spots, current_spots, currency, status, deleted_at, camp_mode, ends_at, late_join_policy',
    )
    .eq('id', input.programmeId)
    .is('deleted_at', null)
    .maybeSingle()

  if (programmeError) {
    console.error('[POST /api/guest/programme-enrolments] programme lookup failed:', programmeError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
  if (!programme || programme.status !== 'active' || programme.coach_profile_id !== input.coachId) {
    return NextResponse.json({ error: 'programme_unavailable' }, { status: 404 })
  }
  // The client's payment type must match how the coach configured the programme.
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
      console.error('[POST /api/guest/programme-enrolments] programme sessions lookup failed:', scheduleError)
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

  // 4. Re-derive the canonical COACH price server-side (never trust the client).
  //    Commission is added ON TOP (BR-01) in step 5.
  //
  //    BUG-23: pricing is per (session, slot) PAIR. Each camp slot is one
  //    session at the per-session price; a full camp day (both slots) is 2×
  //    (Lasith ruling, 5–6 Jul 2026). Non-camp sessions have exactly one
  //    block, so pairs ≡ session rows and the maths is unchanged.
  let coachAmountPence: number
  let sessionsPaidFor: number | null = null
  // LATE-JOIN-1: set on the block path only.
  let lateJoin: LateJoinQuote | null = null
  let validSelections: { sessionId: string; slotIndex: number; price_pence: number }[] = []

  if (input.paymentType === 'per_session') {
    const pricePer = programme.price_per_session_pence
    if (pricePer === null || pricePer <= 0) return badRequest('session_price_unavailable')

    // Only sessions that belong to this programme, are still scheduled, and are
    // not in the past can be paid for. slots is fetched so each pair's
    // slotIndex can be bounds-checked against the session's REAL block count.
    const sessionIds = [...new Set(input.selections.map((s) => s.sessionId))]
    const { data: sessionRows, error: sessionError } = await supabase
      .from('group_programme_sessions')
      .select('id, session_date, status, start_time, end_time, slots')
      .eq('group_programme_id', programme.id)
      .in('id', sessionIds)

    if (sessionError) {
      console.error('[POST /api/guest/programme-enrolments] session lookup failed:', sessionError)
      return NextResponse.json({ error: 'internal_error' }, { status: 500 })
    }

    // BUG-PAST-PROGRAMME 1c: a session is bookable until its END time in
    // Europe/London (checked per selected block in the loop below) — not for
    // the whole calendar day, and not on the server's UTC date.
    const nowMs = Date.now()
    const usableById = new Map(
      (sessionRows ?? []).filter((s) => s.status === 'scheduled').map((s) => [s.id, s]),
    )

    // Every requested PAIR must resolve to a usable session and a real block —
    // otherwise the page is stale or the body was tampered with. Non-camp
    // programmes only ever have block 0 (expandSessionBlocks returns the row's
    // single interval), so a crafted "uuid.1" against a non-camp session
    // rejects here.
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
    // BUG-23 (approved ruling): camp programmes are per_session ONLY — a
    // block price cannot say what a "whole programme" of multi-slot days
    // covers. No camp+block programme exists; this guards legacy/manual data.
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

  // 5. Commission + total (BR-01/BR-02) — rate from platform_config, never hardcoded.
  const { data: config, error: configError } = await supabase
    .from('platform_config')
    .select('default_commission_rate')
    .limit(1)
    .single()

  if (configError || !config) {
    console.error('[POST /api/guest/programme-enrolments] platform_config lookup failed:', configError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }

  const commissionRate = Number(config.default_commission_rate)
  // Guard against a non-numeric rate — NaN would propagate into the Stripe amount.
  if (!Number.isFinite(commissionRate) || commissionRate < 0) {
    console.error('[POST /api/guest/programme-enrolments] invalid commission rate:', config.default_commission_rate)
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

  // 6. Capacity. BUG-23 ruling 3: camp capacity is PER SLOT — max_spots
  //    applies to each (session, slot) independently, current_spots stays 0,
  //    and the authoritative atomic guard is reserve_camp_slot_sessions() in
  //    step 9 (which 409s BEFORE any Stripe intent). Non-camp keeps the
  //    programme-level soft check here + increment_programme_spots() at
  //    confirm (S0 decision 3) — byte-identical to pre-BUG-23.
  if (!programme.camp_mode && programme.current_spots >= programme.max_spots) {
    return NextResponse.json({ error: 'spots_taken' }, { status: 409 })
  }

  // 7. Create the provisional user (mirrors /api/guest/bookings).
  const provisionalUntil = new Date()
  provisionalUntil.setMonth(provisionalUntil.getMonth() + PROVISIONAL_MONTHS)

  const { data: profile, error: profileError } = await supabase
    .from('user_profiles')
    .insert({
      auth_user_id: null,
      full_name: input.guest.fullName,
      phone: input.guest.phone || null,
      location_city: input.guest.townCity || null,
      location_postcode: input.guest.postcode || null,
      is_provisional: true,
      provisional_until: provisionalUntil.toISOString(),
      active_role: 'parent',
    })
    .select('id')
    .single()

  if (profileError || !profile) {
    console.error('[POST /api/guest/programme-enrolments] provisional user insert failed:', profileError)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }

  const softDeleteProfile = async (): Promise<void> => {
    const { error } = await supabase
      .from('user_profiles')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', profile.id)
    if (error) console.error('[POST /api/guest/programme-enrolments] rollback profile soft-delete failed:', error)
  }

  // 8. Create the enrolment in payment_status='pending'. The enrolment table has
  //    no deleted_at — rollback marks it failed/cancelled (soft, never hard DELETE).
  const reference = generateBookingReference(new Date().getUTCFullYear())

  const { data: enrolment, error: enrolmentError } = await supabase
    .from('group_programme_enrolments')
    .insert({
      programme_id: programme.id,
      booked_by_user_id: profile.id,
      child_profile_id: null,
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
      // BUG-20: snapshot of who the programme is for — guests have no
      // child_profiles row, so this is the coach roster's only source.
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
    console.error('[POST /api/guest/programme-enrolments] enrolment insert failed:', enrolmentError)
    await softDeleteProfile()
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }

  const softFailEnrolment = async (): Promise<void> => {
    const { error } = await supabase
      .from('group_programme_enrolments')
      .update({ payment_status: 'failed', status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', enrolment.id)
    if (error) console.error('[POST /api/guest/programme-enrolments] rollback enrolment soft-fail failed:', error)
  }

  // 9. Per-session: record exactly which (session, slot) pairs were paid for.
  //
  //    CAMP programmes go through reserve_camp_slot_sessions() (migration 040):
  //    an atomic lock-count-insert so two parents racing for the last spot of
  //    one slot serialize — the loser gets a clean 409 HERE, before any Stripe
  //    intent exists (per-slot capacity, BUG-23 ruling 3; occupancy counts
  //    succeeded + sub-15-minute pending holds).
  //
  //    Non-camp keeps the plain insert (slot_index defaults to 0) and the
  //    programme-level capacity semantics above — byte-identical to pre-BUG-23.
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
        console.error('[POST /api/guest/programme-enrolments] slot reservation failed:', reserveError)
        await softFailEnrolment()
        await softDeleteProfile()
        return NextResponse.json({ error: 'internal_error' }, { status: 500 })
      }

      const reserve = reserveResult as { ok: boolean; full?: { sessionId: string; slotIndex: number }[] }
      if (!reserve.ok) {
        await softFailEnrolment()
        await softDeleteProfile()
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
        console.error('[POST /api/guest/programme-enrolments] enrolment sessions insert failed:', sessionsInsertError)
        await softFailEnrolment()
        await softDeleteProfile()
        return NextResponse.json({ error: 'internal_error' }, { status: 500 })
      }
    }
  }

  // 10. Create the Stripe PaymentIntent for the full parent total.
  const piKey =
    idempotencyKey && !tokenKeyBurned ? idempotencyKey : `guest-enrolment-${enrolment.id}`
  let paymentIntent: Stripe.PaymentIntent
  try {
    const stripe = getStripe()
    paymentIntent = await stripe.paymentIntents.create(
      {
        amount: parentTotalPence,
        currency: currency.toLowerCase(),
        // Card only — same wallet/Link suppression rationale as /api/guest/bookings.
        payment_method_types: ['card'],
        metadata: {
          enrolment_id: enrolment.id,
          enrolment_reference: reference,
          programme_id: programme.id,
          coach_id: input.coachId,
          // The guest email/name live nowhere else — stash them so the
          // payment_intent.succeeded webhook can send the confirmation.
          guest_email: input.guest.email,
          guest_name: input.guest.fullName,
          // BUG-20: the confirmation email says who the programme is for
          // (UX-16 parity with /api/guest/bookings). Stripe metadata values
          // are strings; age omitted when not given.
          participant_name: input.participantName,
          ...(input.participantAge !== null
            ? { participant_age: String(input.participantAge) }
            : {}),
        },
      },
      { idempotencyKey: piKey },
    )
  } catch (err) {
    console.error('[POST /api/guest/programme-enrolments] Stripe PaymentIntent creation failed:', err)
    await softFailEnrolment()
    await softDeleteProfile()
    return NextResponse.json({ error: 'payment_init_failed' }, { status: 502 })
  }

  if (!paymentIntent.client_secret) {
    console.error('[POST /api/guest/programme-enrolments] PaymentIntent has no client_secret')
    await softFailEnrolment()
    await softDeleteProfile()
    return NextResponse.json({ error: 'payment_init_failed' }, { status: 502 })
  }

  // 11. Persist the payment_intents audit row keyed on enrolment_id (booking_id
  //     stays null — the XOR CHECK from migration 033 enforces exactly one).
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
    console.error('[POST /api/guest/programme-enrolments] payment_intents insert failed:', piError)
    try {
      await getStripe().paymentIntents.cancel(paymentIntent.id)
    } catch (cancelErr) {
      console.error('[POST /api/guest/programme-enrolments] failed to cancel orphaned PI:', cancelErr)
    }
    await softFailEnrolment()
    await softDeleteProfile()
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }

  return NextResponse.json({
    clientSecret: paymentIntent.client_secret,
    enrolmentReference: reference,
    enrolmentId: enrolment.id,
  })
}
