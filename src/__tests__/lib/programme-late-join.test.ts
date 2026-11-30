import {
  DEFAULT_LATE_JOIN_POLICY,
  MIN_LATE_JOIN_AMOUNT_PENCE,
  isLateJoinPolicy,
  lateJoinQuote,
  parseLateJoinPolicy,
  proRataAmountPence,
  sessionStartMs,
  type LateJoinPolicy,
} from '@/lib/programmes/late-join'
import type { BookabilitySession } from '@/lib/programmes/bookability'

// LATE-JOIN-1 — what a parent who joins a block programme after it has started
// pays, and whether they may join at all. A session is GONE once its START
// time has passed in Europe/London. These tests pin every instant (nowMs is a
// parameter), so they do not depend on the machine's clock or time zone.

function session(
  date: string,
  start: string | null = '10:00:00',
  end: string | null = '11:00:00',
  status = 'scheduled',
  slots?: unknown,
): BookabilitySession {
  return { session_date: date, start_time: start, end_time: end, status, slots }
}

// Six weekly Saturday sessions, 10:00–11:00 London, all in GMT (London = UTC).
const SIX_WEEKS = [
  session('2026-11-21'),
  session('2026-11-28'),
  session('2026-12-05'),
  session('2026-12-12'),
  session('2026-12-19'),
  session('2026-12-26'),
]
const BLOCK_PRICE = 13500 // £135.00

const BEFORE_START = Date.UTC(2026, 10, 21, 9, 59)
const AT_FIRST_START = Date.UTC(2026, 10, 21, 10, 0)
const DURING_SESSION_2 = Date.UTC(2026, 10, 28, 10, 30)
const AFTER_SESSION_2 = Date.UTC(2026, 10, 30, 12, 0)
const DURING_LAST_SESSION = Date.UTC(2026, 11, 26, 10, 30)

const POLICIES: LateJoinPolicy[] = ['not_allowed', 'full_price', 'pro_rata']

function quote(policy: LateJoinPolicy, nowMs: number, sessions = SIX_WEEKS, blockPricePence = BLOCK_PRICE) {
  return lateJoinQuote({ policy, blockPricePence, sessions }, nowMs)
}

describe('parseLateJoinPolicy / isLateJoinPolicy', () => {
  it('the default is full_price (the behaviour before the rule existed)', () => {
    expect(DEFAULT_LATE_JOIN_POLICY).toBe('full_price')
  })

  it.each(POLICIES)('accepts %s', (policy) => {
    expect(isLateJoinPolicy(policy)).toBe(true)
    expect(parseLateJoinPolicy(policy)).toBe(policy)
  })

  it.each([undefined, null, '', 'sometimes', 'PRO_RATA', true, false, 1, {}])(
    'treats %p as full_price — bad data never closes or re-prices a programme',
    (value) => {
      expect(isLateJoinPolicy(value)).toBe(false)
      expect(parseLateJoinPolicy(value)).toBe('full_price')
    },
  )
})

describe('sessionStartMs', () => {
  it('resolves a GMT start time equal to UTC', () => {
    expect(sessionStartMs(session('2026-11-21'))).toBe(Date.UTC(2026, 10, 21, 10, 0))
  })

  it('resolves a BST start time 1h behind UTC', () => {
    // 7 Sep 2026 is BST → 10:00 London = 09:00Z.
    expect(sessionStartMs(session('2026-09-07'))).toBe(Date.UTC(2026, 8, 7, 9, 0))
  })

  it('uses the start of the FIRST block when a row carries slots', () => {
    const row = session('2026-11-21', '13:00:00', '17:00:00', 'scheduled', [
      { startTime: '13:00', endTime: '17:00' },
      { startTime: '09:00', endTime: '12:00' },
    ])
    expect(sessionStartMs(row)).toBe(Date.UTC(2026, 10, 21, 9, 0))
  })

  it('is null when the row has no usable times or date', () => {
    expect(sessionStartMs(session('2026-11-21', null, null))).toBeNull()
    expect(sessionStartMs(session('not-a-date'))).toBeNull()
  })

  it('is null (never throws) for a malformed start time', () => {
    expect(sessionStartMs(session('2026-11-21', 'abc', '11:00:00'))).toBeNull()
    expect(sessionStartMs(session('2026-11-21', '25:00:00', '26:00:00'))).toBeNull()
  })
})

describe('proRataAmountPence', () => {
  it('is exact when the price divides evenly: £135 × 4 / 6 = £90.00', () => {
    expect(proRataAmountPence(13500, 4, 6)).toBe(9000)
  })

  it('rounds to whole pence: £100 × 3 / 7 = 4285.71p → 4286p', () => {
    expect(proRataAmountPence(10000, 3, 7)).toBe(4286)
  })

  it('rounds down below the half: £100 × 1 / 3 = 3333.33p → 3333p', () => {
    expect(proRataAmountPence(10000, 1, 3)).toBe(3333)
  })

  it('rounds half-up: 1005p × 1 / 2 = 502.5p → 503p', () => {
    expect(proRataAmountPence(1005, 1, 2)).toBe(503)
  })

  it('equals the block price when every session remains, and never exceeds it', () => {
    for (const total of [2, 3, 6, 7, 11, 13]) {
      expect(proRataAmountPence(13499, total, total)).toBe(13499)
      let previous = 0
      for (let remaining = 1; remaining <= total; remaining++) {
        const amount = proRataAmountPence(13499, remaining, total)
        expect(Number.isInteger(amount)).toBe(true)
        expect(amount).toBeLessThanOrEqual(13499)
        expect(amount).toBeGreaterThanOrEqual(previous)
        previous = amount
      }
    }
  })
})

describe('lateJoinQuote — before the first session starts', () => {
  it.each(POLICIES)('%s: open at the whole block price, joining at session 1', (policy) => {
    expect(quote(policy, BEFORE_START)).toEqual({
      open: true,
      reason: null,
      started: false,
      totalSessions: 6,
      remainingSessions: 6,
      joinSessionNumber: 1,
      coachAmountPence: BLOCK_PRICE,
      proRated: false,
    })
  })
})

describe('lateJoinQuote — not_allowed', () => {
  it('closes exactly at the first session START (London)', () => {
    expect(quote('not_allowed', AT_FIRST_START)).toMatchObject({
      open: false,
      reason: 'late_join_not_allowed',
      started: true,
      coachAmountPence: null,
    })
  })

  it('is still open one minute before the first session starts', () => {
    expect(quote('not_allowed', BEFORE_START).open).toBe(true)
  })

  it('stays closed for the rest of the programme', () => {
    expect(quote('not_allowed', AFTER_SESSION_2).open).toBe(false)
    expect(quote('not_allowed', DURING_LAST_SESSION).open).toBe(false)
  })

  it('BST: a 10:00 London first session closes the programme at 09:00Z', () => {
    const september = [session('2026-09-07'), session('2026-09-14')]
    expect(quote('not_allowed', Date.UTC(2026, 8, 7, 8, 59), september).open).toBe(true)
    expect(quote('not_allowed', Date.UTC(2026, 8, 7, 9, 0), september).open).toBe(false)
  })
})

describe('lateJoinQuote — full_price (default)', () => {
  it('a started programme is still sold at the WHOLE block price', () => {
    expect(quote('full_price', AFTER_SESSION_2)).toEqual({
      open: true,
      reason: null,
      started: true,
      totalSessions: 6,
      remainingSessions: 4,
      joinSessionNumber: 3,
      coachAmountPence: BLOCK_PRICE,
      proRated: false,
    })
  })

  it('stays open at the block price while the last session is in progress', () => {
    expect(quote('full_price', DURING_LAST_SESSION)).toMatchObject({
      open: true,
      coachAmountPence: BLOCK_PRICE,
      remainingSessions: 0,
      // No later session exists — the one under way is the last.
      joinSessionNumber: 6,
      proRated: false,
    })
  })
})

describe('lateJoinQuote — pro_rata (BR-18)', () => {
  it('charges for the remaining sessions only: 4 of 6 → £90.00, joining at session 3', () => {
    expect(quote('pro_rata', AFTER_SESSION_2)).toEqual({
      open: true,
      reason: null,
      started: true,
      totalSessions: 6,
      remainingSessions: 4,
      joinSessionNumber: 3,
      coachAmountPence: 9000,
      proRated: true,
    })
  })

  it('a session that has STARTED is gone: joining during session 2 pays for 4, not 5', () => {
    expect(quote('pro_rata', DURING_SESSION_2)).toMatchObject({
      remainingSessions: 4,
      joinSessionNumber: 3,
      coachAmountPence: 9000,
    })
  })

  it('the price drops at the exact start of a session', () => {
    expect(quote('pro_rata', Date.UTC(2026, 10, 28, 9, 59)).coachAmountPence).toBe(11250) // 5 of 6
    expect(quote('pro_rata', Date.UTC(2026, 10, 28, 10, 0)).coachAmountPence).toBe(9000) // 4 of 6
  })

  it('is closed once every session has started — nothing left to pay for', () => {
    expect(quote('pro_rata', DURING_LAST_SESSION)).toMatchObject({
      open: false,
      reason: 'no_sessions_remaining',
      coachAmountPence: null,
      proRated: false,
    })
  })

  it(`is closed when the amount is under ${MIN_LATE_JOIN_AMOUNT_PENCE}p`, () => {
    const ten = Array.from({ length: 10 }, (_, i) => session(`2026-11-${String(10 + i).padStart(2, '0')}`))
    // £5.00 over 10 sessions: 1 left = 50p (closed), 2 left = 100p (open).
    const oneLeft = Date.UTC(2026, 10, 18, 10, 0)
    const twoLeft = Date.UTC(2026, 10, 17, 10, 0)
    expect(quote('pro_rata', oneLeft, ten, 500)).toMatchObject({
      open: false,
      reason: 'amount_below_minimum',
      coachAmountPence: null,
    })
    expect(quote('pro_rata', twoLeft, ten, 500)).toMatchObject({ open: true, coachAmountPence: 100 })
  })
})

describe('lateJoinQuote — the schedule', () => {
  it('cancelled sessions count in neither the total nor the remaining', () => {
    const rows = [...SIX_WEEKS.slice(0, 5), session('2026-12-26', '10:00:00', '11:00:00', 'cancelled')]
    // 5 live sessions, 2 started → 3 of 5 → 13500 × 3 / 5 = 8100.
    expect(quote('pro_rata', AFTER_SESSION_2, rows)).toMatchObject({
      totalSessions: 5,
      remainingSessions: 3,
      joinSessionNumber: 3,
      coachAmountPence: 8100,
    })
  })

  it('a cancelled FIRST session does not start the programme', () => {
    const rows = [session('2026-11-21', '10:00:00', '11:00:00', 'cancelled'), ...SIX_WEEKS.slice(1)]
    const afterCancelledDate = Date.UTC(2026, 10, 22, 12, 0)
    expect(quote('not_allowed', afterCancelledDate, rows)).toMatchObject({ open: true, started: false })
  })

  it('does not depend on row order', () => {
    const shuffled = [SIX_WEEKS[4], SIX_WEEKS[0], SIX_WEEKS[5], SIX_WEEKS[2], SIX_WEEKS[1], SIX_WEEKS[3]]
    expect(quote('pro_rata', AFTER_SESSION_2, shuffled)).toEqual(quote('pro_rata', AFTER_SESSION_2))
  })

  it.each(POLICIES)('%s: with no session rows it stays open at the block price (cannot tell it started)', (policy) => {
    expect(quote(policy, AFTER_SESSION_2, [])).toEqual({
      open: true,
      reason: null,
      started: false,
      totalSessions: 0,
      remainingSessions: 0,
      joinSessionNumber: 1,
      coachAmountPence: BLOCK_PRICE,
      proRated: false,
    })
  })

  it.each(POLICIES)('%s: one live row with unreadable times fails OPEN at the block price', (policy) => {
    const rows = [...SIX_WEEKS.slice(0, 5), session('2026-12-26', null, null)]
    expect(quote(policy, AFTER_SESSION_2, rows)).toMatchObject({
      open: true,
      started: false,
      coachAmountPence: BLOCK_PRICE,
      proRated: false,
    })
  })

  it.each(POLICIES)('%s: a malformed start time fails OPEN at the block price (never throws)', (policy) => {
    const rows = [...SIX_WEEKS.slice(0, 5), session('2026-12-26', 'abc', '11:00:00')]
    expect(quote(policy, AFTER_SESSION_2, rows)).toMatchObject({
      open: true,
      started: false,
      coachAmountPence: BLOCK_PRICE,
      proRated: false,
    })
  })

  it('an unreadable CANCELLED row is ignored', () => {
    const rows = [...SIX_WEEKS, session('bad-date', null, null, 'cancelled')]
    expect(quote('pro_rata', AFTER_SESSION_2, rows).coachAmountPence).toBe(9000)
  })
})
