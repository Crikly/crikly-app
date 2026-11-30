// P18 — LATE-JOIN-1: the coach-chosen late-join rule on a BLOCK programme that
// has already started. Three seeded programmes on the E2E coach, each with six
// sessions (two already started, four to come) and a £135.00 block price:
//   (a) full_price  — page shows the late-join notice and the FULL price;
//                     checkout loads
//   (b) pro_rata    — page and checkout both show the remaining-sessions price
//                     (4 of 6 sessions: 13500 x 4/6 = 9000 coach pence, plus
//                     the platform commission on top); a direct POST carrying the stale full-price
//                     total is refused 409 price_changed and writes no enrolment
//   (c) not_allowed — page shows the closed notice and no enrol button; the
//                     checkout URL is not found; a direct POST is refused 409
//                     late_join_closed and writes no enrolment
// No real Stripe payment is attempted — every refusal happens before any charge.

import { test, expect } from '@playwright/test'
import {
  dbAdmin,
  getCoachProfileIdByEmail,
  createTestProgramme,
  softDeleteProgramme,
  deleteProgrammeByTitle,
} from './fixtures/db'

function requireEnv(key: string): string {
  const v = process.env[key]
  if (!v) throw new Error(`[P18] missing required env: ${key} (loaded from .env.local by playwright.config.ts)`)
  return v
}
const TEST_COACH_EMAIL = requireEnv('TEST_COACH_EMAIL')

const FULL_TITLE = 'E2E Late Join Full Price'
const PRO_RATA_TITLE = 'E2E Late Join Pro Rata'
const CLOSED_TITLE = 'E2E Late Join Closed'

const BLOCK_PRICE_PENCE = 13500
const SESSION_COUNT = 6
const PRO_RATA_COACH_PENCE = 9000 // round(13500 x 4 / 6)

// BR-01: the parent pays the coach price plus the platform commission ON TOP.
// The rate comes from platform_config (BR-02) — the local database may carry a
// promotional 0%, so read it rather than assume 10%.
async function readCommissionRate(): Promise<number> {
  const { data, error } = await dbAdmin.from('platform_config').select('default_commission_rate').limit(1).single()
  if (error || !data) throw new Error(`[P18] platform_config read failed: ${error?.message ?? 'no row'}`)
  return Number(data.default_commission_rate)
}

function parentTotalPence(coachPence: number, rate: number): number {
  return coachPence + Math.round(coachPence * rate)
}

function isoDaysFromNow(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const y = d.getFullYear()
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${mo}-${dd}`
}

// Two sessions started (14 and 7 days ago), four still to come. Whole days away
// from today, so no time-of-day or London-midnight flake.
const OFFSETS = [-14, -7, 7, 14, 21, 28]

async function seedBlock(opts: {
  coachProfileId: string
  sportId: string
  title: string
  policy: 'full_price' | 'pro_rata' | 'not_allowed'
  /** HH:MM — each programme needs its own slot: one coach cannot hold two claims at once. */
  startTime: string
  endTime: string
}): Promise<string> {
  await deleteProgrammeByTitle(TEST_COACH_EMAIL, opts.title)
  const created = await createTestProgramme({
    coachProfileId: opts.coachProfileId,
    sportId: opts.sportId,
    title: opts.title,
    campMode: false,
    maxSpots: 8,
    pricePerSessionPence: BLOCK_PRICE_PENCE,
    // Evening slots sit outside the seeded 1-on-1 templates.
    sessions: OFFSETS.map((d) => ({ dateISO: isoDaysFromNow(d), startTime: opts.startTime, endTime: opts.endTime })),
  })
  const { error } = await dbAdmin
    .from('group_programmes')
    .update({
      payment_type: 'block_upfront',
      block_price_pence: BLOCK_PRICE_PENCE,
      block_session_count: SESSION_COUNT,
      late_join_policy: opts.policy,
      updated_at: new Date().toISOString(),
    })
    .eq('id', created.programmeId)
  if (error) throw new Error(`[P18] block conversion failed: ${error.message}`)
  return created.programmeId
}

async function enrolmentCount(programmeId: string): Promise<number> {
  const { count, error } = await dbAdmin
    .from('group_programme_enrolments')
    .select('id', { count: 'exact', head: true })
    .eq('programme_id', programmeId)
  if (error) throw new Error(`[P18] enrolment count failed: ${error.message}`)
  return count ?? 0
}

function enrolmentBody(
  coachProfileId: string,
  programmeId: string,
  token: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    coachId: coachProfileId,
    programmeId,
    paymentType: 'block_upfront',
    selectedSessionIds: [],
    participantName: 'E2E Late Kid',
    participantAge: 10,
    idempotencyToken: token,
    guest: { fullName: 'E2E Late Parent', email: 'p18-late@crikly-e2e.test' },
    ...extra,
  }
}

function gbp(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`
}

test.describe('P18 — LATE-JOIN-1: late-join rule on a started block programme', () => {
  let coachProfileId: string
  let fullId: string
  let proRataId: string
  let closedId: string
  let fullParentTotalPence: number
  let proRataParentTotalPence: number

  test.beforeAll(async () => {
    const rate = await readCommissionRate()
    fullParentTotalPence = parentTotalPence(BLOCK_PRICE_PENCE, rate)
    proRataParentTotalPence = parentTotalPence(PRO_RATA_COACH_PENCE, rate)
    coachProfileId = await getCoachProfileIdByEmail(TEST_COACH_EMAIL)

    const { error: liveErr } = await dbAdmin
      .from('coach_profiles')
      .update({ is_profile_live: true, updated_at: new Date().toISOString() })
      .eq('id', coachProfileId)
    if (liveErr) throw new Error(`[P18] is_profile_live setup failed: ${liveErr.message}`)

    const { data: sportRow, error: sportErr } = await dbAdmin
      .from('coach_sports')
      .select('sport_id')
      .eq('coach_profile_id', coachProfileId)
      .limit(1)
      .single()
    if (sportErr || !sportRow) throw new Error(`[P18] coach_sports read failed: ${sportErr?.message}`)
    const sportId = sportRow.sport_id as string

    fullId = await seedBlock({ coachProfileId, sportId, title: FULL_TITLE, policy: 'full_price', startTime: '19:00', endTime: '20:00' })
    proRataId = await seedBlock({ coachProfileId, sportId, title: PRO_RATA_TITLE, policy: 'pro_rata', startTime: '20:30', endTime: '21:30' })
    closedId = await seedBlock({ coachProfileId, sportId, title: CLOSED_TITLE, policy: 'not_allowed', startTime: '22:00', endTime: '23:00' })
  })

  test.afterAll(async () => {
    if (fullId) await softDeleteProgramme(fullId)
    if (proRataId) await softDeleteProgramme(proRataId)
    if (closedId) await softDeleteProgramme(closedId)
  })

  test('T18.1 full_price: the page shows the late-join notice and the full price; checkout loads', async ({ page }) => {
    const res = await page.goto(`/coaches/${coachProfileId}/programmes/${fullId}`)
    expect(res?.status()).toBe(200)

    const notice = page.getByTestId('late-join-notice')
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('You would join from session 3 of 6')
    await expect(notice).toContainText('The price is for the whole programme')
    await expect(page.getByTestId('late-join-closed')).toHaveCount(0)

    const cta = page.getByTestId('enrol-cta-desktop')
    await expect(cta).toBeVisible()
    await expect(cta).toContainText(`Enrol for full programme — ${gbp(fullParentTotalPence)}`)

    const checkout = await page.goto(`/book/${coachProfileId}/programmes/${fullId}?block=true`)
    expect(checkout?.status()).toBe(200)
    await expect(page.getByRole('heading', { name: /Complete your enrolment/i })).toBeVisible()
    await expect(page.getByTestId('pay-button').first()).toContainText(`Pay ${gbp(fullParentTotalPence)}`)
  })

  test('T18.2 pro_rata: page and checkout show the same remaining-sessions total', async ({ page }) => {
    await page.goto(`/coaches/${coachProfileId}/programmes/${proRataId}`)

    const notice = page.getByTestId('late-join-notice')
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('You would join from session 3 of 6')
    await expect(notice).toContainText('You pay for the 4 remaining sessions only.')

    const cta = page.getByTestId('enrol-cta-desktop')
    await expect(cta).toContainText(`Enrol for 4 remaining sessions — ${gbp(proRataParentTotalPence)}`)
    // Never the whole-block figure.
    await expect(page.getByText(gbp(fullParentTotalPence))).toHaveCount(0)

    const checkout = await page.goto(`/book/${coachProfileId}/programmes/${proRataId}?block=true`)
    expect(checkout?.status()).toBe(200)
    await expect(page.getByRole('heading', { name: /Complete your enrolment/i })).toBeVisible()
    await expect(page.getByTestId('pay-button').first()).toContainText(`Pay ${gbp(proRataParentTotalPence)}`)
    // The order summary carries the same total, and not the whole-block one.
    await expect(page.getByText(gbp(proRataParentTotalPence)).first()).toBeVisible()
    await expect(page.getByText(gbp(fullParentTotalPence))).toHaveCount(0)
  })

  test('T18.3 pro_rata: a stale full-price total is refused 409 price_changed and writes no enrolment', async ({
    request,
  }) => {
    const before = await enrolmentCount(proRataId)
    const res = await request.post('/api/guest/programme-enrolments', {
      data: enrolmentBody(coachProfileId, proRataId, `p18-stale-${Date.now()}`, {
        expectedTotalPence: fullParentTotalPence,
      }),
    })
    expect(res.status()).toBe(409)
    const body = (await res.json()) as { error: string; totalPence?: number }
    expect(body.error).toBe('price_changed')
    expect(body.totalPence).toBe(proRataParentTotalPence)
    expect(await enrolmentCount(proRataId)).toBe(before)
  })

  test('T18.4 not_allowed: the page shows the closed notice and no enrol button', async ({ page }) => {
    const res = await page.goto(`/coaches/${coachProfileId}/programmes/${closedId}`)
    expect(res?.status()).toBe(200)
    await expect(page.getByTestId('late-join-closed')).toContainText(
      'This programme has started and is closed to new joiners',
    )
    await expect(page.getByTestId('late-join-notice')).toHaveCount(0)
    await expect(page.getByTestId('programme-ended')).toHaveCount(0)
    await expect(page.getByTestId('enrol-cta')).toHaveCount(0)
    await expect(page.getByTestId('enrol-cta-desktop')).toHaveCount(0)
  })

  test('T18.5 not_allowed: the checkout URL is not found', async ({ page }) => {
    const res = await page.goto(`/book/${coachProfileId}/programmes/${closedId}?block=true`)
    expect(res?.status()).toBe(404)
  })

  test('T18.6 not_allowed: a direct POST returns 409 late_join_closed and writes no enrolment', async ({ request }) => {
    const before = await enrolmentCount(closedId)
    const res = await request.post('/api/guest/programme-enrolments', {
      data: enrolmentBody(coachProfileId, closedId, `p18-closed-${Date.now()}`),
    })
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'late_join_closed' })
    expect(await enrolmentCount(closedId)).toBe(before)
  })
})
