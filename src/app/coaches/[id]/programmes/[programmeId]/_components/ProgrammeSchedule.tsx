'use client'

// P-00c-D1: State 2 — block_upfront enrolment for the public programme detail
// page. No session picker: the full schedule is shown (numbered, collapsible)
// purely for reassurance, with a single enrol CTA. Data is fetched server-side
// and passed in; this component owns only the collapse toggle.

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronDown, ChevronUp, Info } from 'lucide-react'
import type { LateJoinView, ScheduleRow } from './_data/programmeDetail'
import { displayParentTotalPence } from '@/lib/booking/commission-display'
import { LATE_JOIN_CLOSED_LABEL, PROGRAMME_ENDED_LABEL } from '@/constants/programmes'

const COLLAPSED_COUNT = 4

/** 2-dp format for the total — commission on top introduces pence (e.g. £246.40). */
function formatTotal(pence: number): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100)
}

interface ProgrammeScheduleProps {
  coachId: string
  programmeId: string
  schedule: ScheduleRow[]
  sessionCount: number
  blockTotalPence: number | null
  spanLabel: string | null
  scheduleLabel: string
  /** BUG-70: real platform rate from platform_config, fetched server-side. */
  commissionRate: number
  /**
   * BUG-PAST-PROGRAMME: false once the programme has ended. The schedule
   * still renders (read-only) but every enrol button is replaced by "This
   * programme has ended". Defaults to true.
   */
  enrolmentOpen?: boolean
  /**
   * LATE-JOIN-1: what a parent enrolling right now joins at and pays (the
   * same quote the enrolment API charges from). Once the programme has
   * started it drives the "you would join from session N of M" notice, the
   * price, and — when the coach's rule closes it — the closed message.
   * Null/undefined = whole programme at the block price, as before.
   */
  lateJoin?: LateJoinView | null
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count !== 1 ? 's' : ''}`
}

export function ProgrammeSchedule({
  coachId,
  programmeId,
  schedule,
  sessionCount,
  blockTotalPence,
  spanLabel,
  scheduleLabel,
  commissionRate,
  enrolmentOpen = true,
  lateJoin = null,
}: ProgrammeScheduleProps) {
  const router = useRouter()
  const [expanded, setExpanded] = useState(false)

  const collapsible = schedule.length > COLLAPSED_COUNT
  const visible = collapsible && !expanded ? schedule.slice(0, COLLAPSED_COUNT) : schedule

  // LATE-JOIN-1: the coach's rule can close a started programme, or price it
  // for the remaining sessions only. An ended programme is handled first.
  const lateJoinClosed = enrolmentOpen && lateJoin !== null && !lateJoin.open
  const canEnrol = enrolmentOpen && !lateJoinClosed
  const joinsLate = canEnrol && lateJoin !== null && lateJoin.started
  const proRated = joinsLate && lateJoin.proRated
  const showStarted = enrolmentOpen && lateJoin !== null && lateJoin.started

  // What is being bought: the remaining sessions (pro-rata) or the whole block.
  const coachAmountPence =
    canEnrol && lateJoin !== null && lateJoin.coachAmountPence !== null
      ? lateJoin.coachAmountPence
      : blockTotalPence
  const buyingLabel = proRated
    ? plural(lateJoin.remainingSessions, 'remaining session')
    : `Whole programme · ${plural(sessionCount, 'session')}`
  const ctaLabel = proRated
    ? `Enrol for ${plural(lateJoin.remainingSessions, 'remaining session')}`
    : 'Enrol for full programme'

  // Parent total = coach price + commission ON TOP (BR-01, display only).
  const parentTotalPence =
    coachAmountPence !== null ? displayParentTotalPence(coachAmountPence, commissionRate) : null

  function handleEnrol(): void {
    router.push(`/book/${coachId}/programmes/${programmeId}?block=true`)
  }

  return (
    <>
      {/* LATE-JOIN-1: tell the parent which session they join at and what the
          price covers BEFORE they reach the checkout. Placed above the
          schedule so the mobile fixed enrol bar can never cover it. */}
      {joinsLate && (
        <div
          role="status"
          data-testid="late-join-notice"
          className="mb-4 flex items-start gap-2.5 bg-brand-50 border border-brand-100 rounded-2xl px-4 py-3.5"
        >
          <Info className="w-[18px] h-[18px] text-brand-700 mt-0.5 flex-shrink-0" aria-hidden="true" />
          <div className="text-sm text-gray-900 leading-snug">
            <p className="font-semibold">This programme has already started.</p>
            <p className="mt-0.5">
              You would join from session {lateJoin.joinSessionNumber} of {lateJoin.totalSessions}
              {lateJoin.joinDateLabel ? ` (${lateJoin.joinDateLabel})` : ''}.{' '}
              {proRated
                ? `You pay for the ${plural(lateJoin.remainingSessions, 'remaining session')} only.`
                : 'The price is for the whole programme, including the sessions that have already taken place.'}
            </p>
          </div>
        </div>
      )}

      <section
        aria-labelledby="schedule-heading"
        data-testid="programme-schedule"
        className={canEnrol ? 'pb-28 lg:pb-0' : undefined}
      >
        <div className="flex items-baseline justify-between mb-1 px-0.5">
          <h2 id="schedule-heading" className="text-lg font-semibold text-gray-900 tracking-tight">
            Full programme
          </h2>
          {canEnrol && (
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 bg-brand-50 h-[22px] px-2.5 rounded-full">
              Enrol once
            </span>
          )}
        </div>
        <p className="text-sm text-gray-500 mb-4 px-0.5">
          {sessionCount} session{sessionCount !== 1 ? 's' : ''}
          {scheduleLabel !== 'Schedule TBC' ? ` · ${scheduleLabel.replace(/ · .*/, '')}` : ''}
          {spanLabel ? ` · ${spanLabel}` : ''}
        </p>

        <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
          {visible.map((row) => (
            <div
              key={row.number}
              className="flex items-center gap-3 px-3.5 py-2.5 border-b border-gray-200 last:border-b-0"
              data-testid="schedule-row"
            >
              {/* LATE-JOIN-1: sessions that have already started are muted. */}
              <span
                className={`w-[22px] h-[22px] rounded-full text-xs font-bold flex items-center justify-center flex-shrink-0 ${
                  showStarted && row.started ? 'bg-gray-100 text-gray-400' : 'bg-brand-50 text-brand-700'
                }`}
              >
                {row.number}
              </span>
              <span
                className={`flex-1 text-sm font-medium ${showStarted && row.started ? 'text-gray-400' : 'text-gray-900'}`}
              >
                {row.dateLabel}
              </span>
              <span className={`text-sm ${showStarted && row.started ? 'text-gray-400' : 'text-gray-500'}`}>
                {showStarted && row.started ? 'Started' : row.timeShort}
              </span>
            </div>
          ))}
          {collapsible && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              data-testid="toggle-schedule"
              className="w-full h-12 bg-white text-brand-600 text-sm font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-gray-50 transition-colors border-t border-gray-200"
            >
              {expanded ? 'Show fewer' : `Show all ${schedule.length} sessions`}
              {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          )}
        </div>
      </section>

      {/* BUG-PAST-PROGRAMME: no enrol button once the programme has ended. */}
      {!enrolmentOpen && (
        <div
          role="status"
          data-testid="programme-ended"
          className="mt-1.5 bg-gray-50 border border-gray-200 rounded-2xl px-5 py-[18px] text-base font-semibold text-gray-900"
        >
          {PROGRAMME_ENDED_LABEL}
        </div>
      )}

      {/* LATE-JOIN-1: the coach does not take new parents once it has started. */}
      {lateJoinClosed && (
        <div
          role="status"
          data-testid="late-join-closed"
          className="mt-1.5 bg-gray-50 border border-gray-200 rounded-2xl px-5 py-[18px] text-base font-semibold text-gray-900"
        >
          {LATE_JOIN_CLOSED_LABEL}
        </div>
      )}

      {/* ── Single enrol CTA — fixed bottom bar on mobile, card on desktop ── */}
      {canEnrol && (
        <>
          {/* Mobile */}
          <div className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white border-t border-gray-200 px-5 pt-3.5 pb-3 shadow-[0_-6px_20px_rgba(15,23,42,0.06)]">
            <div className="flex items-center justify-between mb-3">
              <span className="text-sm text-gray-600">
                {proRated ? buyingLabel : `${plural(sessionCount, 'session')} · whole programme`}
              </span>
              <div className="text-right">
                <div className="text-xs font-semibold uppercase tracking-wider text-gray-500">Total</div>
                <div className="text-xl font-bold text-gray-900 tracking-tight tabular-nums leading-tight">
                  {parentTotalPence !== null ? formatTotal(parentTotalPence) : '—'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleEnrol}
              disabled={parentTotalPence === null}
              data-testid="enrol-cta"
              className="w-full h-[52px] rounded-[10px] bg-brand-600 text-white text-base font-semibold transition-colors hover:bg-brand-700 active:scale-[0.99] disabled:bg-gray-200 disabled:text-gray-500 disabled:active:scale-100"
            >
              {parentTotalPence !== null ? `${ctaLabel} — ${formatTotal(parentTotalPence)}` : ctaLabel}
            </button>
          </div>

          {/* Desktop */}
          {/* LATE-JOIN-1: the pro-rata button label is longer, so that state
              lets the row wrap instead of squeezing the description. */}
          <div
            className={`hidden lg:flex items-center gap-x-5 gap-y-3 mt-1.5 bg-white border border-gray-200 rounded-2xl shadow-[0_4px_16px_rgba(0,0,0,0.08)] px-5 py-[18px] ${
              proRated ? 'flex-wrap' : ''
            }`}
          >
            <div className={proRated ? 'min-w-[240px] flex-1' : undefined}>
              <div className="text-base font-semibold text-gray-900">
                {buyingLabel}
              </div>
              <div className="text-sm text-gray-500 mt-0.5">
                {proRated
                  ? 'One payment secures every remaining session.'
                  : 'One payment secures every session.'}
              </div>
            </div>
            <div className="flex items-baseline gap-2 ml-auto">
              <span className="text-xs font-semibold uppercase tracking-wider text-gray-500">Total</span>
              <span className="text-2xl font-bold text-gray-900 tracking-tight tabular-nums">
                {parentTotalPence !== null ? formatTotal(parentTotalPence) : '—'}
              </span>
            </div>
            <button
              type="button"
              onClick={handleEnrol}
              disabled={parentTotalPence === null}
              data-testid="enrol-cta-desktop"
              className="h-[54px] px-7 rounded-[10px] bg-brand-600 text-white text-base font-semibold whitespace-nowrap transition-colors hover:bg-brand-700 active:scale-[0.99] disabled:bg-gray-200 disabled:text-gray-500 disabled:active:scale-100"
            >
              {parentTotalPence !== null ? `${ctaLabel} — ${formatTotal(parentTotalPence)}` : ctaLabel}
            </button>
          </div>
        </>
      )}
    </>
  )
}
