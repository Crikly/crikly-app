// Integration tests for POST /api/parent/programme-enrolments (BUG-79).
//
// Scope: what is NEW on this route versus the guest enrolment route — auth
// gating, attachment to the parent's REAL user_profiles row (no provisional
// user is ever created), the authed idempotency ownership guard, rollback
// that never touches user_profiles, and session-derived email metadata.
// Price derivation / capacity / camp reservation are copied 1:1 from the
// guest route and proven by src/__tests__/api/guest/programme-enrolments.test.ts.

jest.mock('@/lib/supabase/admin', () => ({ createAdminClient: jest.fn() }))
jest.mock('@/lib/supabase/server', () => ({ createClient: jest.fn() }))
jest.mock('@/lib/stripe/client', () => ({ getStripe: jest.fn() }))
jest.mock('@/lib/auth/require-parent', () => ({ requireParentContext: jest.fn() }))

import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { getStripe } from '@/lib/stripe/client'
import { requireParentContext } from '@/lib/auth/require-parent'
import { POST } from '@/app/api/parent/programme-enrolments/route'

type MockFn = jest.Mock

// ─── Chain builders (mirror the parent bookings suite) ───────────────────────

function makeChain(defaults: { data?: unknown; error?: unknown } = {}) {
  const chain: Record<string, MockFn> = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gte', 'lte', 'or', 'order', 'limit', 'insert', 'update']) {
    chain[m] = jest.fn(() => chain)
  }
  chain.single = jest.fn().mockResolvedValue({ data: defaults.data ?? null, error: defaults.error ?? null })
  chain.maybeSingle = jest.fn().mockResolvedValue({ data: defaults.data ?? null, error: defaults.error ?? null })
  return chain
}

/** List chain — awaited directly (thenable), resolves { data, error }. */
function makeListChain(defaults: { data?: unknown; error?: unknown } = {}) {
  const result = { data: defaults.data ?? [], error: defaults.error ?? null }
  const chain: Record<string, MockFn> & { then?: unknown } = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'or', 'order', 'limit', 'gte', 'lte', 'insert']) {
    chain[m] = jest.fn(() => chain)
  }
  chain.then = (resolve: (v: unknown) => unknown) => resolve(result)
  return chain
}

function makeStripeMock() {
  return {
    paymentIntents: {
      create: jest.fn().mockResolvedValue({
        id: 'pi_test_enrol_1',
        status: 'requires_payment_method',
        client_secret: 'pi_test_enrol_1_secret',
      }),
      retrieve: jest.fn(),
      cancel: jest.fn().mockResolvedValue({}),
    },
  }
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

const COACH_ID = 'coach-uuid-001'
const PROGRAMME_ID = 'programme-uuid-001'
const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const USER_PROFILE_ID = 'user-profile-uuid-001'
const PARENT_PROFILE_ID = 'parent-profile-uuid-001'
const ENROLMENT_ID = 'enrolment-uuid-001'

const PARENT_CONTEXT = {
  context: {
    user: { id: 'auth-user-1', email: 'parent@example.com' },
    userProfile: { id: USER_PROFILE_ID },
    parentProfile: { id: PARENT_PROFILE_ID },
  },
  error: null,
}

const COACH_ROW = {
  id: COACH_ID,
  is_profile_live: true,
  is_paused: false,
  is_suspended: false,
  deleted_at: null,
}

const PROGRAMME_ROW = {
  id: PROGRAMME_ID,
  coach_profile_id: COACH_ID,
  payment_type: 'per_session',
  price_per_session_pence: 2500,
  block_price_pence: null,
  block_session_count: null,
  max_spots: 10,
  current_spots: 2,
  currency: 'GBP',
  status: 'active',
  deleted_at: null,
  camp_mode: false,
}

const SESSION_ROWS = [
  { id: SESSION_A, session_date: '2099-07-06', status: 'scheduled', start_time: '10:00', end_time: '11:00', slots: null },
  { id: SESSION_B, session_date: '2099-07-13', status: 'scheduled', start_time: '10:00', end_time: '11:00', slots: null },
]

const PLATFORM_CONFIG_ROW = { default_commission_rate: 0.1 }

const VALID_BODY = {
  coachId: COACH_ID,
  programmeId: PROGRAMME_ID,
  paymentType: 'per_session',
  selectedSessionIds: [SESSION_A, SESSION_B],
  participantName: 'Yuwin',
  participantAge: 10,
  idempotencyToken: null,
}

function callPost(body: unknown) {
  const req = new Request('http://localhost/api/parent/programme-enrolments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return POST(req as never)
}

interface Wiring {
  adminFrom: MockFn
  rlsFrom: MockFn
  childProfilesChain: ReturnType<typeof makeChain>
  userProfilesChain: ReturnType<typeof makeChain>
  enrolmentChain: ReturnType<typeof makeChain>
  enrolmentSessionsChain: ReturnType<typeof makeListChain>
  piChain: ReturnType<typeof makeChain>
  stripeMock: ReturnType<typeof makeStripeMock>
}

/** Table-keyed admin `from()` router — order-independent. */
function wireHappyPath(overrides: {
  existingPi?: unknown
  existingEnrolment?: unknown
  enrolmentInsertError?: unknown
  bookerProfile?: unknown
  /** PROGRAMME-CHILD-PICKER: what the RLS child_profiles ownership read returns. */
  ownedChild?: unknown
  ownedChildError?: unknown
} = {}): Wiring {
  ;(requireParentContext as MockFn).mockResolvedValue(PARENT_CONTEXT)
  const childProfilesChain = makeChain({
    data: overrides.ownedChild ?? null,
    error: overrides.ownedChildError ?? null,
  })
  const rlsFrom = jest.fn((table: string) => {
    if (table !== 'child_profiles') throw new Error(`unexpected RLS table ${table}`)
    return childProfilesChain
  })
  ;(createClient as MockFn).mockResolvedValue({ from: rlsFrom })

  const userProfilesChain = makeChain({
    data: overrides.bookerProfile ?? { full_name: 'Pat Parent' },
  })
  const enrolmentChain = makeChain({
    data: overrides.enrolmentInsertError ? null : { id: ENROLMENT_ID, enrolment_reference: 'CRK-2099-ABCDEF', booked_by_user_id: USER_PROFILE_ID },
    error: overrides.enrolmentInsertError ?? null,
  })
  // Idempotency replay lookups read group_programme_enrolments via maybeSingle
  // before the insert; let a test override that read.
  if (overrides.existingEnrolment !== undefined) {
    enrolmentChain.maybeSingle.mockResolvedValue({ data: overrides.existingEnrolment, error: null })
  }
  const enrolmentSessionsChain = makeListChain({ data: [] })
  const piChain = makeChain({ data: overrides.existingPi ?? null, error: null })

  const tables: Record<string, unknown> = {
    user_profiles: userProfilesChain,
    coach_profiles: makeChain({ data: COACH_ROW }),
    group_programmes: makeChain({ data: PROGRAMME_ROW }),
    group_programme_sessions: makeListChain({ data: SESSION_ROWS }),
    platform_config: makeChain({ data: PLATFORM_CONFIG_ROW }),
    group_programme_enrolments: enrolmentChain,
    group_programme_enrolment_sessions: enrolmentSessionsChain,
    payment_intents: piChain,
  }
  const adminFrom = jest.fn((table: string) => {
    const chain = tables[table]
    if (!chain) throw new Error(`unexpected table ${table}`)
    return chain
  })
  ;(createAdminClient as MockFn).mockReturnValue({ from: adminFrom, rpc: jest.fn() })

  const stripeMock = makeStripeMock()
  ;(getStripe as MockFn).mockReturnValue(stripeMock)

  return { adminFrom, rlsFrom, childProfilesChain, userProfilesChain, enrolmentChain, enrolmentSessionsChain, piChain, stripeMock }
}

const CHILD_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

beforeEach(() => {
  jest.clearAllMocks()
})

// ─── Auth ────────────────────────────────────────────────────────────────────

describe('POST /api/parent/programme-enrolments — auth', () => {
  it('returns the gate error verbatim when requireParentContext rejects (401)', async () => {
    ;(requireParentContext as MockFn).mockResolvedValue({
      context: null,
      error: NextResponse.json({ error: 'Unauthorised' }, { status: 401 }),
    })
    ;(createClient as MockFn).mockResolvedValue({ from: jest.fn() })
    ;(createAdminClient as MockFn).mockReturnValue({ from: jest.fn() })

    const res = await callPost(VALID_BODY)
    expect(res.status).toBe(401)
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('returns 403 verbatim for a signed-in non-parent', async () => {
    ;(requireParentContext as MockFn).mockResolvedValue({
      context: null,
      error: NextResponse.json({ error: 'Forbidden — parent role required' }, { status: 403 }),
    })
    ;(createClient as MockFn).mockResolvedValue({ from: jest.fn() })

    const res = await callPost(VALID_BODY)
    expect(res.status).toBe(403)
  })
})

// ─── Validation ──────────────────────────────────────────────────────────────

describe('POST /api/parent/programme-enrolments — validation', () => {
  it('400 invalid_body when participantName is missing', async () => {
    const res = await callPost({ ...VALID_BODY, participantName: '' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_body' })
  })

  it('400 invalid_body for per_session with no selectedSessionIds', async () => {
    const res = await callPost({ ...VALID_BODY, selectedSessionIds: [] })
    expect(res.status).toBe(400)
  })

  it('400 payment_type_mismatch when client paymentType ≠ programme', async () => {
    wireHappyPath()
    const res = await callPost({ ...VALID_BODY, paymentType: 'block_upfront' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'payment_type_mismatch' })
  })
})

// ─── Happy path — the BUG-79 contract ────────────────────────────────────────

describe('POST /api/parent/programme-enrolments — account attachment', () => {
  it('attaches the enrolment to the REAL user profile and never inserts a provisional user', async () => {
    const { userProfilesChain, enrolmentChain, stripeMock } = wireHappyPath()

    const res = await callPost(VALID_BODY)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.clientSecret).toBe('pi_test_enrol_1_secret')
    expect(json.enrolmentId).toBe(ENROLMENT_ID)
    expect(json.enrolmentReference).toMatch(/^CRK-\d{4}-[A-Z0-9]{6}$/)

    // No provisional profile — user_profiles is READ (full_name) but never written.
    expect(userProfilesChain.insert).not.toHaveBeenCalled()
    expect(userProfilesChain.update).not.toHaveBeenCalled()

    const inserted = enrolmentChain.insert.mock.calls[0][0] as Record<string, unknown>
    expect(inserted.booked_by_user_id).toBe(USER_PROFILE_ID)
    expect(inserted.child_profile_id).toBeNull()
    expect(inserted.participant_name).toBe('Yuwin')
    expect(inserted.participant_age).toBe(10)
    expect(inserted.payment_status).toBe('pending') // BR-06
    // BR-01: commission on top — 2 × 2500 = 5000 coach, 10% = 500, total 5500.
    expect(inserted.coach_amount_pence).toBe(5000)
    expect(inserted.commission_pence).toBe(500)
    expect(inserted.parent_total_pence).toBe(5500)
    expect(inserted.currency).toBe('GBP')

    expect(stripeMock.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5500, currency: 'gbp' }),
      { idempotencyKey: `parent-enrolment-${ENROLMENT_ID}` },
    )
  })

  it('fills guest_email / guest_name metadata from the SESSION so the webhook emails the parent', async () => {
    const { stripeMock } = wireHappyPath()

    await callPost({ ...VALID_BODY, participantAge: null })

    const args = stripeMock.paymentIntents.create.mock.calls[0][0] as { metadata: Record<string, string> }
    expect(args.metadata.guest_email).toBe('parent@example.com')
    expect(args.metadata.guest_name).toBe('Pat Parent')
    expect(args.metadata.enrolment_id).toBe(ENROLMENT_ID)
    expect(args.metadata.participant_name).toBe('Yuwin')
    expect(args.metadata.participant_age).toBeUndefined()
  })

  it('uses the client idempotency token as the Stripe key when supplied', async () => {
    const { stripeMock } = wireHappyPath()
    await callPost({ ...VALID_BODY, idempotencyToken: 'tok-123' })
    expect(stripeMock.paymentIntents.create.mock.calls[0][1]).toEqual({
      idempotencyKey: 'parent-enrolment-tok-123',
    })
  })
})

// ─── Idempotency ownership guard ─────────────────────────────────────────────

describe('POST /api/parent/programme-enrolments — idempotency', () => {
  it('replays the existing intent when the token belongs to THIS parent', async () => {
    const { stripeMock } = wireHappyPath({
      existingPi: { stripe_payment_intent_id: 'pi_existing', enrolment_id: ENROLMENT_ID },
      existingEnrolment: { enrolment_reference: 'CRK-2099-EXIST1', booked_by_user_id: USER_PROFILE_ID },
    })
    stripeMock.paymentIntents.retrieve.mockResolvedValue({
      status: 'requires_payment_method',
      client_secret: 'pi_existing_secret',
    })

    const res = await callPost({ ...VALID_BODY, idempotencyToken: 'tok-123' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      clientSecret: 'pi_existing_secret',
      enrolmentReference: 'CRK-2099-EXIST1',
      enrolmentId: ENROLMENT_ID,
    })
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled()
  })

  it("never returns another user's client secret — a foreign token burns to a per-enrolment key", async () => {
    const { stripeMock } = wireHappyPath({
      existingPi: { stripe_payment_intent_id: 'pi_foreign', enrolment_id: 'someone-elses-enrolment' },
      existingEnrolment: { enrolment_reference: 'CRK-2099-THEIRS', booked_by_user_id: 'other-user' },
    })

    const res = await callPost({ ...VALID_BODY, idempotencyToken: 'tok-123' })
    expect(res.status).toBe(200)
    expect(stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled()
    expect(stripeMock.paymentIntents.create.mock.calls[0][1]).toEqual({
      idempotencyKey: `parent-enrolment-${ENROLMENT_ID}`,
    })
  })
})

// ─── Rollback — real account is never touched ────────────────────────────────

describe('POST /api/parent/programme-enrolments — rollback', () => {
  it('Stripe failure soft-fails the enrolment and leaves user_profiles untouched', async () => {
    const { stripeMock, enrolmentChain, userProfilesChain } = wireHappyPath()
    stripeMock.paymentIntents.create.mockRejectedValue(new Error('stripe down'))

    const res = await callPost(VALID_BODY)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'payment_init_failed' })

    expect(enrolmentChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ payment_status: 'failed', status: 'cancelled' }),
    )
    expect(userProfilesChain.update).not.toHaveBeenCalled()
  })

  it('409 spots_taken when the programme is full', async () => {
    wireHappyPath()
    ;(createAdminClient as MockFn).mockReturnValue({
      from: jest.fn((table: string) =>
        table === 'group_programmes'
          ? makeChain({ data: { ...PROGRAMME_ROW, current_spots: 10 } })
          : table === 'group_programme_sessions'
            ? makeListChain({ data: SESSION_ROWS })
            : table === 'coach_profiles'
              ? makeChain({ data: COACH_ROW })
              : makeChain({ data: PLATFORM_CONFIG_ROW }),
      ),
      rpc: jest.fn(),
    })

    const res = await callPost(VALID_BODY)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'spots_taken' })
  })
})

// ─── BUG-PAST-PROGRAMME: block enrolment on an ended programme ───────────────

describe('POST /api/parent/programme-enrolments — programme_ended (block_upfront)', () => {
  const BLOCK_PROGRAMME = {
    ...PROGRAMME_ROW,
    payment_type: 'block_upfront',
    price_per_session_pence: null,
    block_price_pence: 16000,
    block_session_count: 4,
    ends_at: null,
  }
  const BLOCK_BODY = { ...VALID_BODY, paymentType: 'block_upfront', selectedSessionIds: [] }
  const row = (date: string, status = 'scheduled') => ({
    session_date: date,
    start_time: '10:00:00',
    end_time: '11:00:00',
    status,
    slots: null,
  })

  /** Happy-path wiring with a block programme and the given schedule rows. */
  function wireBlock(schedule: unknown[]): Wiring & { tablesRead: () => string[] } {
    const wiring = wireHappyPath()
    const tables: Record<string, unknown> = {
      user_profiles: wiring.userProfilesChain,
      coach_profiles: makeChain({ data: COACH_ROW }),
      group_programmes: makeChain({ data: BLOCK_PROGRAMME }),
      group_programme_sessions: makeListChain({ data: schedule }),
      platform_config: makeChain({ data: PLATFORM_CONFIG_ROW }),
      group_programme_enrolments: wiring.enrolmentChain,
      group_programme_enrolment_sessions: wiring.enrolmentSessionsChain,
      payment_intents: wiring.piChain,
    }
    const adminFrom = jest.fn((table: string) => {
      const chain = tables[table]
      if (!chain) throw new Error(`unexpected table ${table}`)
      return chain
    })
    ;(createAdminClient as MockFn).mockReturnValue({ from: adminFrom, rpc: jest.fn() })
    return {
      ...wiring,
      adminFrom,
      tablesRead: () => adminFrom.mock.calls.map((c) => c[0] as string),
    }
  }

  it('409 programme_ended when every session is in the past — nothing written, no Stripe call', async () => {
    const { enrolmentChain, piChain, stripeMock, tablesRead } = wireBlock([
      row('2026-09-07'),
      row('2026-09-28'),
    ])
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'programme_ended' })
    expect(enrolmentChain.insert).not.toHaveBeenCalled()
    expect(piChain.insert).not.toHaveBeenCalled()
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled()
    // Refused before pricing — platform_config is never read.
    expect(tablesRead()).not.toContain('platform_config')
  })

  it('a live block programme still enrols at the full block price', async () => {
    const { enrolmentChain, stripeMock } = wireBlock([row('2099-07-06'), row('2099-07-13')])
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(200)
    expect(enrolmentChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ coach_amount_pence: 16000, parent_total_pence: 17600, payment_model: 'block' }),
    )
    expect(stripeMock.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 17600 }),
      expect.anything(),
    )
  })

  it('a block programme that has STARTED but not ended still enrols (option D)', async () => {
    const { stripeMock } = wireBlock([row('2026-09-07'), row('2099-07-13')])
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(200)
    expect(stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1)
  })
})

// ─── BUG-PAST-PROGRAMME 1c: per-session cutoff by END time ───────────────────

describe('POST /api/parent/programme-enrolments — per-session end-time cutoff', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  // Mon 16 Nov 2026 (GMT), 10:00–11:00 London.
  const TODAY = { id: SESSION_A, session_date: '2026-11-16', status: 'scheduled', start_time: '10:00:00', end_time: '11:00:00', slots: null }
  const BODY = { ...VALID_BODY, selectedSessionIds: [SESSION_A] }

  function wireAt(sessionRow: unknown, nowMs: number): Wiring {
    jest.spyOn(Date, 'now').mockReturnValue(nowMs)
    const wiring = wireHappyPath()
    const tables: Record<string, unknown> = {
      user_profiles: wiring.userProfilesChain,
      coach_profiles: makeChain({ data: COACH_ROW }),
      group_programmes: makeChain({ data: PROGRAMME_ROW }),
      group_programme_sessions: makeListChain({ data: [sessionRow] }),
      platform_config: makeChain({ data: PLATFORM_CONFIG_ROW }),
      group_programme_enrolments: wiring.enrolmentChain,
      group_programme_enrolment_sessions: wiring.enrolmentSessionsChain,
      payment_intents: wiring.piChain,
    }
    const adminFrom = jest.fn((table: string) => {
      const chain = tables[table]
      if (!chain) throw new Error(`unexpected table ${table}`)
      return chain
    })
    ;(createAdminClient as MockFn).mockReturnValue({ from: adminFrom, rpc: jest.fn() })
    return { ...wiring, adminFrom }
  }

  it('one minute before the end: bookable at the unchanged price', async () => {
    const { enrolmentChain } = wireAt(TODAY, Date.UTC(2026, 10, 16, 10, 59))
    const res = await callPost(BODY)
    expect(res.status).toBe(200)
    expect(enrolmentChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ coach_amount_pence: 2500, parent_total_pence: 2750 }),
    )
  })

  it('exactly at the end: 409 invalid_sessions — nothing written, no Stripe call', async () => {
    const { enrolmentChain, stripeMock } = wireAt(TODAY, Date.UTC(2026, 10, 16, 11, 0))
    const res = await callPost(BODY)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'invalid_sessions' })
    expect(enrolmentChain.insert).not.toHaveBeenCalled()
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled()
  })

  it('a session in progress is bookable', async () => {
    wireAt(TODAY, Date.UTC(2026, 10, 16, 10, 30))
    expect((await callPost(BODY)).status).toBe(200)
  })

  it('BST boundary: a 10:00–11:00 London session ends at 10:00Z', async () => {
    const bst = { ...TODAY, session_date: '2026-08-27' }
    wireAt(bst, Date.UTC(2026, 7, 27, 9, 59))
    expect((await callPost(BODY)).status).toBe(200)
    wireAt(bst, Date.UTC(2026, 7, 27, 10, 0))
    expect((await callPost(BODY)).status).toBe(409)
  })

  it('already-past dates are still refused (unchanged)', async () => {
    wireAt({ ...TODAY, session_date: '2026-11-09' }, Date.UTC(2026, 10, 16, 7, 0))
    expect((await callPost(BODY)).status).toBe(409)
  })
})

// ─── PROGRAMME-CHILD-PICKER: child linking ───────────────────────────────────

describe('POST /api/parent/programme-enrolments — child linking', () => {
  it('stores child_profile_id when the child belongs to THIS parent (RLS-scoped read)', async () => {
    const { rlsFrom, childProfilesChain, enrolmentChain, adminFrom } = wireHappyPath({
      ownedChild: { id: CHILD_ID },
    })

    const res = await callPost({ ...VALID_BODY, childProfileId: CHILD_ID })
    expect(res.status).toBe(200)

    // Ownership is read through the RLS client, never the admin client.
    expect(rlsFrom).toHaveBeenCalledWith('child_profiles')
    expect(adminFrom).not.toHaveBeenCalledWith('child_profiles')
    expect(childProfilesChain.eq).toHaveBeenCalledWith('parent_profile_id', PARENT_PROFILE_ID)
    expect(childProfilesChain.eq).toHaveBeenCalledWith('id', CHILD_ID)
    expect(childProfilesChain.is).toHaveBeenCalledWith('deleted_at', null)

    const inserted = enrolmentChain.insert.mock.calls[0][0] as Record<string, unknown>
    expect(inserted.child_profile_id).toBe(CHILD_ID)
    // participant_name stays populated alongside the link (roster/email fallback).
    expect(inserted.participant_name).toBe('Yuwin')
  })

  it("403 child_not_found for a child that is not this parent's (or deleted) — nothing is written", async () => {
    const { enrolmentChain, stripeMock } = wireHappyPath({ ownedChild: null })

    const res = await callPost({ ...VALID_BODY, childProfileId: CHILD_ID })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'child_not_found' })
    expect(enrolmentChain.insert).not.toHaveBeenCalled()
    expect(stripeMock.paymentIntents.create).not.toHaveBeenCalled()
  })

  it('400 invalid_body for a malformed childProfileId', async () => {
    const { rlsFrom } = wireHappyPath({ ownedChild: { id: CHILD_ID } })
    const res = await callPost({ ...VALID_BODY, childProfileId: 'not-a-uuid' })
    expect(res.status).toBe(400)
    expect(rlsFrom).not.toHaveBeenCalled()
  })

  it('500 internal_error when the ownership read fails', async () => {
    const { enrolmentChain } = wireHappyPath({ ownedChildError: { message: 'boom' } })
    const res = await callPost({ ...VALID_BODY, childProfileId: CHILD_ID })
    expect(res.status).toBe(500)
    expect(enrolmentChain.insert).not.toHaveBeenCalled()
  })

  it('null / absent childProfileId skips the ownership read and stores null (BUG-79 behaviour unchanged)', async () => {
    const { rlsFrom, enrolmentChain } = wireHappyPath()
    const res = await callPost({ ...VALID_BODY, childProfileId: null })
    expect(res.status).toBe(200)
    expect(rlsFrom).not.toHaveBeenCalled()
    const inserted = enrolmentChain.insert.mock.calls[0][0] as Record<string, unknown>
    expect(inserted.child_profile_id).toBeNull()
  })
})

// ─── LATE-JOIN-1: the coach's late-join rule on the block path ───────────────
//
// The pricing step is shared 1:1 with the guest route (proven in depth in
// src/__tests__/api/guest/programme-enrolments.test.ts). These tests prove the
// authed route applies the same rule: one money test per rule, the closed
// case, and the never-charge-an-unseen-figure guard.

describe('POST /api/parent/programme-enrolments — late-join rules (LATE-JOIN-1)', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  // Six weekly Saturday sessions, 10:00–11:00 London (GMT), £135.00 block.
  const SIX_WEEKS = ['2026-11-21', '2026-11-28', '2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26'].map(
    (d) => ({ session_date: d, start_time: '10:00:00', end_time: '11:00:00', status: 'scheduled', slots: null }),
  )
  const BEFORE_START = Date.UTC(2026, 10, 21, 9, 59)
  const AT_FIRST_START = Date.UTC(2026, 10, 21, 10, 0)
  // Sessions 1 and 2 have started → 4 of 6 remain, joining at session 3.
  const AFTER_SESSION_2 = Date.UTC(2026, 10, 30, 12, 0)
  const BLOCK_BODY = { ...VALID_BODY, paymentType: 'block_upfront', selectedSessionIds: [] }

  function wireLateJoin(opts: { policy: string | undefined; nowMs: number; commissionRate?: number }) {
    jest.spyOn(Date, 'now').mockReturnValue(opts.nowMs)
    const wiring = wireHappyPath()
    const programme = {
      ...PROGRAMME_ROW,
      payment_type: 'block_upfront',
      price_per_session_pence: null,
      block_price_pence: 13500,
      block_session_count: 6,
      ends_at: null,
      ...(opts.policy === undefined ? {} : { late_join_policy: opts.policy }),
    }
    const tables: Record<string, unknown> = {
      user_profiles: wiring.userProfilesChain,
      coach_profiles: makeChain({ data: COACH_ROW }),
      group_programmes: makeChain({ data: programme }),
      group_programme_sessions: makeListChain({ data: SIX_WEEKS }),
      platform_config: makeChain({ data: { default_commission_rate: opts.commissionRate ?? 0.1 } }),
      group_programme_enrolments: wiring.enrolmentChain,
      group_programme_enrolment_sessions: wiring.enrolmentSessionsChain,
      payment_intents: wiring.piChain,
    }
    const adminFrom = jest.fn((table: string) => {
      const chain = tables[table]
      if (!chain) throw new Error(`unexpected table ${table}`)
      return chain
    })
    ;(createAdminClient as MockFn).mockReturnValue({ from: adminFrom, rpc: jest.fn() })
    return { ...wiring, tablesRead: () => adminFrom.mock.calls.map((c) => c[0] as string) }
  }

  /** Stripe, the enrolment row and the audit row must carry the same money. */
  function expectMoneyAgrees(
    w: ReturnType<typeof wireLateJoin>,
    expected: { coach: number; commission: number; total: number },
  ) {
    expect(w.stripeMock.paymentIntents.create).toHaveBeenCalledTimes(1)
    expect(w.stripeMock.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: expected.total }),
      expect.anything(),
    )
    expect(w.enrolmentChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        coach_amount_pence: expected.coach,
        commission_pence: expected.commission,
        parent_total_pence: expected.total,
        block_amount_pence: expected.coach,
        payment_model: 'block',
        booked_by_user_id: USER_PROFILE_ID,
      }),
    )
    expect(w.piChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        amount_pence: expected.total,
        application_fee_pence: expected.commission,
        coach_transfer_amount_pence: expected.coach,
      }),
    )
  }

  it('MONEY full_price: a late joiner pays the WHOLE block price (£135.00 + 10% = £148.50)', async () => {
    const w = wireLateJoin({ policy: 'full_price', nowMs: AFTER_SESSION_2 })
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(200)
    expectMoneyAgrees(w, { coach: 13500, commission: 1350, total: 14850 })
    expect(w.enrolmentChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ sessions_paid_for: 6, joined_at_session_number: 3, late_join_policy: 'full_price' }),
    )
  })

  it('MONEY default: a programme with NO rule stored prices exactly as full_price (unchanged behaviour)', async () => {
    const w = wireLateJoin({ policy: undefined, nowMs: AFTER_SESSION_2 })
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(200)
    expectMoneyAgrees(w, { coach: 13500, commission: 1350, total: 14850 })
  })

  it('MONEY pro_rata: a late joiner pays for the remaining sessions only (4 of 6 = £90.00 + 10% = £99.00)', async () => {
    const w = wireLateJoin({ policy: 'pro_rata', nowMs: AFTER_SESSION_2 })
    const res = await callPost({ ...BLOCK_BODY, expectedTotalPence: 9900 })

    expect(res.status).toBe(200)
    expectMoneyAgrees(w, { coach: 9000, commission: 900, total: 9900 })
    expect(w.enrolmentChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ sessions_paid_for: 4, joined_at_session_number: 3, late_join_policy: 'pro_rata' }),
    )
  })

  it('MONEY pro_rata at the pilot 0% commission: parent pays exactly the coach amount (£90.00)', async () => {
    const w = wireLateJoin({ policy: 'pro_rata', nowMs: AFTER_SESSION_2, commissionRate: 0 })
    const res = await callPost({ ...BLOCK_BODY, expectedTotalPence: 9000 })

    expect(res.status).toBe(200)
    expectMoneyAgrees(w, { coach: 9000, commission: 0, total: 9000 })
  })

  it('MONEY not_allowed BEFORE the first session: sold at the whole block price', async () => {
    const w = wireLateJoin({ policy: 'not_allowed', nowMs: BEFORE_START })
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(200)
    expectMoneyAgrees(w, { coach: 13500, commission: 1350, total: 14850 })
    expect(w.enrolmentChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ joined_at_session_number: 1, late_join_policy: 'not_allowed' }),
    )
  })

  it('not_allowed: 409 late_join_closed from the first session START — nothing written, no Stripe call', async () => {
    const w = wireLateJoin({ policy: 'not_allowed', nowMs: AT_FIRST_START })
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'late_join_closed' })
    expect(w.enrolmentChain.insert).not.toHaveBeenCalled()
    expect(w.piChain.insert).not.toHaveBeenCalled()
    expect(w.stripeMock.paymentIntents.create).not.toHaveBeenCalled()
    // Refused in the pricing step — the commission rate is never read.
    expect(w.tablesRead()).not.toContain('platform_config')
  })

  it('price_changed: a reduced (pro-rata) price is refused when the client did not confirm a total', async () => {
    const w = wireLateJoin({ policy: 'pro_rata', nowMs: AFTER_SESSION_2 })
    const res = await callPost(BLOCK_BODY)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'price_changed', totalPence: 9900 })
    expect(w.enrolmentChain.insert).not.toHaveBeenCalled()
    expect(w.piChain.insert).not.toHaveBeenCalled()
    expect(w.stripeMock.paymentIntents.create).not.toHaveBeenCalled()
  })

  it('price_changed: the total the page showed no longer matches', async () => {
    const w = wireLateJoin({ policy: 'pro_rata', nowMs: AFTER_SESSION_2 })
    const res = await callPost({ ...BLOCK_BODY, expectedTotalPence: 14850 })

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'price_changed', totalPence: 9900 })
    expect(w.enrolmentChain.insert).not.toHaveBeenCalled()
    expect(w.stripeMock.paymentIntents.create).not.toHaveBeenCalled()
  })

  it('400 invalid_body for a non-integer expectedTotalPence', async () => {
    wireLateJoin({ policy: 'pro_rata', nowMs: AFTER_SESSION_2 })
    const res = await callPost({ ...BLOCK_BODY, expectedTotalPence: 99.5 })
    expect(res.status).toBe(400)
  })

  it('per_session: the rule is never applied — no late-join columns written', async () => {
    const { enrolmentChain } = wireHappyPath()
    const res = await callPost({ ...VALID_BODY, expectedTotalPence: 1 })

    expect(res.status).toBe(200)
    const insertArg = enrolmentChain.insert.mock.calls[0][0] as Record<string, unknown>
    expect(insertArg.coach_amount_pence).toBe(5000)
    expect(insertArg).not.toHaveProperty('joined_at_session_number')
    expect(insertArg).not.toHaveProperty('late_join_policy')
  })

  // ── Idempotent retry must not replay a total the parent is no longer shown ──

  function wireReplay(opts: { storedTotalPence: number; policy: string }) {
    const w = wireLateJoin({ policy: opts.policy, nowMs: AFTER_SESSION_2 })
    // The token already has a stored intent + enrolment owned by THIS parent.
    w.piChain.maybeSingle.mockResolvedValue({
      data: { stripe_payment_intent_id: 'pi_old', enrolment_id: 'enrolment-old' },
      error: null,
    })
    w.enrolmentChain.maybeSingle.mockResolvedValue({
      data: {
        enrolment_reference: 'CRK-2099-OLD001',
        booked_by_user_id: USER_PROFILE_ID,
        parent_total_pence: opts.storedTotalPence,
      },
      error: null,
    })
    w.stripeMock.paymentIntents.retrieve.mockResolvedValue({
      status: 'requires_payment_method',
      client_secret: 'pi_old_secret',
    })
    return w
  }

  it('retry after the price dropped: the stored £148.50 intent is NOT replayed — a fresh £99.00 attempt under a fresh key', async () => {
    const w = wireReplay({ storedTotalPence: 14850, policy: 'pro_rata' })
    const res = await callPost({ ...BLOCK_BODY, idempotencyToken: 'tok-late', expectedTotalPence: 9900 })

    expect(res.status).toBe(200)
    const data = (await res.json()) as Record<string, unknown>
    expect(data.clientSecret).toBe('pi_test_enrol_1_secret')
    expect(w.stripeMock.paymentIntents.retrieve).not.toHaveBeenCalled()
    expect(w.stripeMock.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 9900 }),
      { idempotencyKey: `parent-enrolment-${ENROLMENT_ID}` },
    )
    expect(w.piChain.insert).toHaveBeenCalledWith(
      expect.objectContaining({ amount_pence: 9900, idempotency_key: `parent-enrolment-${ENROLMENT_ID}` }),
    )
  })

  it('retry confirming the SAME total replays the stored intent — no new enrolment, no new Stripe intent', async () => {
    const w = wireReplay({ storedTotalPence: 9900, policy: 'pro_rata' })
    const res = await callPost({ ...BLOCK_BODY, idempotencyToken: 'tok-late', expectedTotalPence: 9900 })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      clientSecret: 'pi_old_secret',
      enrolmentReference: 'CRK-2099-OLD001',
      enrolmentId: 'enrolment-old',
    })
    expect(w.enrolmentChain.insert).not.toHaveBeenCalled()
    expect(w.stripeMock.paymentIntents.create).not.toHaveBeenCalled()
  })

  it('retry from a client that sends no expectedTotalPence replays as before (unchanged)', async () => {
    const w = wireReplay({ storedTotalPence: 14850, policy: 'full_price' })
    const res = await callPost({ ...BLOCK_BODY, idempotencyToken: 'tok-late' })

    expect(res.status).toBe(200)
    expect(((await res.json()) as Record<string, unknown>).clientSecret).toBe('pi_old_secret')
    expect(w.stripeMock.paymentIntents.create).not.toHaveBeenCalled()
  })
})
