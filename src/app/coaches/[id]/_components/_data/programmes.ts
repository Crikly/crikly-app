// P-00b: server-side fetch of a coach's bookable group programmes (Model A) for
// the public profile. Read directly via the RLS-respecting SSR client — NOT via
// the existing /api/coaches/[id] route (which must not be modified). The
// group_programmes_select_public RLS policy is USING (status = 'active'), so an
// anonymous visitor only ever receives active rows; a programme at capacity is
// still status='active' and is surfaced as "Full" (derived from current_spots).

import { createClient } from '@/lib/supabase/server'
import { programmeBookability, type BookabilitySession } from '@/lib/programmes/bookability'
import { lateJoinQuote, parseLateJoinPolicy } from '@/lib/programmes/late-join'
import type { ProgrammeCardData } from '../ProgrammesCarousel'

const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MON_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function hhmm(t: string | null): string | null {
  if (!t) return null
  const parts = t.split(':')
  if (parts.length < 2) return null
  return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`
}

// Display-only end-time for the schedule label. Sessions don't run past
// midnight in practice; the modulo keeps the label sane if one ever did.
function addMinutes(hhmmStr: string, mins: number): string {
  const [h, m] = hhmmStr.split(':').map(Number)
  const total = h * 60 + m + mins
  const hh = Math.floor((total % 1440) / 60)
  const mm = total % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

interface ProgrammeRow {
  id: string
  title: string
  sport_id: string
  age_groups: string[] | null
  schedule_type: string
  day_of_week: number | null
  days_of_week: number[] | null
  start_time: string | null
  duration_minutes: number
  max_spots: number
  current_spots: number
  price_per_session_pence: number
  block_price_pence: number | null
  block_session_count: number | null
  payment_type: string
  late_join_policy: string | null
  venue_name: string | null
  starts_at: string | null
  ends_at: string | null
  status: string
  image_url: string | null
}

/** PostgREST's default max-rows for an unbounded read. */
const SESSION_READ_CAP = 1000

interface ProgrammeSessionRow extends BookabilitySession {
  group_programme_id: string
}

/**
 * BUG-PAST-PROGRAMME: drop programmes that have ended (last non-cancelled
 * session over, Europe/London) so the profile never offers "Reserve a spot"
 * on a programme nobody can attend. Same rule the enrolment API enforces
 * (src/lib/programmes/bookability.ts). Pure — exported for tests.
 */
export function filterBookableProgrammes<T extends Pick<ProgrammeRow, 'id' | 'ends_at'>>(
  rows: T[],
  sessions: ProgrammeSessionRow[],
  nowMs: number,
): T[] {
  const byProgramme = new Map<string, ProgrammeSessionRow[]>()
  for (const s of sessions) {
    const list = byProgramme.get(s.group_programme_id) ?? []
    list.push(s)
    byProgramme.set(s.group_programme_id, list)
  }
  return rows.filter(
    (r) => programmeBookability({ sessions: byProgramme.get(r.id) ?? [], endsAt: r.ends_at }, nowMs).open,
  )
}

function buildSchedule(r: ProgrammeRow): string {
  const start = hhmm(r.start_time)
  const days =
    r.days_of_week && r.days_of_week.length > 0
      ? r.days_of_week
      : r.day_of_week !== null && r.day_of_week !== undefined
        ? [r.day_of_week]
        : []
  let dayPart = ''
  if (days.length === 1) dayPart = `Every ${DAY_ABBR[days[0]] ?? ''}`.trim()
  else if (days.length > 1) dayPart = days.map(d => DAY_ABBR[d] ?? '').filter(Boolean).join(', ')
  const timePart = start ? `${start} – ${addMinutes(start, r.duration_minutes)}` : ''
  return [dayPart, timePart].filter(Boolean).join(' · ') || 'Schedule TBC'
}

function buildStarting(startsAt: string | null): string | null {
  if (!startsAt) return null
  const d = new Date(startsAt)
  if (isNaN(d.getTime())) return null
  return `Starts ${DAY_ABBR[d.getDay()]} ${d.getDate()} ${MON_ABBR[d.getMonth()]}`
}

// STAGE1-CANCEL-OFFLINE-2 (display label only — no pricing logic): says what
// the card's price actually buys. A block programme is sold as one price for
// the whole block, so it reads "£160 for 4 sessions", never "per session".
// (The old check compared against 'block', a value payment_type never holds —
// the real value is 'block_upfront' — so every card said "per session".)
// A block row with no block price falls back to the per-session price with the
// "per session" label, which is still a true statement of that figure.
export function programmeCardPrice(
  r: Pick<ProgrammeRow, 'payment_type' | 'price_per_session_pence' | 'block_price_pence' | 'block_session_count'>,
): { pricePence: number; per: string } {
  if (r.payment_type === 'block_upfront' && r.block_price_pence !== null) {
    const count = r.block_session_count
    const per = count && count > 0 ? `for ${count} ${count === 1 ? 'session' : 'sessions'}` : 'total'
    return { pricePence: r.block_price_pence, per }
  }
  return { pricePence: r.price_per_session_pence, per: 'per session' }
}

/**
 * LATE-JOIN-1: what the coach's late-join rule means for a block programme's
 * card right now — the same quote the enrolment API charges from
 * (src/lib/programmes/late-join.ts). Pure — exported for tests.
 *
 *   listed = false  the programme has started and the rule closes it to new
 *                   parents, so the profile must not offer "Reserve a spot".
 *   price           set only when a late joiner pays for the remaining
 *                   sessions (pro-rata): the card then shows that figure, not
 *                   the whole block price. null = the default card price.
 *
 * Per-session programmes are never affected.
 */
export function lateJoinCardState(
  r: Pick<ProgrammeRow, 'payment_type' | 'block_price_pence' | 'late_join_policy'>,
  sessions: readonly BookabilitySession[],
  nowMs: number,
): { listed: boolean; price: { pricePence: number; per: string } | null } {
  if (r.payment_type !== 'block_upfront' || r.block_price_pence === null) {
    return { listed: true, price: null }
  }
  const quote = lateJoinQuote(
    { policy: parseLateJoinPolicy(r.late_join_policy), blockPricePence: r.block_price_pence, sessions },
    nowMs,
  )
  if (!quote.open) return { listed: false, price: null }
  if (!quote.proRated || quote.coachAmountPence === null) return { listed: true, price: null }
  const n = quote.remainingSessions
  return {
    listed: true,
    price: { pricePence: quote.coachAmountPence, per: `for ${n} remaining ${n === 1 ? 'session' : 'sessions'}` },
  }
}

export async function fetchCoachProgrammes(coachProfileId: string): Promise<ProgrammeCardData[]> {
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('group_programmes')
    .select(
      'id, title, sport_id, age_groups, schedule_type, day_of_week, days_of_week, start_time, duration_minutes, max_spots, current_spots, price_per_session_pence, block_price_pence, block_session_count, payment_type, late_join_policy, venue_name, starts_at, ends_at, status, image_url',
    )
    .eq('coach_profile_id', coachProfileId)
    .eq('model', 'programme')
    .eq('status', 'active')
    .is('deleted_at', null)
    .order('starts_at', { ascending: true })

  if (error || !data || data.length === 0) return []

  const allRows = data as ProgrammeRow[]

  // BUG-PAST-PROGRAMME: read each programme's schedule and hide the ended
  // ones. A failed read keeps every programme listed (open by default) — the
  // enrolment API is the authoritative guard.
  const { data: sessionData, error: sessionError } = await supabase
    .from('group_programme_sessions')
    .select('group_programme_id, session_date, start_time, end_time, status, slots')
    .in('group_programme_id', allRows.map((r) => r.id))
  // PostgREST caps an unbounded read (1000 rows by default). A truncated
  // schedule could drop a programme's future sessions and make it look ended,
  // so a read at the cap is treated like a failed read: list unfiltered.
  const sessionRowsCapped = (sessionData?.length ?? 0) >= SESSION_READ_CAP
  if (sessionError) {
    console.error('[fetchCoachProgrammes] session read failed — listing unfiltered:', sessionError.message)
  } else if (sessionRowsCapped) {
    console.error('[fetchCoachProgrammes] session read hit the row cap — listing unfiltered')
  }
  const scheduleUnknown = !!sessionError || sessionRowsCapped
  const nowMs = Date.now()
  const sessionRows = (sessionData ?? []) as ProgrammeSessionRow[]
  const bookable = scheduleUnknown ? allRows : filterBookableProgrammes(allRows, sessionRows, nowMs)

  // LATE-JOIN-1: apply each block programme's late-join rule — hide the ones
  // closed to new parents, and price pro-rata ones for the remaining
  // sessions. With an unknown schedule nothing is hidden or re-priced.
  const lateJoinPriceById = new Map<string, { pricePence: number; per: string }>()
  let rows = bookable
  if (!scheduleUnknown) {
    const sessionsByProgramme = new Map<string, ProgrammeSessionRow[]>()
    for (const s of sessionRows) {
      const list = sessionsByProgramme.get(s.group_programme_id) ?? []
      list.push(s)
      sessionsByProgramme.set(s.group_programme_id, list)
    }
    rows = bookable.filter((r) => {
      const state = lateJoinCardState(r, sessionsByProgramme.get(r.id) ?? [], nowMs)
      if (state.price) lateJoinPriceById.set(r.id, state.price)
      return state.listed
    })
  }
  if (rows.length === 0) return []

  // Resolve sport names — group_programmes.sport_id has no FK to sports for a
  // nested join (same pattern as the coach API route), so look them up by id.
  const sportIds = [...new Set(rows.map(r => r.sport_id).filter(Boolean))]
  const sportNameById = new Map<string, string>()
  if (sportIds.length > 0) {
    const { data: sportsData } = await supabase.from('sports').select('id, name').in('id', sportIds)
    for (const s of (sportsData ?? []) as { id: string; name: string }[]) {
      sportNameById.set(s.id, s.name)
    }
  }

  return rows.map((r): ProgrammeCardData => ({
    id: r.id,
    title: r.title,
    sportName: sportNameById.get(r.sport_id) ?? 'Programme',
    ageGroups: r.age_groups ?? [],
    schedule: buildSchedule(r),
    starting: buildStarting(r.starts_at),
    venueName: r.venue_name,
    ...(lateJoinPriceById.get(r.id) ?? programmeCardPrice(r)),
    filled: r.current_spots,
    total: r.max_spots,
    isFull: r.current_spots >= r.max_spots,
    imageUrl: r.image_url,
  }))
}
