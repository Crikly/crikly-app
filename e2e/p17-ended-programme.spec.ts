// P17 — BUG-PAST-PROGRAMME: a programme whose sessions are all in the past.
//
// Found on staging 15 Nov 2026: "Summer Batting Master Class" (4 sessions, all
// in September) was still listed with "Reserve a spot" and took a £160 test
// payment. Pins every layer of the fix against a seeded, fully past BLOCK
// programme on the E2E coach:
//   1. it is not listed on the public coach profile,
//   2. its page stays up and says "This programme has ended" (no enrol button),
//   3. its checkout URL is not found,
//   4. a direct POST to the enrolment API returns 409 programme_ended and
//      writes no enrolment row.
// A live block programme on the same coach proves the guard does not
// over-block: it is still listed and still offers the enrol button.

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
  if (!v) throw new Error(`[P17] missing required env: ${key} (loaded from .env.local by playwright.config.ts)`)
  return v
}
const TEST_COACH_EMAIL = requireEnv('TEST_COACH_EMAIL')

const ENDED_TITLE = 'E2E Ended Block Programme'
const LIVE_TITLE = 'E2E Live Block Programme'
const TODAY_TITLE = 'E2E Per-Session Today'

/** Today's calendar date in London — session dates are UK wall-clock. */
function londonToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

function isoDaysFromNow(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const y = d.getFullYear()
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${mo}-${dd}`
}

/** createTestProgramme seeds per_session; flip the row to a block programme. */
async function makeBlock(programmeId: string, sessionCount: number): Promise<void> {
  const { error } = await dbAdmin
    .from('group_programmes')
    .update({
      payment_type: 'block_upfront',
      block_price_pence: 16000,
      block_session_count: sessionCount,
      updated_at: new Date().toISOString(),
    })
    .eq('id', programmeId)
  if (error) throw new Error(`[P17] block conversion failed: ${error.message}`)
}

/**
 * T17.6 / T17.7 seed sessions at 00:00–00:01 and 23:58–23:59 London time. In
 * the first minutes of the London day the early one has not ended yet, and in
 * the last minutes the late one has (or the date rolls over mid-suite) — skip
 * those two tests inside that window rather than flake.
 */
function nearLondonMidnight(): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date())
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? 0)
  const minutes = get('hour') * 60 + get('minute')
  return minutes < 3 || minutes > 23 * 60 + 45
}

test.describe('P17 — BUG-PAST-PROGRAMME: ended programme', () => {
  let coachProfileId: string
  let endedId: string
  let liveId: string
  let todayId: string
  let endedTodaySessionId: string

  test.beforeAll(async () => {
    coachProfileId = await getCoachProfileIdByEmail(TEST_COACH_EMAIL)

    const { error: liveErr } = await dbAdmin
      .from('coach_profiles')
      .update({ is_profile_live: true, updated_at: new Date().toISOString() })
      .eq('id', coachProfileId)
    if (liveErr) throw new Error(`[P17] is_profile_live setup failed: ${liveErr.message}`)

    const { data: sportRow, error: sportErr } = await dbAdmin
      .from('coach_sports')
      .select('sport_id')
      .eq('coach_profile_id', coachProfileId)
      .limit(1)
      .single()
    if (sportErr || !sportRow) throw new Error(`[P17] coach_sports read failed: ${sportErr?.message}`)
    const sportId = sportRow.sport_id as string

    await deleteProgrammeByTitle(TEST_COACH_EMAIL, ENDED_TITLE)
    await deleteProgrammeByTitle(TEST_COACH_EMAIL, LIVE_TITLE)
    await deleteProgrammeByTitle(TEST_COACH_EMAIL, TODAY_TITLE)

    // 20:00–21:00 sits outside the seeded 1-on-1 templates, and both
    // programmes are soft-deleted in afterAll, so no other spec is affected.
    const ended = await createTestProgramme({
      coachProfileId,
      sportId,
      title: ENDED_TITLE,
      campMode: false,
      maxSpots: 8,
      pricePerSessionPence: 4000,
      sessions: [-28, -21, -14, -7].map((d) => ({
        dateISO: isoDaysFromNow(d),
        startTime: '20:00',
        endTime: '21:00',
      })),
    })
    endedId = ended.programmeId
    await makeBlock(endedId, 4)

    const live = await createTestProgramme({
      coachProfileId,
      sportId,
      title: LIVE_TITLE,
      campMode: false,
      maxSpots: 8,
      pricePerSessionPence: 4000,
      sessions: [40, 47].map((d) => ({
        dateISO: isoDaysFromNow(d),
        startTime: '20:00',
        endTime: '21:00',
      })),
    })
    liveId = live.programmeId
    await makeBlock(liveId, 2)

    // Step 1c: a per-session CAMP day TODAY (London) with two slots — one
    // that ended a minute after midnight and one at the very end of the day.
    // (A non-camp programme allows one session per date, so two same-day
    // blocks need a camp day.) Whatever time the suite runs, bar the minutes
    // around London midnight, slot 0 is over and slot 1 is still on sale.
    const today = await createTestProgramme({
      coachProfileId,
      sportId,
      title: TODAY_TITLE,
      campMode: true,
      maxSpots: 8,
      pricePerSessionPence: 4000,
      sessions: [
        {
          dateISO: londonToday(),
          startTime: '00:00',
          endTime: '00:01',
          slots: [
            { startTime: '00:00', endTime: '00:01' },
            { startTime: '23:58', endTime: '23:59' },
          ],
        },
      ],
    })
    todayId = today.programmeId
    endedTodaySessionId = today.sessionIds[0]
  })

  test.afterAll(async () => {
    if (endedId) await softDeleteProgramme(endedId)
    if (liveId) await softDeleteProgramme(liveId)
    if (todayId) await softDeleteProgramme(todayId)
  })

  test('T17.1: the ended programme is not listed on the coach profile; the live one is', async ({ page }) => {
    await page.goto(`/coaches/${coachProfileId}`)
    await expect(page.getByText(LIVE_TITLE).first()).toBeVisible()
    await expect(page.getByText(ENDED_TITLE)).toHaveCount(0)
  })

  test('T17.2: the ended programme page stays up and says it has ended — no enrol button', async ({ page }) => {
    const res = await page.goto(`/coaches/${coachProfileId}/programmes/${endedId}`)
    expect(res?.status()).toBe(200)
    await expect(page.getByRole('heading', { name: ENDED_TITLE })).toBeVisible()
    await expect(page.getByTestId('programme-ended')).toHaveText('This programme has ended')
    await expect(page.getByTestId('enrol-cta')).toHaveCount(0)
    await expect(page.getByTestId('enrol-cta-desktop')).toHaveCount(0)
    await expect(page.getByText(/spots left/i)).toHaveCount(0)
  })

  test('T17.3: the ended programme checkout URL is not found', async ({ page }) => {
    const res = await page.goto(`/book/${coachProfileId}/programmes/${endedId}?block=true`)
    expect(res?.status()).toBe(404)
  })

  test('T17.4: a direct API POST returns 409 programme_ended and writes no enrolment', async ({ request }) => {
    const res = await request.post('/api/guest/programme-enrolments', {
      data: {
        coachId: coachProfileId,
        programmeId: endedId,
        paymentType: 'block_upfront',
        selectedSessionIds: [],
        participantName: 'E2E Ended Kid',
        participantAge: 10,
        idempotencyToken: `p17-${Date.now()}`,
        guest: { fullName: 'E2E Ended Parent', email: 'p17-ended@crikly-e2e.test' },
      },
    })
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'programme_ended' })

    const { count, error } = await dbAdmin
      .from('group_programme_enrolments')
      .select('id', { count: 'exact', head: true })
      .eq('programme_id', endedId)
    expect(error).toBeNull()
    expect(count).toBe(0)
  })

  test('T17.5: the live block programme still offers the enrol button and a working checkout', async ({ page }) => {
    await page.goto(`/coaches/${coachProfileId}/programmes/${liveId}`)
    await expect(page.getByTestId('programme-ended')).toHaveCount(0)
    await expect(page.getByTestId('enrol-cta-desktop')).toBeVisible()

    const res = await page.goto(`/book/${coachProfileId}/programmes/${liveId}?block=true`)
    expect(res?.status()).toBe(200)
    await expect(page.getByRole('heading', { name: /Complete your enrolment/i })).toBeVisible()
  })

  test('T17.6: a slot that already ended today is Closed; one later today is still selectable', async ({ page }) => {
    test.skip(nearLondonMidnight(), 'too close to London midnight for the same-day fixtures')
    await page.goto(`/coaches/${coachProfileId}/programmes/${todayId}`)
    await expect(page.getByTestId('session-picker')).toBeVisible()
    // The programme is still open — its last session has not ended.
    await expect(page.getByTestId('programme-ended')).toHaveCount(0)

    const closed = page.getByTestId('session-row-closed')
    await expect(closed).toHaveCount(1)
    await expect(closed).toContainText('Closed')
    await expect(closed).toContainText('12:00am')
    // The 11:58pm slot is offered as a normal, selectable row.
    await expect(page.getByTestId('session-picker').getByRole('button', { name: /11:58pm/ })).toBeVisible()
  })

  test('T17.7: the API refuses the slot that ended today — 409 invalid_sessions, no enrolment', async ({ request }) => {
    test.skip(nearLondonMidnight(), 'too close to London midnight for the same-day fixtures')
    const res = await request.post('/api/guest/programme-enrolments', {
      data: {
        coachId: coachProfileId,
        programmeId: todayId,
        paymentType: 'per_session',
        selectedSessionIds: [endedTodaySessionId],
        participantName: 'E2E Ended Kid',
        participantAge: 10,
        idempotencyToken: `p17-today-${Date.now()}`,
        guest: { fullName: 'E2E Ended Parent', email: 'p17-ended@crikly-e2e.test' },
      },
    })
    expect(res.status()).toBe(409)
    expect(await res.json()).toEqual({ error: 'invalid_sessions' })

    const { count, error } = await dbAdmin
      .from('group_programme_enrolments')
      .select('id', { count: 'exact', head: true })
      .eq('programme_id', todayId)
    expect(error).toBeNull()
    expect(count).toBe(0)
  })
})
