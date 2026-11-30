// STAGE1-CANCEL-OFFLINE-2: the public coach profile's programme card must say
// what its price actually buys. A block programme is one price for the whole
// block ("£160 for 4 sessions") — it used to be labelled "per session".

jest.mock('@/lib/supabase/server', () => ({
  createClient: jest.fn(),
}))

import { filterBookableProgrammes, programmeCardPrice } from '@/app/coaches/[id]/_components/_data/programmes'

describe('programmeCardPrice', () => {
  it('labels a block programme with its session count, using the block price', () => {
    expect(
      programmeCardPrice({
        payment_type: 'block_upfront',
        price_per_session_pence: 16000,
        block_price_pence: 16000,
        block_session_count: 4,
      }),
    ).toEqual({ pricePence: 16000, per: 'for 4 sessions' })
  })

  it('uses the singular for a one-session block', () => {
    expect(
      programmeCardPrice({
        payment_type: 'block_upfront',
        price_per_session_pence: 4000,
        block_price_pence: 4000,
        block_session_count: 1,
      }).per,
    ).toBe('for 1 session')
  })

  it('says "total" for a block programme with no session count', () => {
    expect(
      programmeCardPrice({
        payment_type: 'block_upfront',
        price_per_session_pence: 16000,
        block_price_pence: 16000,
        block_session_count: null,
      }),
    ).toEqual({ pricePence: 16000, per: 'total' })
  })

  it('keeps "per session" for a per-session programme (unchanged)', () => {
    expect(
      programmeCardPrice({
        payment_type: 'per_session',
        price_per_session_pence: 2800,
        block_price_pence: null,
        block_session_count: null,
      }),
    ).toEqual({ pricePence: 2800, per: 'per session' })
  })

  it('falls back to the per-session figure, truthfully labelled, when a block row has no block price', () => {
    expect(
      programmeCardPrice({
        payment_type: 'block_upfront',
        price_per_session_pence: 4000,
        block_price_pence: null,
        block_session_count: 4,
      }),
    ).toEqual({ pricePence: 4000, per: 'per session' })
  })
})

// ─── BUG-PAST-PROGRAMME: the profile carousel hides ended programmes ───────────

describe('filterBookableProgrammes', () => {
  const NOW = Date.UTC(2026, 10, 15, 12, 0) // 15 Nov 2026
  const s = (programmeId: string, date: string, status = 'scheduled') => ({
    group_programme_id: programmeId,
    session_date: date,
    start_time: '10:00:00',
    end_time: '11:00:00',
    status,
    slots: null,
  })

  it('drops a programme whose sessions are all in the past', () => {
    const rows = [
      { id: 'ended', ends_at: null },
      { id: 'live', ends_at: null },
    ]
    const sessions = [s('ended', '2026-09-07'), s('ended', '2026-09-28'), s('live', '2026-12-07')]
    expect(filterBookableProgrammes(rows, sessions, NOW).map((r) => r.id)).toEqual(['live'])
  })

  it('keeps a programme that has started but not ended', () => {
    const rows = [{ id: 'mid-run', ends_at: null }]
    const sessions = [s('mid-run', '2026-11-02'), s('mid-run', '2026-11-30')]
    expect(filterBookableProgrammes(rows, sessions, NOW)).toHaveLength(1)
  })

  it('keeps a programme with no session rows and no ends_at', () => {
    expect(filterBookableProgrammes([{ id: 'rolling', ends_at: null }], [], NOW)).toHaveLength(1)
  })

  it('with no session rows, uses ends_at', () => {
    const rows = [
      { id: 'over', ends_at: '2026-09-28T00:00:00.000Z' },
      { id: 'running', ends_at: '2026-12-20T00:00:00.000Z' },
    ]
    expect(filterBookableProgrammes(rows, [], NOW).map((r) => r.id)).toEqual(['running'])
  })

  it('ignores cancelled sessions', () => {
    const rows = [{ id: 'p', ends_at: null }]
    const sessions = [s('p', '2026-09-07'), s('p', '2026-12-07', 'cancelled')]
    expect(filterBookableProgrammes(rows, sessions, NOW)).toHaveLength(0)
  })
})
