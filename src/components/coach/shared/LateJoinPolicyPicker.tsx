'use client'

// LATE-JOIN-1: the coach's late-join rule for a BLOCK programme — one of three
// plain-language choices (group_programmes.late_join_policy). Shared by the
// create and edit forms so the wording and default can never differ.
//
// Not part of the schedule/pricing lock: the rule can be changed after parents
// have enrolled, and only affects parents who book afterwards.

import { Check } from 'lucide-react'
import type { LateJoinPolicy } from '@/lib/programmes/late-join'
import {
  LATE_JOIN_HELP,
  LATE_JOIN_OPTION_ORDER,
  LATE_JOIN_OPTIONS,
  LATE_JOIN_QUESTION,
} from '@/constants/programmes'

interface LateJoinPolicyPickerProps {
  value: LateJoinPolicy
  onChange: (value: LateJoinPolicy) => void
  className?: string
}

export function LateJoinPolicyPicker({ value, onChange, className }: LateJoinPolicyPickerProps) {
  return (
    <div className={className} data-testid="late-join-policy-picker">
      <p id="late-join-policy-label" className="block text-xs font-medium text-neutral-600 mb-2">
        {LATE_JOIN_QUESTION}
      </p>
      <div role="radiogroup" aria-labelledby="late-join-policy-label" className="flex flex-col gap-2.5">
        {LATE_JOIN_OPTION_ORDER.map((policy) => {
          const option = LATE_JOIN_OPTIONS[policy]
          const active = value === policy
          return (
            <button
              key={policy}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`late-join-option-${policy}`}
              onClick={() => onChange(policy)}
              // Same selected state as the form's other option cards (design
              // system: 1.5px brand border is the selectable-card exception).
              className={`flex items-start gap-3 text-left rounded-xl border-[1.5px] px-4 py-3.5 transition-colors ${
                active ? 'border-brand-600 bg-neutral-50' : 'border-neutral-100 bg-white hover:border-neutral-400'
              }`}
            >
              <span
                aria-hidden="true"
                className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0 border ${
                  active ? 'bg-brand-600 border-brand-600 text-white' : 'bg-white border-neutral-400'
                }`}
              >
                {active && <Check size={11} strokeWidth={3} />}
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-neutral-900">{option.title}</span>
                <span className="block text-sm text-neutral-600 mt-0.5 leading-snug">{option.description}</span>
              </span>
            </button>
          )
        })}
      </div>
      <p className="text-xs text-neutral-600 mt-2">{LATE_JOIN_HELP}</p>
    </div>
  )
}
