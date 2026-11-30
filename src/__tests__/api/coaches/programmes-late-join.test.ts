// LATE-JOIN-1: the coach programme API carries the late-join rule
// (group_programmes.late_join_policy: not_allowed | full_price | pro_rata).
//   POST   → optional; omitted leaves the DB default; invalid → 400, no insert;
//            the retired late_joining_allowed flag is no longer written
//   GET    → list + single responses report the rule; unknown/missing → full_price
//   PATCH  → writable at any time, even with enrolments (not part of the
//            schedule/pricing lock); invalid → 400, nothing updated

jest.mock('@supabase/ssr', () => ({
  createServerClient: jest.fn(),
}))

jest.mock('next/headers', () => ({
  cookies: jest.fn(() => ({ getAll: () => [], set: jest.fn() })),
}))

jest.mock('@/lib/supabase/admin', () => ({
  createAdminClient: jest.fn(),
}))

jest.mock('@/lib/availability/commitments', () => {
  const actual = jest.requireActual('@/lib/availability/commitments')
  return { ...actual, getCoachCommitments: jest.fn().mockResolvedValue([]) }
})

import { createServerClient } from '@supabase/ssr'
import type { NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'

const INVALID_MESSAGE = 'late_join_policy must be one of: not_allowed, full_price, pro_rata'

function makeChain() {
  const c: Record<string, jest.Mock> = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gte', 'lte', 'or', 'order', 'limit', 'upsert', 'insert', 'update', 'delete', 'not']) {
    c[m] = jest.fn(() => c)
  }
  c.single = jest.fn()
  c.maybeSingle = jest.fn()
  return c
}

const mockGetUser = jest.fn()
const mockFrom = jest.fn()
const mockSupabase = { auth: { getUser: mockGetUser }, from: mockFrom }

beforeEach(() => {
  jest.clearAllMocks()
  ;(createServerClient as jest.Mock).mockReturnValue(mockSupabase)
})

// requireCoachContext = 3 SSR from() calls; later SSR reads resolve a null row.
function mockCoachAuth(opts: { withSportCheck?: boolean } = {}) {
  mockGetUser.mockResolvedValue({ data: { user: { id: 'user-123' } }, error: null })
  mockFrom.mockImplementation(() => {
    const c = makeChain()
    c.single.mockResolvedValue({ data: { name: 'Cricket' }, error: null })
    return c
  })
  const steps: Array<Record<string, unknown>> = [
    { id: 'profile-uuid' },
    { role: 'coach' },
    { id: 'coach-uuid' },
  ]
  if (opts.withSportCheck) steps.push({ id: 'coach-sport-uuid' })
  for (const data of steps) {
    mockFrom.mockImplementationOnce(() => {
      const c = makeChain()
      c.single.mockResolvedValue({ data, error: null })
      return c
    })
  }
}

const programmeRow = {
  id: 'prog-1', sport_id: 'sport-1', title: 'Summer Camp', description: null,
  schedule_type: 'fixed', day_of_week: 6, days_of_week: [6], start_time: '10:00:00',
  duration_minutes: 60, max_spots: 10, current_spots: 0, payment_type: 'block_upfront',
  price_per_session_pence: 13500, block_price_pence: 13500, block_session_count: 6,
  currency: 'GBP', status: 'draft', created_at: '2026-10-01T00:00:00Z',
  venue_name: null, venue_address: null, skill_level: 'all', session_count: 6,
  min_participants: null, cancellation_window_hours: 24, image_url: null, age_groups: [],
  starts_at: null, ends_at: null, camp_mode: false,
}

// Shared admin chain: .single resolves queued results in order; awaiting the
// chain directly resolves `listData` (list reads / session inserts).
function makeAdmin(singles: Array<Record<string, unknown>>, listData: unknown = []) {
  const chain: Record<string, unknown> = {}
  const calls: Record<string, jest.Mock> = {}
  for (const m of ['select', 'insert', 'update', 'upsert', 'delete', 'eq', 'is', 'in', 'order', 'gte', 'lte', 'not', 'neq']) {
    calls[m] = jest.fn(() => chain)
    chain[m] = calls[m]
  }
  const single = jest.fn()
  for (const s of singles) single.mockResolvedValueOnce(s)
  chain.single = single
  chain.then = (resolve: (r: unknown) => void) => resolve({ data: listData, error: null })
  const admin = { from: jest.fn(() => chain) }
  ;(createAdminClient as jest.Mock).mockReturnValue(admin)
  return { admin, calls }
}

const postBase = {
  sport_id: 'sport-1',
  title: 'Summer Camp',
  schedule_type: 'fixed',
  day_of_week: 6,
  start_time: '10:00',
  duration_minutes: 60,
  max_spots: 10,
  payment_type: 'block_upfront',
  price_per_session_pence: 13500,
  block_price_pence: 13500,
  block_session_count: 6,
  session_dates: [{ date: '2026-12-05', startTime: '10:00', endTime: '11:00' }],
}

async function callPost(body: Record<string, unknown>) {
  const { POST } = await import('@/app/api/coaches/programmes/route')
  const request = new Request('http://localhost/api/coaches/programmes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return POST(request as unknown as NextRequest)
}

async function callList() {
  const { GET } = await import('@/app/api/coaches/programmes/route')
  return GET(new Request('http://localhost/api/coaches/programmes') as unknown as NextRequest)
}

async function callGetOne() {
  const { GET } = await import('@/app/api/coaches/programmes/[programmeId]/route')
  return GET(
    new Request('http://localhost/api/coaches/programmes/prog-1') as unknown as NextRequest,
    { params: Promise.resolve({ programmeId: 'prog-1' }) },
  )
}

async function callPatch(body: Record<string, unknown>) {
  const { PATCH } = await import('@/app/api/coaches/programmes/[programmeId]/route')
  const request = new Request('http://localhost/api/coaches/programmes/prog-1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return PATCH(request as unknown as NextRequest, { params: Promise.resolve({ programmeId: 'prog-1' }) })
}

describe('POST /api/coaches/programmes — late_join_policy', () => {
  it.each(['pro_rata', 'not_allowed', 'full_price'])('inserts late_join_policy %s when supplied', async (policy) => {
    mockCoachAuth({ withSportCheck: true })
    const { calls } = makeAdmin([{ data: { ...programmeRow, late_join_policy: policy }, error: null }])

    const res = await callPost({ ...postBase, late_join_policy: policy })
    const json = await res.json()

    expect(res.status).toBe(201)
    expect(calls.insert.mock.calls[0][0]).toMatchObject({ late_join_policy: policy })
    expect(json.late_join_policy).toBe(policy)
  })

  it('leaves late_join_policy out of the insert when omitted, so the DB default (full_price) applies', async () => {
    mockCoachAuth({ withSportCheck: true })
    const { calls } = makeAdmin([{ data: { ...programmeRow, late_join_policy: 'full_price' }, error: null }])

    const res = await callPost(postBase)

    expect(res.status).toBe(201)
    expect(Object.keys(calls.insert.mock.calls[0][0])).not.toContain('late_join_policy')
    expect((await res.json()).late_join_policy).toBe('full_price')
  })

  it.each([['sometimes'], [true], [5], [null], ['PRO_RATA']])(
    'returns 400 and inserts nothing when late_join_policy is %p',
    async (value) => {
      mockCoachAuth({ withSportCheck: true })
      const { calls, admin } = makeAdmin([])

      const res = await callPost({ ...postBase, late_join_policy: value })
      const json = await res.json()

      expect(res.status).toBe(400)
      expect(JSON.stringify(json)).toContain(INVALID_MESSAGE)
      expect(calls.insert).not.toHaveBeenCalled()
      expect(admin.from).not.toHaveBeenCalled()
    },
  )

  it('no longer writes late_joining_allowed, even when the body sends it', async () => {
    mockCoachAuth({ withSportCheck: true })
    const { calls } = makeAdmin([{ data: { ...programmeRow, late_join_policy: 'full_price' }, error: null }])

    const res = await callPost({ ...postBase, late_joining_allowed: true })

    expect(res.status).toBe(201)
    expect(Object.keys(calls.insert.mock.calls[0][0])).not.toContain('late_joining_allowed')
  })

  it('reports a missing or unknown stored value as full_price', async () => {
    mockCoachAuth({ withSportCheck: true })
    makeAdmin([{ data: { ...programmeRow, late_join_policy: 'bogus' }, error: null }])

    const res = await callPost(postBase)

    expect((await res.json()).late_join_policy).toBe('full_price')
  })
})

describe('GET /api/coaches/programmes — late_join_policy', () => {
  it('includes late_join_policy per programme and falls back to full_price for missing or unknown values', async () => {
    mockCoachAuth()
    makeAdmin([], [
      { ...programmeRow, id: 'p-a', late_join_policy: 'pro_rata' },
      { ...programmeRow, id: 'p-b', late_join_policy: 'not_allowed' },
      { ...programmeRow, id: 'p-c' },
      { ...programmeRow, id: 'p-d', late_join_policy: 'weird' },
    ])

    const res = await callList()
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json.programmes.map((p: { late_join_policy: string }) => p.late_join_policy)).toEqual([
      'pro_rata', 'not_allowed', 'full_price', 'full_price',
    ])
  })

  it('selects late_join_policy from the database', async () => {
    mockCoachAuth()
    const { calls } = makeAdmin([], [])

    await callList()

    expect(calls.select.mock.calls[0][0]).toContain('late_join_policy')
  })
})

describe('GET /api/coaches/programmes/[programmeId] — late_join_policy', () => {
  it.each([
    ['pro_rata', 'pro_rata'],
    [undefined, 'full_price'],
    ['unknown', 'full_price'],
  ])('reports stored %p as %s', async (stored, expected) => {
    mockCoachAuth()
    makeAdmin([{ data: { ...programmeRow, late_join_policy: stored }, error: null }])

    const res = await callGetOne()

    expect(res.status).toBe(200)
    expect((await res.json()).late_join_policy).toBe(expected)
  })
})

describe('PATCH /api/coaches/programmes/[programmeId] — late_join_policy', () => {
  const existing = {
    id: 'prog-1', status: 'active', current_spots: 0, max_spots: 10, schedule_type: 'fixed',
    days_of_week: [6], day_of_week: 6, session_count: 6, starts_at: null, ends_at: null,
    camp_mode: false, payment_type: 'block_upfront',
  }

  it.each(['not_allowed', 'full_price', 'pro_rata'])('writes late_join_policy %s to the update', async (policy) => {
    mockCoachAuth()
    const { calls } = makeAdmin([
      { data: existing, error: null },
      { data: { ...programmeRow, status: 'active', late_join_policy: policy }, error: null },
    ])

    const res = await callPatch({ late_join_policy: policy })

    expect(res.status).toBe(200)
    expect(calls.update.mock.calls[0][0]).toMatchObject({ late_join_policy: policy })
    expect((await res.json()).late_join_policy).toBe(policy)
  })

  it.each([['sometimes'], [true], [5], [null]])(
    'returns 400 and updates nothing when late_join_policy is %p',
    async (value) => {
      mockCoachAuth()
      const { calls } = makeAdmin([{ data: existing, error: null }])

      const res = await callPatch({ late_join_policy: value })

      expect(res.status).toBe(400)
      expect(JSON.stringify(await res.json())).toContain(INVALID_MESSAGE)
      expect(calls.update).not.toHaveBeenCalled()
    },
  )

  it('succeeds when the programme already has enrolments — the rule is not part of the schedule/pricing lock', async () => {
    mockCoachAuth()
    const { calls } = makeAdmin([
      { data: { ...existing, current_spots: 4 }, error: null },
      { data: { ...programmeRow, current_spots: 4, status: 'active', late_join_policy: 'not_allowed' }, error: null },
    ])

    const res = await callPatch({ late_join_policy: 'not_allowed' })

    expect(res.status).toBe(200)
    expect(calls.update.mock.calls[0][0]).toMatchObject({ late_join_policy: 'not_allowed' })
  })

  it('does not include late_join_policy in the update when the field is not sent', async () => {
    mockCoachAuth()
    const { calls } = makeAdmin([
      { data: existing, error: null },
      { data: { ...programmeRow, status: 'active', title: 'Renamed' }, error: null },
    ])

    const res = await callPatch({ title: 'Renamed' })

    expect(res.status).toBe(200)
    expect(Object.keys(calls.update.mock.calls[0][0])).not.toContain('late_join_policy')
  })
})
