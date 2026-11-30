// LATE-JOIN-1 — enrolmentSessionsSummary: the one line describing what an
// enrolment buys, shared by the checkout summary and the confirmation email.
import { enrolmentSessionsSummary } from '@/lib/programmes/late-join-summary'

describe('enrolmentSessionsSummary', () => {
  describe('per-session enrolments', () => {
    it('pluralises more than one session', () => {
      expect(enrolmentSessionsSummary({ paymentModel: 'per_session', sessionsPaidFor: 3 })).toBe('3 sessions')
    })

    it('uses the singular for one session', () => {
      expect(enrolmentSessionsSummary({ paymentModel: 'per_session', sessionsPaidFor: 1 })).toBe('1 session')
    })

    it('treats a null session count as 0 sessions', () => {
      expect(enrolmentSessionsSummary({ paymentModel: 'per_session', sessionsPaidFor: null })).toBe('0 sessions')
    })

    it('ignores late-join fields for per-session', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'per_session',
          sessionsPaidFor: 2,
          joinedAtSessionNumber: 4,
          lateJoinPolicy: 'pro_rata',
        }),
      ).toBe('2 sessions')
    })
  })

  describe('block enrolments', () => {
    it('describes a block joined from the start as the whole programme', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 6,
          joinedAtSessionNumber: 1,
          lateJoinPolicy: 'full_price',
        }),
      ).toBe('Whole programme · 6 sessions')
    })

    it('adds the join point for a late joiner at full price', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 6,
          joinedAtSessionNumber: 3,
          lateJoinPolicy: 'full_price',
        }),
      ).toBe('Whole programme · 6 sessions · joining from session 3')
    })

    it('describes a pro-rata late joiner by remaining sessions', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 4,
          joinedAtSessionNumber: 3,
          lateJoinPolicy: 'pro_rata',
        }),
      ).toBe('4 remaining sessions · joining from session 3')
    })

    it('uses the singular for one remaining session', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 1,
          joinedAtSessionNumber: 6,
          lateJoinPolicy: 'pro_rata',
        }),
      ).toBe('1 remaining session · joining from session 6')
    })

    it('treats a missing joinedAtSessionNumber as joining from the start', () => {
      expect(enrolmentSessionsSummary({ paymentModel: 'block', sessionsPaidFor: 6 })).toBe(
        'Whole programme · 6 sessions',
      )
    })

    it('treats a null joinedAtSessionNumber and null policy as joining from the start', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 6,
          joinedAtSessionNumber: null,
          lateJoinPolicy: null,
        }),
      ).toBe('Whole programme · 6 sessions')
    })

    it('uses whole-programme wording for a pro-rata snapshot joined at session 1', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 6,
          joinedAtSessionNumber: 1,
          lateJoinPolicy: 'pro_rata',
        }),
      ).toBe('Whole programme · 6 sessions')
    })

    it('treats a null policy on a late join as full price wording', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 6,
          joinedAtSessionNumber: 2,
          lateJoinPolicy: null,
        }),
      ).toBe('Whole programme · 6 sessions · joining from session 2')
    })

    it('omits the session count for a block with null sessionsPaidFor', () => {
      expect(enrolmentSessionsSummary({ paymentModel: 'block', sessionsPaidFor: null })).toBe('Whole programme')
    })

    it('omits the session count for a block with 0 sessionsPaidFor', () => {
      expect(enrolmentSessionsSummary({ paymentModel: 'block', sessionsPaidFor: 0 })).toBe('Whole programme')
    })

    it('falls back to whole-programme wording for pro-rata with 0 sessions paid', () => {
      expect(
        enrolmentSessionsSummary({
          paymentModel: 'block',
          sessionsPaidFor: 0,
          joinedAtSessionNumber: 3,
          lateJoinPolicy: 'pro_rata',
        }),
      ).toBe('Whole programme · joining from session 3')
    })
  })
})
