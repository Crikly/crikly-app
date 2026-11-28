import {
  isSessionBlockOver,
  programmeBookability,
  programmeEndMs,
  sessionEndMs,
  type BookabilitySession,
} from '@/lib/programmes/bookability'

// BUG-PAST-PROGRAMME — a programme has ended once the END of its last
// non-cancelled session has passed in Europe/London. These tests pin the
// instants explicitly (nowMs is a parameter), so they do not depend on the
// machine's clock or time zone.

function session(
  date: string,
  start = '10:00:00',
  end = '11:00:00',
  status = 'scheduled',
  slots?: unknown,
): BookabilitySession {
  return { session_date: date, start_time: start, end_time: end, status, slots }
}

// The staging programme that exposed the bug: Mon 7 Sep to Mon 28 Sep 2026.
const SEPTEMBER_BLOCK = [
  session('2026-09-07'),
  session('2026-09-14'),
  session('2026-09-21'),
  session('2026-09-28'),
]

describe('sessionEndMs', () => {
  it('resolves a BST end time 1h behind UTC', () => {
    // 28 Sep 2026 is BST → 11:00 London = 10:00Z.
    expect(sessionEndMs(session('2026-09-28'))).toBe(Date.UTC(2026, 8, 28, 10, 0))
  })

  it('resolves a GMT end time equal to UTC', () => {
    expect(sessionEndMs(session('2026-11-16'))).toBe(Date.UTC(2026, 10, 16, 11, 0))
  })

  it('uses the end of the LAST block for a camp day', () => {
    const camp = session('2026-11-16', '09:00:00', '12:00:00', 'scheduled', [
      { startTime: '09:00', endTime: '12:00' },
      { startTime: '13:00', endTime: '17:00' },
    ])
    expect(sessionEndMs(camp)).toBe(Date.UTC(2026, 10, 16, 17, 0))
  })

  it('returns null when the row has no usable times or date', () => {
    expect(sessionEndMs({ session_date: '2026-11-16', start_time: null, end_time: null, status: 'scheduled' })).toBeNull()
    expect(sessionEndMs(session('not-a-date'))).toBeNull()
  })
})

describe('programmeBookability — session rows', () => {
  it('is closed (ended) when every session is in the past', () => {
    const now = Date.UTC(2026, 10, 15, 12, 0) // 15 Nov 2026 — the staging report
    expect(programmeBookability({ sessions: SEPTEMBER_BLOCK, endsAt: null }, now)).toEqual({
      open: false,
      reason: 'ended',
    })
  })

  it('is open before the programme starts', () => {
    const now = Date.UTC(2026, 7, 1, 12, 0)
    expect(programmeBookability({ sessions: SEPTEMBER_BLOCK, endsAt: null }, now)).toEqual({
      open: true,
      reason: null,
    })
  })

  it('is open once started but not ended (option D — behaviour unchanged)', () => {
    const now = Date.UTC(2026, 8, 15, 12, 0) // after session 2, before session 3
    expect(programmeBookability({ sessions: SEPTEMBER_BLOCK, endsAt: null }, now).open).toBe(true)
  })

  it('is open while the last session is in progress', () => {
    const now = Date.UTC(2026, 8, 28, 9, 30) // 10:30 BST, session runs 10:00–11:00
    expect(programmeBookability({ sessions: SEPTEMBER_BLOCK, endsAt: null }, now).open).toBe(true)
  })

  it('is open one minute before the last session ends and closed exactly at the end', () => {
    const end = Date.UTC(2026, 8, 28, 10, 0) // 11:00 BST
    expect(programmeBookability({ sessions: SEPTEMBER_BLOCK, endsAt: null }, end - 60_000).open).toBe(true)
    expect(programmeBookability({ sessions: SEPTEMBER_BLOCK, endsAt: null }, end).open).toBe(false)
  })

  it('BST boundary: a 00:30 London finish is not treated as the UTC date', () => {
    // 23:30–00:30 cannot be stored on one row, so use a late finish instead:
    // 22:00–23:30 BST on 28 Sep ends at 22:30Z. At 22:00Z (23:00 BST) it is
    // still running; a naive UTC reading of "23:30" would keep it open an
    // hour too long.
    const late = [session('2026-09-28', '22:00:00', '23:30:00')]
    expect(programmeBookability({ sessions: late, endsAt: null }, Date.UTC(2026, 8, 28, 22, 0)).open).toBe(true)
    expect(programmeBookability({ sessions: late, endsAt: null }, Date.UTC(2026, 8, 28, 22, 30)).open).toBe(false)
  })

  it('ignores cancelled sessions when finding the last one', () => {
    const sessions = [
      session('2026-09-07'),
      session('2026-12-25', '10:00:00', '11:00:00', 'cancelled'),
    ]
    const now = Date.UTC(2026, 10, 15, 12, 0)
    expect(programmeBookability({ sessions, endsAt: null }, now).open).toBe(false)
  })

  it('counts completed sessions as real sessions', () => {
    const sessions = [session('2026-09-07', '10:00:00', '11:00:00', 'completed'), session('2026-12-25')]
    const now = Date.UTC(2026, 10, 15, 12, 0)
    expect(programmeBookability({ sessions, endsAt: null }, now).open).toBe(true)
  })

  it('session rows win over ends_at', () => {
    const now = Date.UTC(2026, 10, 15, 12, 0)
    expect(
      programmeBookability({ sessions: [session('2026-12-25')], endsAt: '2026-09-28T00:00:00.000Z' }, now).open,
    ).toBe(true)
  })
})

describe('programmeBookability — no usable session rows', () => {
  it('uses the ends_at date: open through the whole last London day', () => {
    const input = { sessions: [], endsAt: '2026-11-16T00:00:00.000Z' }
    expect(programmeBookability(input, Date.UTC(2026, 10, 16, 23, 59)).open).toBe(true)
    expect(programmeBookability(input, Date.UTC(2026, 10, 17, 0, 0)).open).toBe(false)
  })

  it('reads ends_at as a London date in BST', () => {
    // Written by a UTC server as midnight of 28 Sep; the London day ends at
    // 23:00Z on the 28th.
    const input = { sessions: [], endsAt: '2026-09-28T00:00:00.000Z' }
    expect(programmeBookability(input, Date.UTC(2026, 8, 28, 22, 59)).open).toBe(true)
    expect(programmeBookability(input, Date.UTC(2026, 8, 28, 23, 0)).open).toBe(false)
  })

  it('falls back to ends_at when every session row is cancelled', () => {
    const sessions = [session('2026-12-25', '10:00:00', '11:00:00', 'cancelled')]
    const now = Date.UTC(2026, 10, 15, 12, 0)
    expect(programmeBookability({ sessions, endsAt: '2026-09-28T00:00:00.000Z' }, now).open).toBe(false)
  })

  it('never ends with no rows and no ends_at (rolling)', () => {
    expect(programmeEndMs({ sessions: [], endsAt: null })).toBeNull()
    expect(programmeBookability({ sessions: [], endsAt: null }, Date.UTC(2099, 0, 1)).open).toBe(true)
  })

  it('stays open when a live row is unreadable, even if the readable rows are all past', () => {
    const now = Date.UTC(2026, 10, 15, 12, 0)
    const nullTimes: BookabilitySession = {
      session_date: '2026-12-25',
      start_time: null,
      end_time: null,
      status: 'scheduled',
    }
    expect(programmeBookability({ sessions: [session('2026-09-07'), nullTimes], endsAt: null }, now).open).toBe(true)
    // Inverted / overnight row times cannot be placed on the date either.
    const overnight = session('2026-09-28', '22:00:00', '00:30:00')
    expect(programmeBookability({ sessions: [session('2026-09-07'), overnight], endsAt: null }, now).open).toBe(true)
  })

  it('defaults to open when the dates are unreadable', () => {
    const now = Date.UTC(2099, 0, 1)
    expect(programmeBookability({ sessions: [], endsAt: 'garbage' }, now).open).toBe(true)
    expect(programmeBookability({ sessions: [session('garbage')], endsAt: null }, now).open).toBe(true)
  })
})

// ─── Step 1c: per-session cutoff by END time ───────────────────────────────────

describe('isSessionBlockOver', () => {
  // Mon 16 Nov 2026 is GMT: 10:00–11:00 London = 10:00Z–11:00Z.
  const GMT = { date: '2026-11-16', startTime: '10:00:00', endTime: '11:00:00' }
  // Thu 27 Aug 2026 is BST: 10:00–11:00 London = 09:00Z–10:00Z.
  const BST = { date: '2026-08-27', startTime: '10:00:00', endTime: '11:00:00' }

  it('is bookable one minute before the end', () => {
    expect(isSessionBlockOver(GMT, Date.UTC(2026, 10, 16, 10, 59))).toBe(false)
  })

  it('is over exactly at the end', () => {
    expect(isSessionBlockOver(GMT, Date.UTC(2026, 10, 16, 11, 0))).toBe(true)
  })

  it('is bookable while the session is in progress', () => {
    expect(isSessionBlockOver(GMT, Date.UTC(2026, 10, 16, 10, 30))).toBe(false)
  })

  it('is bookable earlier the same day, before it starts', () => {
    expect(isSessionBlockOver(GMT, Date.UTC(2026, 10, 16, 7, 0))).toBe(false)
  })

  it('is over later the same day (the old date rule kept it on sale until midnight)', () => {
    expect(isSessionBlockOver(GMT, Date.UTC(2026, 10, 16, 15, 0))).toBe(true)
  })

  it('BST boundary: the end is 10:00Z, not 11:00Z', () => {
    expect(isSessionBlockOver(BST, Date.UTC(2026, 7, 27, 9, 59))).toBe(false)
    expect(isSessionBlockOver(BST, Date.UTC(2026, 7, 27, 10, 0))).toBe(true)
  })

  it('BST boundary: just after London midnight, yesterday is over though UTC still says yesterday', () => {
    // 23:30Z on 26 Aug is 00:30 BST on 27 Aug. A 26 Aug session is over.
    const yesterday = { date: '2026-08-26', startTime: '18:00', endTime: '19:00' }
    expect(isSessionBlockOver(yesterday, Date.UTC(2026, 7, 26, 23, 30))).toBe(true)
  })

  it('already-past dates stay over; future dates stay bookable (unchanged)', () => {
    const now = Date.UTC(2026, 10, 16, 12, 0)
    expect(isSessionBlockOver({ date: '2020-01-01', startTime: '10:00', endTime: '11:00' }, now)).toBe(true)
    expect(isSessionBlockOver({ date: '2099-07-05', startTime: '10:00', endTime: '11:00' }, now)).toBe(false)
  })

  it('accepts HH:MM and HH:MM:SS alike', () => {
    const now = Date.UTC(2026, 10, 16, 11, 0)
    expect(isSessionBlockOver({ date: '2026-11-16', startTime: '10:00', endTime: '11:00' }, now)).toBe(true)
  })

  describe('unreadable times fall back to the London calendar date', () => {
    const noTimes = { date: '2026-11-16', startTime: null, endTime: undefined }

    it('bookable all of that London day', () => {
      expect(isSessionBlockOver(noTimes, Date.UTC(2026, 10, 16, 23, 59))).toBe(false)
    })

    it('over once that London day has passed', () => {
      expect(isSessionBlockOver(noTimes, Date.UTC(2026, 10, 17, 0, 0))).toBe(true)
    })

    it('an overnight / inverted block uses the date rule, not an end before its start', () => {
      const overnight = { date: '2026-11-16', startTime: '22:00', endTime: '00:30' }
      expect(isSessionBlockOver(overnight, Date.UTC(2026, 10, 16, 12, 0))).toBe(false)
      expect(isSessionBlockOver(overnight, Date.UTC(2026, 10, 17, 0, 0))).toBe(true)
    })

    it('an unreadable date is never treated as over', () => {
      expect(isSessionBlockOver({ date: 'garbage', startTime: '10:00', endTime: '11:00' }, Date.UTC(2099, 0, 1))).toBe(false)
    })
  })
})
