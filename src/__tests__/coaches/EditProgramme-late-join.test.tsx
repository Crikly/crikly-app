/** @jest-environment jsdom */
// LATE-JOIN-1: the programme edit form's late-join rule.
//   - block programmes show the picker, preselected from the stored rule
//   - per-session programmes show no picker (and send no rule)
//   - the rule is saved in the PATCH body
//   - the rule is NOT part of the schedule/pricing lock: a LOCKED programme
//     (current_spots > 0) still shows the picker and still sends the rule,
//     while sending no schedule or pricing fields.

import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockPush = jest.fn()
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}))

jest.mock('@/components/coach/shared/LocationAutocomplete', () => ({
  VenueAutocomplete: () => null,
}))
jest.mock('@/components/coach/shared/ProgrammeImagePicker', () => ({
  ProgrammeImagePicker: () => null,
}))
jest.mock('@/components/coach/SessionCalendar', () => ({
  SessionCalendar: () => null,
}))
jest.mock('@/components/ui', () => ({
  DatePicker: () => null,
  TimePicker: () => null,
  todayYYYYMMDD: () => '2026-07-09',
}))

import { EditProgramme } from '@/components/coach/EditProgramme'

const PROGRAMME_ID = 'programme-uuid-001'

const BASE_DATA: Record<string, unknown> = {
  title: 'Spring Nets',
  description: 'Weekly nets',
  skill_level: 'all',
  age_groups: [],
  days_of_week: [6],
  day_of_week: 6,
  start_time: '09:00:00',
  duration_minutes: 60,
  starts_at: null,
  ends_at: null,
  session_dates: [],
  camp_mode: false,
  max_spots: 8,
  payment_type: 'block_upfront',
  price_per_session_pence: 16000,
  block_price_pence: 16000,
  block_session_count: 4,
  venue_name: '',
  venue_address: '',
  image_url: null,
  sport_name: 'Cricket',
  schedule_type: 'fixed',
  current_spots: 0,
  status: 'draft',
  session_count: 4,
}

// Fields that belong to the schedule/pricing lock — never sent when locked.
const LOCKED_FIELDS = [
  'days_of_week',
  'day_of_week',
  'start_time',
  'duration_minutes',
  'starts_at',
  'rolling_end_date',
  'session_dates',
  'campMode',
  'max_spots',
  'payment_type',
  'price_per_session_pence',
  'block_price_pence',
  'block_session_count',
]

function mockFetch(data: Record<string, unknown>): jest.Mock {
  return jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) } as unknown as Response)
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) } as unknown as Response)
  })
}

async function renderLoaded(data: Record<string, unknown>): Promise<void> {
  global.fetch = mockFetch(data)
  render(<EditProgramme programmeId={PROGRAMME_ID} />)
  await screen.findByDisplayValue('Spring Nets')
}

function patchBody(): Record<string, unknown> {
  const calls = (global.fetch as jest.Mock).mock.calls as Array<[string, RequestInit | undefined]>
  const patch = calls.find(([, init]) => init?.method === 'PATCH')
  if (!patch || !patch[1]?.body) throw new Error('no PATCH request was made')
  return JSON.parse(patch[1].body as string) as Record<string, unknown>
}

afterEach(() => {
  jest.clearAllMocks()
})

describe('EditProgramme — late-join rule (LATE-JOIN-1)', () => {
  it('shows the picker for a block programme with the stored rule checked', async () => {
    await renderLoaded({ ...BASE_DATA, late_join_policy: 'pro_rata' })
    expect(screen.getByTestId('late-join-policy-picker')).toBeInTheDocument()
    expect(screen.getByTestId('late-join-option-pro_rata')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('late-join-option-full_price')).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('late-join-option-not_allowed')).toHaveAttribute('aria-checked', 'false')
  })

  it('defaults a block programme with no stored rule to full_price', async () => {
    await renderLoaded({ ...BASE_DATA, late_join_policy: null })
    expect(screen.getByTestId('late-join-option-full_price')).toHaveAttribute('aria-checked', 'true')
  })

  it('shows no picker for a per-session programme', async () => {
    await renderLoaded({
      ...BASE_DATA,
      payment_type: 'per_session',
      block_price_pence: null,
      block_session_count: null,
      price_per_session_pence: 2800,
      late_join_policy: 'pro_rata',
    })
    expect(screen.queryByTestId('late-join-policy-picker')).not.toBeInTheDocument()
  })

  it('does not send late_join_policy when saving a per-session programme', async () => {
    const user = userEvent.setup()
    await renderLoaded({
      ...BASE_DATA,
      payment_type: 'per_session',
      block_price_pence: null,
      block_session_count: null,
      price_per_session_pence: 2800,
    })
    await user.click(screen.getByRole('button', { name: /Save changes/i }))
    expect('late_join_policy' in patchBody()).toBe(false)
  })

  it('changing the option and saving sends the new late_join_policy in the PATCH body', async () => {
    const user = userEvent.setup()
    await renderLoaded({ ...BASE_DATA, late_join_policy: 'full_price' })
    await user.click(screen.getByTestId('late-join-option-not_allowed'))
    expect(screen.getByTestId('late-join-option-not_allowed')).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', { name: /Save changes/i }))
    expect(patchBody().late_join_policy).toBe('not_allowed')
  })

  it('saving without touching the picker re-sends the stored rule', async () => {
    const user = userEvent.setup()
    await renderLoaded({ ...BASE_DATA, late_join_policy: 'pro_rata' })
    await user.click(screen.getByRole('button', { name: /Save changes/i }))
    expect(patchBody().late_join_policy).toBe('pro_rata')
  })

  describe('locked programme (current_spots > 0)', () => {
    const LOCKED = { ...BASE_DATA, current_spots: 3, status: 'active', late_join_policy: 'full_price' }

    it('still shows the picker and it is not disabled', async () => {
      await renderLoaded(LOCKED)
      expect(screen.getByTestId('late-join-policy-picker')).toBeInTheDocument()
      for (const policy of ['full_price', 'pro_rata', 'not_allowed']) {
        expect(screen.getByTestId(`late-join-option-${policy}`)).toBeEnabled()
      }
      // The picker sits outside the pointer-events-none lock wrapper.
      expect(screen.getByTestId('late-join-policy-picker').closest('.pointer-events-none')).toBeNull()
    })

    it('still sends late_join_policy in the PATCH, and no schedule or pricing fields', async () => {
      const user = userEvent.setup()
      await renderLoaded(LOCKED)
      await user.click(screen.getByTestId('late-join-option-pro_rata'))
      await user.click(screen.getByRole('button', { name: /Save changes/i }))

      const body = patchBody()
      expect(body.late_join_policy).toBe('pro_rata')
      for (const field of LOCKED_FIELDS) {
        expect(field in body).toBe(false)
      }
    })
  })
})
