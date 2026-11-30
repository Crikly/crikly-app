/** @jest-environment jsdom */
// LATE-JOIN-1: the programme create wizard's late-join rule.
//   - the picker appears on the payment step ONLY when "Block upfront" is chosen
//   - it defaults to full_price
//   - the step-3 PATCH carries late_join_policy for a block programme (the old
//     bug: the coach's choice was never saved — "TODO Fix-59")
//   - a per-session programme sends no late_join_policy on that PATCH

import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SessionEntry } from '@/components/coach/programmeConstants'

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
jest.mock('@/components/coach/ShareCardModal', () => ({
  ShareCardModal: () => null,
}))

// Step 2 needs a commencing date and exactly `sessionCount` dates. The real
// calendar and date picker are irrelevant here — these stubs just supply them.
jest.mock('@/components/ui', () => ({
  DatePicker: ({ onChange }: { onChange: (v: string) => void }) => (
    <button type="button" data-testid="stub-set-start" onClick={() => onChange('2026-12-05')}>
      set start
    </button>
  ),
  TimePicker: () => null,
  todayYYYYMMDD: () => '2026-07-09',
}))
jest.mock('@/components/coach/SessionCalendar', () => ({
  SessionCalendar: ({
    sessionCount,
    onChange,
  }: {
    sessionCount: number
    onChange: (next: SessionEntry[]) => void
  }) => (
    <button
      type="button"
      data-testid="stub-fill-sessions"
      onClick={() =>
        onChange(
          Array.from({ length: sessionCount }, (_, i) => ({
            date: `2026-12-${String(5 + i).padStart(2, '0')}`,
            startTime: '09:00',
            endTime: '10:00',
          })),
        )
      }
    >
      fill sessions
    </button>
  ),
}))

import { CreateProgramme } from '@/components/coach/CreateProgramme'

const DRAFT_ID = 'draft-programme-uuid-001'

interface Recorded {
  url: string
  method: string
  body: Record<string, unknown> | null
}

let recorded: Recorded[] = []

function installFetch(): void {
  recorded = []
  global.fetch = jest.fn().mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    recorded.push({
      url,
      method,
      body: init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : null,
    })
    if (url === '/api/coaches/sports') {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({ sports: [{ id: 'sport-row-1', sport_id: 'sport-uuid-1', sport_name: 'Cricket' }] }),
      } as unknown as Response)
    }
    if (method === 'POST') {
      return Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve({ id: DRAFT_ID }) } as unknown as Response)
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) } as unknown as Response)
  })
}

async function clickContinue(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const button = screen.getByRole('button', { name: /Continue/i })
  await waitFor(() => expect(button).toBeEnabled())
  await user.click(button)
}

/** Walk the wizard to step 3 (spots and payment). */
async function reachPaymentStep(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  render(<CreateProgramme />)
  await user.type(await screen.findByPlaceholderText('e.g. Saturday Beginner Cricket'), 'Winter Block')
  await clickContinue(user) // step 1 -> POST draft
  await screen.findByTestId('stub-fill-sessions')
  await user.click(screen.getByTestId('stub-set-start'))
  await user.click(screen.getByTestId('stub-fill-sessions'))
  await clickContinue(user) // step 2 -> PATCH schedule
  await screen.findByText('Payment type')
}

function lastPatch(): Record<string, unknown> {
  const patches = recorded.filter((r) => r.method === 'PATCH')
  const last = patches[patches.length - 1]
  if (!last || !last.body) throw new Error('no PATCH was recorded')
  return last.body
}

beforeEach(() => {
  installFetch()
})

afterEach(() => {
  jest.clearAllMocks()
})

describe('CreateProgramme — late-join rule on the payment step (LATE-JOIN-1)', () => {
  it('does not show the picker while "Per session" (the default) is selected', async () => {
    const user = userEvent.setup()
    await reachPaymentStep(user)
    expect(screen.queryByTestId('late-join-policy-picker')).not.toBeInTheDocument()
  })

  it('shows the picker once "Block upfront" is selected, defaulting to full_price', async () => {
    const user = userEvent.setup()
    await reachPaymentStep(user)
    await user.click(screen.getByText('Block upfront'))
    expect(screen.getByTestId('late-join-policy-picker')).toBeInTheDocument()
    expect(screen.getByTestId('late-join-option-full_price')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('late-join-option-pro_rata')).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('late-join-option-not_allowed')).toHaveAttribute('aria-checked', 'false')
  })

  it('hides the picker again when switching back to "Per session"', async () => {
    const user = userEvent.setup()
    await reachPaymentStep(user)
    await user.click(screen.getByText('Block upfront'))
    await user.click(screen.getByText('Per session'))
    expect(screen.queryByTestId('late-join-policy-picker')).not.toBeInTheDocument()
  })

  it('the step-3 PATCH for a block programme carries the chosen late_join_policy', async () => {
    const user = userEvent.setup()
    await reachPaymentStep(user)
    await user.click(screen.getByText('Block upfront'))
    await user.click(screen.getByTestId('late-join-option-pro_rata'))
    await clickContinue(user) // step 3 -> PATCH settings

    await waitFor(() => expect(recorded.filter((r) => r.method === 'PATCH')).toHaveLength(2))
    const body = lastPatch()
    expect(recorded.filter((r) => r.method === 'PATCH').pop()?.url).toBe(`/api/coaches/programmes/${DRAFT_ID}`)
    expect(body.payment_type).toBe('block_upfront')
    expect(body.late_join_policy).toBe('pro_rata')
  })

  it('sends full_price on the step-3 PATCH when the coach leaves the default', async () => {
    const user = userEvent.setup()
    await reachPaymentStep(user)
    await user.click(screen.getByText('Block upfront'))
    await clickContinue(user)

    await waitFor(() => expect(recorded.filter((r) => r.method === 'PATCH')).toHaveLength(2))
    expect(lastPatch().late_join_policy).toBe('full_price')
  })

  it('does not send late_join_policy on the step-3 PATCH for a per-session programme', async () => {
    const user = userEvent.setup()
    await reachPaymentStep(user)
    await clickContinue(user)

    await waitFor(() => expect(recorded.filter((r) => r.method === 'PATCH')).toHaveLength(2))
    const body = lastPatch()
    expect(body.payment_type).toBe('per_session')
    expect('late_join_policy' in body).toBe(false)
  })
})
