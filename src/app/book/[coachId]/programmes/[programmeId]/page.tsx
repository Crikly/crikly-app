import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { PublicHeader } from '@/components/nav/PublicHeader'
import { PublicFooter } from '@/components/public/PublicFooter'
import {
  GuestEnrolmentFlow,
  type AuthedEnrolmentContext,
} from '@/components/booking/GuestEnrolmentFlow'
import type { BookingSummary } from '@/components/booking/BookingSummaryCard'
import { createClient } from '@/lib/supabase/server'
import { loadChildSelectorOptions } from '@/lib/children/load-child-selector-options'
import { fetchProgrammeDetail } from '@/app/coaches/[id]/programmes/[programmeId]/_components/_data/programmeDetail'
import { displayCommissionPence } from '@/lib/booking/commission-display'
import { getCommissionRate } from '@/lib/booking/commission-rate'
import { enrolmentSessionsSummary } from '@/lib/programmes/late-join-summary'
import { parseSelectionList, encodeSelection } from '@/lib/booking/slot-selection'

// P-00c-ENROL — guest programme-enrolment checkout page. Mirrors the 1-to-1
// /book/[coachId] page: parses the selection from query params, builds a
// BookingSummary (commission added ON TOP per BR-01 — same "Platform fee" line
// as the 1-to-1 checkout), and renders the GuestEnrolmentFlow. Server-side price
// is authoritative; the summary here is display only.
//   per_session:   ?sessions=id1,id2,id3
//   block_upfront: ?block=true

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

// BUG-79: detect a signed-in PARENT so the enrolment attaches to their real
// account instead of a provisional profile. Same detection as
// loadAuthedCheckout on /book/[coachId] (P-10 bug 4): RLS server client,
// parent role required. Null for guests AND for signed-in non-parents (e.g.
// a coach previewing) — both keep the guest path, byte-identical.
//
// PROGRAMME-CHILD-PICKER: the parent's saved children ride along as
// ChildSelector options, assembled SERVER-SIDE with the RLS client (COPPA —
// child data is never fetched from the browser). loadChildSelectorOptions
// returns null when the user has no parent_profiles row; that degrades to an
// empty list here (the parent-role gate above already decided authed mode).
async function loadAuthedCheckout(): Promise<AuthedEnrolmentContext | null> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return null

    const { data: profile } = await supabase
      .from('user_profiles')
      .select('id, full_name, phone, location_city, location_postcode')
      .eq('auth_user_id', user.id)
      .single()
    if (!profile) return null

    const { data: parentRole } = await supabase
      .from('user_roles')
      .select('role')
      .eq('user_profile_id', profile.id)
      .eq('role', 'parent')
      .maybeSingle()
    if (!parentRole) return null

    const childrenList = (await loadChildSelectorOptions()) ?? []

    return {
      fullName: profile.full_name ?? '',
      email: user.email ?? '',
      phone: profile.phone ?? '',
      townCity: profile.location_city ?? '',
      postcode: profile.location_postcode ?? '',
      childrenList,
    }
  } catch (error) {
    console.error('[ProgrammeEnrolmentCheckoutPage] authed-checkout detection failed:', error)
    return null
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ coachId: string; programmeId: string }>
}): Promise<Metadata> {
  const { coachId, programmeId } = await params
  const programme = await fetchProgrammeDetail(coachId, programmeId)
  if (!programme) return { title: 'Complete your enrolment · Crikly' }
  return {
    title: `Enrol — ${programme.title} · Crikly`,
    description: `Complete your enrolment in ${programme.title} with ${programme.coach.fullName}.`,
  }
}

export default async function ProgrammeEnrolmentCheckoutPage({
  params,
  searchParams,
}: {
  params: Promise<{ coachId: string; programmeId: string }>
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const { coachId, programmeId } = await params
  const sp = await searchParams

  const [programme, authedCheckout] = await Promise.all([
    fetchProgrammeDetail(coachId, programmeId),
    loadAuthedCheckout(),
  ])
  if (!programme) notFound()
  // BUG-PAST-PROGRAMME: no checkout for a programme that has ended — a saved
  // or shared checkout URL is not found. The enrolment API refuses it too.
  if (!programme.enrolmentOpen) notFound()

  const isBlock = firstParam(sp.block) === 'true'
  const sessionsParam = firstParam(sp.sessions)

  let paymentType: 'per_session' | 'block_upfront'
  let selectedSessionIds: string[] = []
  let coachSubtotalPence: number
  let scheduleSummary: string
  let sessionsSummary: string

  if (isBlock) {
    // Block enrol — the whole programme. BUG-23 (approved ruling): camps are
    // per_session only, so a block checkout for a camp is never a valid URL.
    if (programme.campMode) notFound()
    if (programme.paymentType !== 'block_upfront' || programme.blockTotalPence === null) notFound()
    paymentType = 'block_upfront'
    // LATE-JOIN-1: once the programme has started, the coach's rule decides
    // whether it can still be bought and at what price — the same quote the
    // enrolment API charges from. Closed to late joiners = no checkout, like
    // an ended programme.
    const lateJoin = programme.lateJoin
    if (lateJoin && (!lateJoin.open || lateJoin.coachAmountPence === null)) notFound()
    coachSubtotalPence = lateJoin?.coachAmountPence ?? programme.blockTotalPence
    scheduleSummary = programme.spanLabel ?? programme.scheduleLabel
    sessionsSummary = enrolmentSessionsSummary({
      paymentModel: 'block',
      sessionsPaidFor: lateJoin?.proRated ? lateJoin.remainingSessions : programme.sessionCount,
      joinedAtSessionNumber: lateJoin?.joinSessionNumber ?? 1,
      lateJoinPolicy: lateJoin?.policy ?? null,
    })
  } else if (sessionsParam) {
    // Per-session enrol — BUG-23: entries are (sessionId, slotIndex) pairs
    // ("uuid" = slot 0, "uuid.N" = camp block N). Each pair prices at the
    // per-session rate — a full camp day (both slots) is 2×. Display only:
    // the API re-derives the authoritative amount from DB rows.
    if (programme.paymentType !== 'per_session' || programme.pricePerSessionPence === null) notFound()
    paymentType = 'per_session'
    const parsed = parseSelectionList(sessionsParam.split(',').filter(Boolean))
    if (!parsed || parsed.length === 0) notFound()

    // Validate each pair against the programme's real sessions. programmeDetail
    // flattens camp slots into one SessionView per block, so the number of
    // views sharing a sessionId IS that session's block count.
    const blockCountBySession = new Map<string, number>()
    for (const s of programme.sessions) {
      blockCountBySession.set(s.sessionId, (blockCountBySession.get(s.sessionId) ?? 0) + 1)
    }
    const valid = parsed.filter(
      (sel) => sel.slotIndex < (blockCountBySession.get(sel.sessionId) ?? 0),
    )
    if (valid.length !== parsed.length || valid.length === 0) notFound()

    selectedSessionIds = valid.map(encodeSelection)
    coachSubtotalPence = programme.pricePerSessionPence * valid.length
    scheduleSummary = programme.scheduleLabel
    sessionsSummary = `${valid.length} session${valid.length !== 1 ? 's' : ''}`
  } else {
    // No valid selection in the URL.
    notFound()
  }

  // BUG-70: real rate from platform_config so the displayed fee matches the
  // amount POST /api/guest/programme-enrolments will actually charge.
  const commissionRate = await getCommissionRate()

  const summary: BookingSummary = {
    coachName: programme.coach.fullName,
    sportLabel: programme.sportName,
    sessionDate: programme.title,
    sessionTime: scheduleSummary,
    sessionType: sessionsSummary,
    sessionFeePence: coachSubtotalPence,
    platformFeePence: displayCommissionPence(coachSubtotalPence, commissionRate),
  }

  return (
    <main className="min-h-screen bg-white">
      <PublicHeader />
      <div className="mx-auto w-full max-w-6xl px-5 py-5 lg:px-10 lg:pt-6 lg:pb-14">
        <GuestEnrolmentFlow
          coachId={programme.coach.id}
          programmeId={programme.id}
          paymentType={paymentType}
          selectedSessionIds={selectedSessionIds}
          summary={summary}
          authedCheckout={authedCheckout}
        />
      </div>
      <PublicFooter variant="links" />
    </main>
  )
}
