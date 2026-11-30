/** @jest-environment jsdom */
// LATE-JOIN-1: the coach's late-join rule picker shared by the create and edit
// forms (src/components/coach/shared/LateJoinPolicyPicker.tsx).

import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LateJoinPolicyPicker } from '@/components/coach/shared/LateJoinPolicyPicker'
import { LATE_JOIN_HELP, LATE_JOIN_OPTIONS, LATE_JOIN_QUESTION } from '@/constants/programmes'
import type { LateJoinPolicy } from '@/lib/programmes/late-join'

const POLICIES: LateJoinPolicy[] = ['full_price', 'pro_rata', 'not_allowed']

describe('LateJoinPolicyPicker', () => {
  it('renders the question and the help text', () => {
    render(<LateJoinPolicyPicker value="full_price" onChange={jest.fn()} />)
    expect(screen.getByText(LATE_JOIN_QUESTION)).toBeInTheDocument()
    expect(screen.getByText(LATE_JOIN_HELP)).toBeInTheDocument()
  })

  it('names the radio group by the question', () => {
    render(<LateJoinPolicyPicker value="full_price" onChange={jest.fn()} />)
    expect(screen.getByRole('radiogroup', { name: LATE_JOIN_QUESTION })).toBeInTheDocument()
  })

  it('renders three radios in the order full_price, pro_rata, not_allowed with their titles', () => {
    render(<LateJoinPolicyPicker value="full_price" onChange={jest.fn()} />)
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(3)
    expect(radios.map((r) => r.getAttribute('data-testid'))).toEqual(
      POLICIES.map((p) => `late-join-option-${p}`),
    )
    POLICIES.forEach((policy, i) => {
      expect(radios[i]).toHaveTextContent(LATE_JOIN_OPTIONS[policy].title)
      expect(radios[i]).toHaveTextContent(LATE_JOIN_OPTIONS[policy].description)
    })
  })

  it.each(POLICIES)('marks only the option matching value as checked (%s)', (value) => {
    render(<LateJoinPolicyPicker value={value} onChange={jest.fn()} />)
    for (const policy of POLICIES) {
      expect(screen.getByTestId(`late-join-option-${policy}`)).toHaveAttribute(
        'aria-checked',
        policy === value ? 'true' : 'false',
      )
    }
  })

  it.each(POLICIES)('clicking the %s option calls onChange with that policy', async (policy) => {
    const onChange = jest.fn()
    const user = userEvent.setup()
    render(<LateJoinPolicyPicker value="full_price" onChange={onChange} />)
    await user.click(screen.getByTestId(`late-join-option-${policy}`))
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(policy)
  })

  it('does not change its own selection (controlled by value)', async () => {
    const user = userEvent.setup()
    render(<LateJoinPolicyPicker value="full_price" onChange={jest.fn()} />)
    await user.click(screen.getByTestId('late-join-option-not_allowed'))
    expect(screen.getByTestId('late-join-option-full_price')).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('late-join-option-not_allowed')).toHaveAttribute('aria-checked', 'false')
  })

  it('applies the className to the wrapper', () => {
    render(<LateJoinPolicyPicker value="full_price" onChange={jest.fn()} className="mb-4" />)
    expect(screen.getByTestId('late-join-policy-picker')).toHaveClass('mb-4')
  })
})
