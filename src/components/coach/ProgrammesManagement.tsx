'use client'
import React, { useState, useEffect, useCallback } from 'react'
import { parseLateJoinPolicy, type LateJoinPolicy } from '@/lib/programmes/late-join'
import { LATE_JOIN_OPTIONS } from '@/constants/programmes'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Calendar, Clock, Info, MapPin, Plus, BookOpen, Image as ImageIcon } from 'lucide-react'
import { ShareCardModal } from './ShareCardModal'
import {
  PAID_ENROLMENTS_CONFIRM_REQUIRED,
  PROGRAMME_CANCEL_WARNING,
  PROGRAMME_CANCELLED_REMINDER,
} from '@/constants/programme-refunds'

type Tab = 'Active' | 'Draft' | 'Cancelled'

// STAGE1-CANCEL-OFFLINE-2: 'Cancelled' is a read-only record — a cancelled
// programme is terminal (the API rejects every update) and must never be
// offered the draft actions (Publish / Edit / Delete).
type ProgrammeStatus = 'Active' | 'Full' | 'Draft' | 'Cancelled'

// CD-08: API response types
interface ProgrammeResponse {
  id: string
  sport_id: string
  sport_name: string
  title: string
  description: string | null
  schedule_type: string
  day_of_week: number | null
  day_name: string | null
  days_of_week: number[] | null
  start_time: string | null
  duration_minutes: number
  max_spots: number
  current_spots: number
  spots_remaining: number
  payment_type: string
  price_per_session_pence: number
  block_price_pence: number | null
  block_session_count: number | null
  /** LATE-JOIN-1 */
  late_join_policy?: string
  currency: string
  status: string
  created_at: string
  venue_name: string | null
  venue_address: string | null
  min_participants: number | null
  cancellation_window_hours: number
  image_url: string | null
  /** CF-PROG-AGE-GROUP: target age groups */
  age_groups: string[]
  /** CF-PROG-START-DATE: list endpoint exposes starts_at. Used by ShareCard. */
  starts_at: string | null
  /** BUG-23: camp programmes render real per-day slot blocks in the modal. */
  camp_mode: boolean
}

// UI Programme type
interface Programme {
  id: string
  name: string
  schedule: string
  spotsFilled: number
  spotsTotal: number
  price: string
  status: ProgrammeStatus
  // Extended fields for detail modal
  description: string | null
  venue_name: string | null
  venue_address: string | null
  payment_type: string
  cancellation_window_hours: number
  schedule_type: string
  days_of_week: number[]
  sport_name: string
  start_time: string | null
  duration_minutes: number
  block_price_pence: number | null
  block_session_count: number | null
  /** LATE-JOIN-1: the coach's late-join rule (shown for block programmes). */
  late_join_policy: LateJoinPolicy
  /** CF-PROGRAMMES-IMAGE-PICKER: forward-compatible. Card UI not yet rendering
   *  this — tracked as OPP-PROGRAMMES-CARD-IMAGE-HEADER. Used today only by
   *  the dashboard GroupCard and the EditProgramme picker on load. */
  image_url: string | null
  /** CF-PROG-AGE-GROUP: rendered as chip row on list card + section in modal. */
  age_groups: string[]
  /** CF-PROG-SHARE-CARD: first session anchor for the share preview. */
  starts_at: string | null
  /** BUG-23: camp programmes render real per-day slot blocks in the modal. */
  camp_mode: boolean
}

// Module-level helper used by both main component and modal
function calculateEndTime(startTime: string, durationMinutes: number): string {
  const [hours, minutes] = startTime.split(':').map(Number)
  const totalMinutes = hours * 60 + minutes + durationMinutes
  const endHours = Math.floor(totalMinutes / 60) % 24
  const endMinutes = totalMinutes % 60
  return `${String(endHours).padStart(2, '0')}:${String(endMinutes).padStart(2, '0')}`
}

// UI-PROG-GRID: format starts_at (YYYY-MM-DD) → "Starting Sat 7 Jun 2026". Returns '' for null/invalid.
function formatStartingDate(yyyymmdd: string | null): string {
  if (!yyyymmdd) return ''
  const d = new Date(`${yyyymmdd}T00:00:00`)
  if (Number.isNaN(d.getTime())) return ''
  const formatted = d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
  return `Starting ${formatted}`
}

// UI-PROG-GRID: status pill — light bg + dark text per design system.
function getStatusPillClass(status: ProgrammeStatus): string {
  if (status === 'Active') return 'bg-green-100 text-green-800'
  if (status === 'Full') return 'bg-amber-100 text-amber-800'
  if (status === 'Cancelled') return 'bg-red-100 text-red-800'
  return 'bg-neutral-100 text-neutral-600'
}

// UI-PROG-GRID: capacity bar — green at 100%, amber ≥90%, brand below.
function getFillBarClass(fillPercentage: number): string {
  if (fillPercentage >= 100) return 'bg-green-700'
  if (fillPercentage >= 90) return 'bg-amber-700'
  return 'bg-brand-600'
}

// PERF-PROGRAMMES-LOAD: 30s TTL sessionStorage cache for the programmes list.
// API GET already does a single sports join (no N+1), so the perf gain here
// is from skipping the round-trip on revisits, not from query work. Mirrors
// the stripe-status-cache pattern (TTL gate + corrupt-entry guard +
// write-fail no-op). Explicitly invalidated before refetch on every mutation
// (publish / cancel / delete) so the cache never serves a stale list.
const PROGRAMMES_CACHE_KEY = 'crikly:programmes'
const PROGRAMMES_TTL_MS = 30 * 1000

interface ProgrammesCacheEntry {
  value: ProgrammeResponse[]
  storedAt: number
}

function readProgrammesCache(): ProgrammeResponse[] | null {
  try {
    const raw = sessionStorage.getItem(PROGRAMMES_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ProgrammesCacheEntry
    if (!Number.isFinite(parsed.storedAt)) return null
    if (Date.now() - parsed.storedAt > PROGRAMMES_TTL_MS) return null
    return parsed.value
  } catch {
    return null
  }
}

function writeProgrammesCache(value: ProgrammeResponse[]): void {
  try {
    const entry: ProgrammesCacheEntry = { value, storedAt: Date.now() }
    sessionStorage.setItem(PROGRAMMES_CACHE_KEY, JSON.stringify(entry))
  } catch {
    // non-critical
  }
}

function clearProgrammesCache(): void {
  try {
    sessionStorage.removeItem(PROGRAMMES_CACHE_KEY)
  } catch {
    // non-critical
  }
}

export function ProgrammesManagement() {
  const router = useRouter()
  const [activeTab, setActiveTab] = useState<Tab>('Active')

  // CD-08: Real data state
  const [programmes, setProgrammes] = useState<Programme[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  const [cancelConfirmId, setCancelConfirmId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null)
  // STAGE1-CANCEL-OFFLINE (T-21): set when the API refuses a cancel because
  // parents have paid — the card then shows the direct-refund warning and the
  // coach must confirm before the cancel is re-sent.
  const [refundWarning, setRefundWarning] = useState<{ id: string; paidCount: number } | null>(null)
  const [detailProgramme, setDetailProgramme] = useState<Programme | null>(null)
  // CF-PROG-SHARE-CARD: opens ShareCardModal for the selected programme.
  const [shareProgramme, setShareProgramme] = useState<Programme | null>(null)
  // Stable onClose ref so ShareCardModal's keydown effect doesn't re-register
  // on every parent render.
  const handleShareClose = useCallback(() => setShareProgramme(null), [])

  // CD-08: Fetch programmes — useCallback so action handlers can call it.
  // PERF-PROGRAMMES-LOAD: cache-first read, fetch on miss, write back.
  const transformProgrammes = useCallback((rawProgrammes: ProgrammeResponse[]): Programme[] => {
    return rawProgrammes.map((prog: ProgrammeResponse) => {
        const daysArr = Array.isArray(prog.days_of_week) && prog.days_of_week.length > 0
          ? prog.days_of_week
          : prog.day_of_week !== null
            ? [prog.day_of_week]
            : []
        const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
        const dayLabel = daysArr.length > 0
          ? daysArr.map(d => DAY_NAMES[d]?.substring(0, 3) ?? '').join('/')
          : 'Day'
        const startTime = prog.start_time ? prog.start_time.substring(0, 5) : '00:00'
        const endTime = calculateEndTime(startTime, prog.duration_minutes)
        const schedule = `Every ${dayLabel} · ${startTime} – ${endTime}`

        let price = ''
        if (prog.payment_type === 'per_session') {
          price = `£${(prog.price_per_session_pence / 100).toFixed(0)} per session`
        } else if (prog.payment_type === 'block_upfront' && prog.block_price_pence && prog.block_session_count) {
          price = `£${(prog.block_price_pence / 100).toFixed(0)} for ${prog.block_session_count} sessions`
        }

        // STAGE1-CANCEL-OFFLINE-2: 'cancelled' maps to its own status. It used
        // to fall through to 'Draft', which listed a cancelled programme under
        // the Draft tab with Publish / Edit / Delete buttons. Any other status
        // keeps the previous fallback (unchanged behaviour).
        let status: ProgrammeStatus = 'Draft'
        if (prog.status === 'active') {
          status = prog.current_spots >= prog.max_spots ? 'Full' : 'Active'
        } else if (prog.status === 'cancelled') {
          status = 'Cancelled'
        }

        return {
          id: prog.id,
          name: prog.title,
          schedule,
          spotsFilled: prog.current_spots,
          spotsTotal: prog.max_spots,
          price,
          status,
          description: prog.description,
          venue_name: prog.venue_name,
          venue_address: prog.venue_address,
          payment_type: prog.payment_type,
          cancellation_window_hours: prog.cancellation_window_hours,
          schedule_type: prog.schedule_type,
          days_of_week: daysArr,
          sport_name: prog.sport_name,
          start_time: prog.start_time,
          duration_minutes: prog.duration_minutes,
          block_price_pence: prog.block_price_pence,
          block_session_count: prog.block_session_count,
          late_join_policy: parseLateJoinPolicy(prog.late_join_policy),
          image_url: prog.image_url ?? null,
          age_groups: Array.isArray(prog.age_groups) ? prog.age_groups : [],
          starts_at: prog.starts_at ?? null,
          camp_mode: prog.camp_mode === true,
        }
      })
  }, [])

  const fetchProgrammes = useCallback(async () => {
    // Cache hit → skip the round-trip and the loading spinner. Cache is
    // invalidated by each mutation handler before refetch, so a hit always
    // reflects pre-mutation state (or within the 30s TTL on first load).
    const cached = readProgrammesCache()
    if (cached) {
      setProgrammes(transformProgrammes(cached))
      setLoading(false)
      setError(null)
      return
    }

    try {
      setLoading(true)
      setError(null)

      const response = await fetch('/api/coaches/programmes')
      if (!response.ok) {
        throw new Error('Failed to fetch programmes')
      }

      const data = await response.json()
      const raw = (data.programmes ?? []) as ProgrammeResponse[]
      writeProgrammesCache(raw)
      setProgrammes(transformProgrammes(raw))
    } catch (err) {
      console.error('Failed to fetch programmes:', err)
      setError('Failed to load programmes. Please try again.')
    } finally {
      setLoading(false)
    }
  }, [transformProgrammes])

  useEffect(() => {
    fetchProgrammes()
  }, [fetchProgrammes])

  // Fix-68: Publish a draft programme
  async function handlePublish(programmeId: string) {
    if (actionLoading) return
    setActionError(null)
    setActionLoading(programmeId)
    try {
      const res = await fetch(`/api/coaches/programmes/${programmeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      })
      if (!res.ok) {
        const data = await res.json()
        setActionError({ id: programmeId, message: data.error || 'Failed to publish programme' })
        return
      }
      clearProgrammesCache()
      await fetchProgrammes()
    } catch {
      setActionError({ id: programmeId, message: 'Something went wrong. Please try again.' })
    } finally {
      setActionLoading(null)
    }
  }

  // Clears the refund warning only if it belongs to this programme, so an
  // action on one card can never dismiss a warning open on another.
  function clearRefundWarning(programmeId: string) {
    setRefundWarning((w) => (w?.id === programmeId ? null : w))
  }

  // CF-05b: Cancel an active/full programme.
  // STAGE1-CANCEL-OFFLINE (T-21): the first call never carries the flag. If
  // parents have paid, the API answers 409 PAID_ENROLMENTS_CONFIRM_REQUIRED
  // and changes nothing; the card then shows the direct-refund warning, and
  // only its confirm button re-sends with confirm_direct_refunds: true.
  async function handleCancelProgramme(programmeId: string, confirmDirectRefunds = false) {
    if (actionLoading) return
    setActionError(null)
    setActionLoading(programmeId)
    try {
      const res = await fetch(`/api/coaches/programmes/${programmeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          confirmDirectRefunds
            ? { status: 'cancelled', confirm_direct_refunds: true }
            : { status: 'cancelled' },
        ),
      })
      if (!res.ok) {
        const data = (await res.json()) as {
          error?: string
          message?: string
          code?: string
          paid_enrolment_count?: number
        }
        if (
          res.status === 409 &&
          data.code === PAID_ENROLMENTS_CONFIRM_REQUIRED &&
          typeof data.paid_enrolment_count === 'number'
        ) {
          setRefundWarning({ id: programmeId, paidCount: data.paid_enrolment_count })
          return
        }
        clearRefundWarning(programmeId)
        setActionError({ id: programmeId, message: data.message || data.error || 'Failed to cancel programme' })
        return
      }
      clearRefundWarning(programmeId)
      clearProgrammesCache()
      await fetchProgrammes()
    } catch {
      clearRefundWarning(programmeId)
      setActionError({ id: programmeId, message: 'Something went wrong. Please try again.' })
    } finally {
      setActionLoading(null)
      setCancelConfirmId(null)
    }
  }

  // Fix-69-1: Delete a draft programme (called after inline confirmation)
  async function handleDelete(programmeId: string) {
    if (actionLoading) return
    setActionError(null)
    setActionLoading(programmeId)
    try {
      const res = await fetch(`/api/coaches/programmes/${programmeId}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json()
        setActionError({ id: programmeId, message: data.error || 'Failed to delete programme' })
        return
      }
      clearProgrammesCache()
      await fetchProgrammes()
    } catch {
      setActionError({ id: programmeId, message: 'Something went wrong. Please try again.' })
    } finally {
      setActionLoading(null)
      setDeleteConfirmId(null)
    }
  }

  // CD-08: Filter programmes by tab
  const activeProgrammes = programmes.filter(p => p.status === 'Active' || p.status === 'Full')
  const draftProgrammes = programmes.filter(p => p.status === 'Draft')
  // STAGE1-CANCEL-OFFLINE-2: read-only record of cancelled programmes. The tab
  // only appears once the coach has cancelled something.
  const cancelledProgrammes = programmes.filter(p => p.status === 'Cancelled')
  const programmesByTab: Record<Tab, Programme[]> = {
    Active: activeProgrammes,
    Draft: draftProgrammes,
    Cancelled: cancelledProgrammes,
  }
  const visibleTabs: Tab[] = cancelledProgrammes.length > 0 ? ['Active', 'Draft', 'Cancelled'] : ['Active', 'Draft']
  const currentProgrammes = programmesByTab[activeTab]

  // CF-D05 CHANGE 1: Calculate subtitle stats
  const activeCount = activeProgrammes.filter(p => p.status === 'Active').length
  const fullCount = activeProgrammes.filter(p => p.status === 'Full').length
  const leastFullProgramme = activeProgrammes
    .filter(p => p.status === 'Active')
    .sort((a, b) => (a.spotsFilled / a.spotsTotal) - (b.spotsFilled / b.spotsTotal))[0]
  const spotsRemaining = leastFullProgramme ? leastFullProgramme.spotsTotal - leastFullProgramme.spotsFilled : 0

  return (
    <div className="min-h-screen">
      <div className="w-full max-w-2xl mx-auto min-h-screen relative flex flex-col pb-12">
        <div className="px-5 pt-8 pb-2 bg-white sticky top-0 z-10">
          <div className="flex items-center justify-between mb-2">
            <h1 className="text-[28px] font-bold text-gray-900 tracking-tight">Programmes</h1>
            <button onClick={() => router.push('/coach/programmes/create')} className="bg-brand-600 hover:bg-brand-700 text-white px-3.5 py-2 rounded-full text-[13px] font-bold flex items-center gap-1.5 transition-colors shadow-sm"><Plus size={16} />New Programme</button>
          </div>
          {/* CF-D05 CHANGE 1: State-aware subtitle */}
          <p className="text-[13px] text-gray-500 mt-1 mb-4">
            {activeCount} active · {fullCount} full{spotsRemaining > 0 && leastFullProgramme ? ` · ${spotsRemaining} spots available in ${leastFullProgramme.name}` : ''}
          </p>
          <div className="flex items-center gap-[22px] border-b border-gray-100">
            {visibleTabs.map((tab) => {
              const count = programmesByTab[tab].length
              const isActive = activeTab === tab
              return (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`pb-3 text-[15px] transition-colors relative whitespace-nowrap inline-flex items-center ${
                    isActive
                      ? 'text-neutral-900 font-bold'
                      : 'text-neutral-500 font-medium hover:text-neutral-700'
                  }`}
                >
                  {tab}
                  {count > 0 && (
                    <span
                      className={`ml-1.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full text-[11px] font-semibold ${
                        isActive ? 'bg-brand-50 text-brand-600' : 'bg-neutral-100 text-neutral-600'
                      }`}
                    >
                      {count}
                    </span>
                  )}
                  {isActive && (
                    <span className="absolute -bottom-px left-0 right-0 h-[2px] bg-brand-600 rounded-t-sm" />
                  )}
                </button>
              )
            })}
          </div>
        </div>
        <div className="flex-1">
          {/* CD-08: Loading state */}
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center">
              <div className="w-8 h-8 border-3 border-gray-200 border-t-brand-600 rounded-full animate-spin mb-3" />
              <p className="text-[14px] text-gray-500">Loading programmes...</p>
            </div>
          ) : error ? (
            // CD-08: Error state
            <div className="py-16 flex flex-col items-center justify-center text-center px-4">
              <div className="w-16 h-16 bg-red-50 text-red-600 rounded-full flex items-center justify-center mb-4">
                <span className="text-2xl">⚠</span>
              </div>
              <h3 className="text-[18px] font-bold text-gray-900 mb-2">Failed to load programmes</h3>
              <p className="text-[14px] text-gray-500 mb-6">{error}</p>
              <button
                onClick={() => fetchProgrammes()}
                className="bg-brand-600 hover:bg-brand-700 text-white px-6 py-3 rounded-xl text-[15px] font-bold transition-colors"
              >
                Try Again
              </button>
            </div>
          ) : currentProgrammes.length === 0 ? (
            <div className="py-16 flex flex-col items-center justify-center text-center px-4">
              <div className="w-16 h-16 bg-brand-50 text-brand-600 rounded-full flex items-center justify-center mb-4"><BookOpen size={28} /></div>
              <h3 className="text-[18px] font-bold text-gray-900 mb-2">No programmes yet</h3>
              <p className="text-[14px] text-gray-500 font-medium mb-6 max-w-[260px] leading-relaxed">Create your first programme to start accepting group bookings</p>
              <button onClick={() => router.push('/coach/programmes/create')} className="bg-brand-600 hover:bg-brand-700 text-white px-6 py-3 rounded-xl text-[15px] font-bold flex items-center gap-2 transition-colors shadow-sm w-full max-w-[200px] justify-center"><Plus size={18} />Create Programme</button>
            </div>
          ) : (
            <>
            {/* STAGE1-CANCEL-OFFLINE-2 (T-21): approved reminder above the
                read-only Cancelled list. Wording lives in constants/programme-refunds. */}
            {activeTab === 'Cancelled' && (
              <div
                data-testid="cancelled-programmes-reminder"
                className="mx-4 mt-4 flex items-start gap-2 rounded-lg bg-neutral-50 p-3"
              >
                <Info size={16} aria-hidden="true" className="mt-0.5 flex-shrink-0 text-neutral-500" />
                <p className="text-[13px] leading-[1.5] text-neutral-600">{PROGRAMME_CANCELLED_REMINDER}</p>
              </div>
            )}
            {/* UI-PROG-GRID: 2-column grid (mobile + desktop). Used for every tab. */}
            <div className="grid grid-cols-2 gap-3 p-4">
              {currentProgrammes.map((programme) => {
                const fillPercentage = (programme.spotsFilled / programme.spotsTotal) * 100
                const fillWidth = Math.min(100, Math.max(0, fillPercentage))
                const startingLabel = formatStartingDate(programme.starts_at)
                const isDraft = programme.status === 'Draft'
                const isFull = programme.status === 'Full'
                const isCancelled = programme.status === 'Cancelled'

                // Pill style presets — kept inline so closures over handlers stay readable.
                const PILL = 'flex-1 min-w-0 h-7 rounded-lg text-[11px] font-semibold transition-all disabled:opacity-60 disabled:cursor-not-allowed inline-flex items-center justify-center px-1'
                const pillNeutral = `${PILL} bg-neutral-50 text-neutral-700 hover:bg-white hover:shadow-[inset_0_0_0_1px_#CBD5E1]`
                const pillBrand = `${PILL} bg-brand-50 text-brand-600 hover:bg-white hover:shadow-[inset_0_0_0_1px_#BFE0F4]`
                const pillPrimary = `${PILL} bg-brand-600 text-white hover:bg-brand-700`
                const pillDangerGhost = `${PILL} bg-red-50 text-red-600 hover:bg-red-100`
                const pillDangerSolid = `${PILL} bg-red-600 text-white hover:bg-red-700`
                const pillDisabledSolid = `${PILL} bg-brand-600 text-white opacity-50 cursor-not-allowed`

                return (
                  <div
                    key={programme.id}
                    onClick={() => setDetailProgramme(programme)}
                    // STAGE1-CANCEL-OFFLINE: while the refund warning is open the
                    // card spans both columns on phones, so the warning and its
                    // buttons stay readable instead of wrapping in a half-width card.
                    className={`bg-white rounded-2xl overflow-hidden cursor-pointer flex flex-col h-full shadow-[0_1px_3px_rgba(15,23,42,0.06),0_4px_12px_-4px_rgba(15,23,42,0.06)] transition-all duration-200 ease-out hover:scale-[1.015] hover:-translate-y-0.5 hover:shadow-lg ${refundWarning?.id === programme.id ? 'col-span-2 sm:col-span-1' : ''}`}
                  >
                    {/* 1. Cover */}
                    <div className="relative h-[120px] overflow-hidden bg-neutral-100">
                      {programme.image_url ? (
                        <img
                          src={programme.image_url}
                          alt={programme.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-brand-600 to-[#004A80]">
                          <ImageIcon size={40} className="text-white/40" />
                        </div>
                      )}
                      <span
                        className={`absolute top-2.5 left-2.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider backdrop-blur-sm ${getStatusPillClass(programme.status)}`}
                      >
                        {programme.status}
                      </span>
                    </div>

                    {/* 2. Content area */}
                    <div className="p-3 flex flex-col gap-1.5 flex-1">
                      {/* Title + sport pill */}
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="flex-1 min-w-0 truncate text-[15px] font-bold text-neutral-900 tracking-tight leading-tight">
                          {programme.name}
                        </span>
                        <span className="shrink-0 bg-brand-50 text-brand-600 text-[10px] font-bold px-[7px] py-0.5 rounded-full tracking-wide">
                          {programme.sport_name}
                        </span>
                      </div>

                      {/* Age group chips (max 2 + overflow) */}
                      {programme.age_groups.length > 0 && (
                        <div className="flex items-center gap-1 flex-nowrap overflow-hidden">
                          {programme.age_groups.slice(0, 2).map((g) => (
                            <span
                              key={g}
                              className="whitespace-nowrap bg-neutral-100 text-neutral-600 text-[10px] font-semibold px-[7px] py-[3px] rounded-full"
                            >
                              {g}
                            </span>
                          ))}
                          {programme.age_groups.length > 2 && (
                            <span className="text-neutral-400 text-[10px] font-semibold pl-0.5">
                              +{programme.age_groups.length - 2}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Schedule */}
                      <div className="flex items-center gap-1.5 text-[12px] font-medium text-neutral-600 min-w-0">
                        <Calendar size={12} className="shrink-0 text-neutral-400" />
                        <span className="truncate flex-1 min-w-0">{programme.schedule}</span>
                      </div>

                      {/* Starting date (skip if null/invalid) */}
                      {startingLabel && (
                        <div className="flex items-center gap-1.5 text-[12px] text-neutral-500 min-w-0">
                          <Clock size={12} className="shrink-0 text-neutral-400" />
                          <span className="truncate flex-1 min-w-0">{startingLabel}</span>
                        </div>
                      )}

                      {/* Venue (skip if null) */}
                      {programme.venue_name && (
                        <div className="flex items-center gap-1.5 text-[12px] text-neutral-500 min-w-0">
                          <MapPin size={12} className="shrink-0 text-neutral-400" />
                          <span className="truncate flex-1 min-w-0">{programme.venue_name}</span>
                        </div>
                      )}

                      <div className="flex-1" aria-hidden="true" />
                      <hr className="border-0 border-t border-neutral-100 my-2" />

                      {/* Price + spots */}
                      <div className="flex items-baseline justify-between">
                        <span className="text-[13px] font-bold text-neutral-900">{programme.price}</span>
                        <span className="text-[12px] text-neutral-500 font-medium">
                          {programme.spotsFilled} of {programme.spotsTotal}
                        </span>
                      </div>

                      {/* Fill bar — colour-coded: brand <90% / amber ≥90% / green 100%. */}
                      <div className="w-full h-1 bg-neutral-100 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${getFillBarClass(fillPercentage)}`}
                          style={{ width: `${fillWidth}%` }}
                        />
                      </div>
                    </div>

                    {/* Inline action error — preserved from CF-D05 */}
                    {actionError?.id === programme.id && (
                      <p className="px-3 pb-2 text-[11px] text-red-500 leading-snug">{actionError.message}</p>
                    )}

                    {/* STAGE1-CANCEL-OFFLINE (T-21): direct-refund warning. Shown
                        inline on the affected card only (no browser dialog) when
                        the API reports paid enrolments. Wording is approved copy
                        from constants/programme-refunds. */}
                    {refundWarning?.id === programme.id && (
                      <div
                        role="alert"
                        data-testid="programme-refund-warning"
                        onClick={(e) => e.stopPropagation()}
                        className="mx-3 mb-2 cursor-default rounded-lg bg-amber-50 p-3"
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 flex-shrink-0 text-warning" />
                          <div className="min-w-0">
                            <p className="text-[13px] font-semibold leading-snug text-neutral-900">
                              {PROGRAMME_CANCEL_WARNING.title}
                            </p>
                            <p className="mt-1 text-[12px] leading-[1.5] text-neutral-600">
                              {PROGRAMME_CANCEL_WARNING.paidPlaces(refundWarning.paidCount)}{' '}
                              {PROGRAMME_CANCEL_WARNING.duty}
                            </p>
                            <p className="mt-1 text-[12px] leading-[1.5] text-neutral-600">
                              {PROGRAMME_CANCEL_WARNING.emails}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 3. Action row — preserves every current handler + disabled state */}
                    <div className={`p-3 pt-0 flex gap-1.5 ${refundWarning?.id === programme.id ? 'flex-col' : ''}`}>
                      {isCancelled ? (
                        // STAGE1-CANCEL-OFFLINE-2: read-only record. The roster
                        // (who was enrolled) is the only action — no Publish,
                        // Edit, Delete, Share or Cancel.
                        <button
                          key="cancelled-view-roster"
                          data-testid="cancelled-view-roster"
                          onClick={(e) => {
                            e.stopPropagation()
                            router.push(`/coach/programmes/${programme.id}/roster`)
                          }}
                          className={pillNeutral}
                        >
                          View roster
                        </button>
                      ) : refundWarning?.id === programme.id ? (
                        <>
                          {/* Keyed so React mounts fresh buttons: without keys it
                              reuses the previous two pills and their colours
                              visibly cross-fade the wrong way round. */}
                          <button
                            key="refund-warning-confirm"
                            data-testid="refund-warning-confirm"
                            disabled={actionLoading === programme.id}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleCancelProgramme(programme.id, true)
                            }}
                            className={`${pillDangerSolid} flex-none w-full`}
                          >
                            {actionLoading === programme.id
                              ? PROGRAMME_CANCEL_WARNING.confirming
                              : PROGRAMME_CANCEL_WARNING.confirm}
                          </button>
                          <button
                            key="refund-warning-keep"
                            // The button that opened the warning has just
                            // unmounted; move keyboard focus to the safe choice
                            // so it is not dropped to the page body.
                            autoFocus
                            data-testid="refund-warning-keep"
                            disabled={actionLoading === programme.id}
                            onClick={(e) => {
                              e.stopPropagation()
                              setRefundWarning(null)
                            }}
                            className={`${pillNeutral} flex-none w-full`}
                          >
                            {PROGRAMME_CANCEL_WARNING.keep}
                          </button>
                        </>
                      ) : isDraft ? (
                        deleteConfirmId === programme.id ? (
                          <>
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                setDeleteConfirmId(null)
                              }}
                              className={pillNeutral}
                            >
                              Cancel
                            </button>
                            <button
                              disabled={actionLoading === programme.id}
                              onClick={(e) => {
                                e.stopPropagation()
                                handleDelete(programme.id)
                              }}
                              className={pillDangerSolid}
                            >
                              {actionLoading === programme.id ? 'Deleting…' : 'Confirm delete'}
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              disabled={actionLoading === programme.id}
                              onClick={(e) => {
                                e.stopPropagation()
                                handlePublish(programme.id)
                              }}
                              className={pillPrimary}
                            >
                              {actionLoading === programme.id ? 'Publishing…' : 'Publish'}
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                router.push(`/coach/programmes/${programme.id}/edit`)
                              }}
                              className={pillNeutral}
                            >
                              Edit
                            </button>
                            <button
                              disabled={!!actionLoading}
                              onClick={(e) => {
                                e.stopPropagation()
                                setDeleteConfirmId(programme.id)
                              }}
                              className={pillDangerGhost}
                            >
                              Delete
                            </button>
                          </>
                        )
                      ) : isFull ? (
                        <>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              router.push(`/coach/programmes/${programme.id}/edit`)
                            }}
                            className={pillNeutral}
                          >
                            Edit
                          </button>
                          <button
                            // AF-H-12: dead button — disabled until CF-D05 wires the action
                            disabled
                            aria-disabled="true"
                            title="New cohort coming soon"
                            onClick={(e) => e.stopPropagation()}
                            className={pillDisabledSolid}
                          >
                            New cohort ↗
                          </button>
                          {/* CF-PROG-SHARE-CARD: Share works on Full programmes too (waitlist push) */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              setShareProgramme(programme)
                            }}
                            className={pillBrand}
                          >
                            Share
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              router.push(`/coach/programmes/${programme.id}/roster`)
                            }}
                            className={pillNeutral}
                          >
                            Manage →
                          </button>
                        </>
                      ) : cancelConfirmId === programme.id ? (
                        <>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              setCancelConfirmId(null)
                            }}
                            className={pillNeutral}
                          >
                            Keep programme
                          </button>
                          <button
                            disabled={actionLoading === programme.id}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleCancelProgramme(programme.id)
                            }}
                            className={pillDangerSolid}
                          >
                            {actionLoading === programme.id ? 'Cancelling…' : 'Confirm cancel'}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              router.push(`/coach/programmes/${programme.id}/edit`)
                            }}
                            className={pillNeutral}
                          >
                            Edit
                          </button>
                          {/* CF-PROG-SHARE-CARD: brand-tinted Share pill */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              setShareProgramme(programme)
                            }}
                            className={pillBrand}
                          >
                            Share
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              router.push(`/coach/programmes/${programme.id}/roster`)
                            }}
                            className={pillNeutral}
                          >
                            Manage →
                          </button>
                          <button
                            disabled={!!actionLoading}
                            onClick={(e) => {
                              e.stopPropagation()
                              setCancelConfirmId(programme.id)
                            }}
                            className={pillDangerGhost}
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            </>
          )}
        </div>
      </div>

      {detailProgramme && (
        <ProgrammeDetailModal
          programme={detailProgramme}
          onClose={() => setDetailProgramme(null)}
          onNavigate={(path) => {
            setDetailProgramme(null)
            router.push(path)
          }}
        />
      )}

      {/* CF-PROG-SHARE-CARD: ShareCardModal — lazy coach-meta fetch on first open */}
      {shareProgramme && (
        <ShareCardModal
          isOpen={!!shareProgramme}
          onClose={handleShareClose}
          programme={{
            id: shareProgramme.id,
            title: shareProgramme.name,
            imageUrl: shareProgramme.image_url,
            sportName: shareProgramme.sport_name,
            schedule: shareProgramme.schedule,
            startsAt: shareProgramme.starts_at,
            priceLabel: shareProgramme.price,
            spotsLeft: shareProgramme.spotsTotal - shareProgramme.spotsFilled,
            maxSpots: shareProgramme.spotsTotal,
          }}
        />
      )}
    </div>
  )
}

// ─── Programme Detail Modal ───────────────────────────────────────────────────

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function ProgrammeDetailModal({
  programme,
  onClose,
  onNavigate,
}: {
  programme: Programme
  onClose: () => void
  onNavigate: (path: string) => void
}) {
  const [shareOpen, setShareOpen] = useState(false)
  const [copied, setCopied] = useState<'link' | 'text' | null>(null)

  const isDraft = programme.status === 'Draft'
  const isCancelled = programme.status === 'Cancelled'
  const fillPercentage = Math.min((programme.spotsFilled / programme.spotsTotal) * 100, 100)
  const spotsLeft = programme.spotsTotal - programme.spotsFilled
  const shareUrl = `https://crikly.app/programmes/${programme.id}`

  const daysLabel = programme.days_of_week.length > 0
    ? programme.days_of_week.map(d => DAY_SHORT[d] ?? '').join(', ')
    : '—'
  const startTime = programme.start_time ? programme.start_time.substring(0, 5) : null
  const endTime = startTime ? calculateEndTime(startTime, programme.duration_minutes) : null

  // BUG-23: a camp day's REAL time blocks live on its session rows (slots
  // jsonb) — the base start_time + duration_minutes is only the first block
  // and was rendering misleading times here. Lazy-fetch the single-programme
  // GET (which projects session_dates incl. slots) when the modal opens for a
  // camp, and show the distinct block pattern(s).
  const [campBlocksLabel, setCampBlocksLabel] = useState<string | null>(null)
  useEffect(() => {
    if (!programme.camp_mode) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/coaches/programmes/${programme.id}`)
        if (!res.ok) return
        const data = (await res.json()) as {
          session_dates?: { startTime: string; endTime: string; slots?: { startTime: string; endTime: string }[] }[]
        }
        const patterns = new Set<string>()
        for (const entry of data.session_dates ?? []) {
          const blocks = entry.slots && entry.slots.length > 0 ? entry.slots : [entry]
          patterns.add(blocks.map(b => `${b.startTime} – ${b.endTime}`).join(' & '))
        }
        if (cancelled || patterns.size === 0) return
        const list = [...patterns]
        setCampBlocksLabel(list.length === 1 ? list[0] : `${list[0]} · varies by day`)
      } catch {
        // Fetch failed — the base-times fallback below still renders.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [programme.camp_mode, programme.id])

  const priceAmt = programme.price.split(' ')[0]
  const pricePer = programme.price.split(' ').slice(1).join(' ')

  const cancellationTitle = programme.cancellation_window_hours === 0
    ? 'No cancellations allowed'
    : `Free cancellation up to ${programme.cancellation_window_hours} hours before`
  const cancellationSub = programme.cancellation_window_hours === 0
    ? 'Parents cannot cancel once booked.'
    : 'After that, parents are charged the full session fee.'

  function handleCopyLink() {
    navigator.clipboard.writeText(shareUrl).then(() => {
      setCopied('link')
      setTimeout(() => setCopied(null), 2000)
    })
  }

  function handleCopyText() {
    const text = `Join my ${programme.name} programme on Crikly!\n${shareUrl}`
    navigator.clipboard.writeText(text).then(() => {
      setCopied('text')
      setTimeout(() => setCopied(null), 2000)
    })
  }

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(`Join my ${programme.name} programme on Crikly!\n${shareUrl}`)}`

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ fontFamily: "'DM Sans', sans-serif" }}>
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />

      {/* Modal */}
      <div
        className="relative w-full mx-4 bg-white rounded-[20px] overflow-hidden flex flex-col"
        style={{ maxWidth: 480, maxHeight: '90vh', boxShadow: '0 32px 80px rgba(0,0,0,.35), 0 8px 24px rgba(0,0,0,.15)' }}
      >
        {/* Close button — absolute so it floats above content */}
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-[14px] right-[14px] w-9 h-9 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] flex items-center justify-center z-10 transition-colors text-[#475569]"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 6L6 18M6 6l12 12"/>
          </svg>
        </button>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-7 pt-7 pb-5">

          {/* Title row */}
          <div className="flex flex-wrap items-center gap-2 pr-9">
            <h2 className="w-full text-[20px] font-bold tracking-[-0.01em] leading-[1.25] text-[#0F172A]">
              {programme.name}
            </h2>
            <span className="inline-flex items-center px-[10px] py-1 bg-brand-50 text-brand-800 rounded-[6px] text-[12px] font-medium leading-4">
              {programme.sport_name}
            </span>
            <span className={`inline-flex items-center gap-[5px] px-[10px] py-1 rounded-[6px] text-[12px] font-medium leading-4 ${
              programme.status === 'Active' ? 'bg-green-100 text-green-800'
              : programme.status === 'Full'   ? 'bg-brand-600 text-white'
              : programme.status === 'Cancelled' ? 'bg-red-100 text-red-800'
              : 'bg-neutral-100 text-neutral-600'
            }`}>
              {programme.status === 'Active' && <span className="w-1.5 h-1.5 rounded-full bg-green-700 shrink-0" />}
              {programme.status}
            </span>
          </div>

          {/* Schedule */}
          <div className="mt-[22px]">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#64748B] uppercase tracking-[0.08em] mb-[10px]">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>
              </svg>
              Schedule
            </div>
            <div className="flex items-center gap-3 px-4 py-[14px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-[12px]">
              <div className="w-10 h-10 rounded-[10px] bg-brand-50 flex items-center justify-center shrink-0">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#0077CC" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>
                </svg>
              </div>
              <div>
                <div className="text-[15px] font-medium text-[#0F172A] tracking-[-0.005em]">
                  {/* BUG-23: camps show the day's real slot blocks, not the
                      base first-block time. */}
                  {programme.camp_mode && campBlocksLabel
                    ? `Every ${daysLabel} · ${campBlocksLabel}`
                    : `Every ${daysLabel}${startTime && endTime ? ` · ${startTime} – ${endTime}` : ''}`}
                </div>
                <div className="text-[13px] text-[#64748B] mt-0.5">
                  {programme.camp_mode
                    ? 'Multiple sessions per day · priced per session'
                    : `${programme.duration_minutes} minutes${programme.block_session_count ? ` · ${programme.block_session_count} sessions` : ''}`}
                </div>
              </div>
            </div>
          </div>

          {/* Capacity */}
          <div className="mt-[22px]">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#64748B] uppercase tracking-[0.08em] mb-[10px]">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>
              </svg>
              Capacity
            </div>
            <div className="h-2 bg-[#E2E8F0] rounded-full overflow-hidden">
              <div className="h-full bg-brand-600 rounded-full" style={{ width: `${fillPercentage}%`, transition: 'width .3s' }} />
            </div>
            <div className="flex justify-between items-baseline mt-2 text-[13px] text-[#475569]">
              <span><strong className="text-[#0F172A] font-medium">{programme.spotsFilled} of {programme.spotsTotal}</strong> spots filled</span>
              {/* STAGE1-CANCEL-OFFLINE-2: nothing is bookable on a cancelled programme. */}
              {!isCancelled && <span>{spotsLeft} spot{spotsLeft !== 1 ? 's' : ''} left</span>}
            </div>
          </div>

          {/* Price */}
          <div className="mt-[22px]">
            <div className="text-[11px] font-medium text-[#64748B] uppercase tracking-[0.08em] mb-[10px]">Price</div>
            <div className="flex items-baseline gap-2.5">
              <span className="text-[32px] font-bold tracking-[-0.02em] text-[#0F172A] leading-none">{priceAmt}</span>
              <span className="text-[14px] text-[#64748B]">{pricePer}</span>
            </div>
          </div>

          {/* LATE-JOIN-1: the late-join rule — block programmes only. */}
          {programme.payment_type === 'block_upfront' && (
            <div className="mt-[22px]" data-testid="programme-late-join-rule">
              <div className="text-xs font-medium text-neutral-600 uppercase tracking-[0.08em] mb-[10px]">Late joining</div>
              <div className="text-sm font-medium text-neutral-900">
                {LATE_JOIN_OPTIONS[programme.late_join_policy].short}
              </div>
              <div className="text-sm text-neutral-600 mt-0.5">
                {LATE_JOIN_OPTIONS[programme.late_join_policy].description}
              </div>
            </div>
          )}

          {/* Venue (optional) */}
          {programme.venue_name && (
            <div className="mt-[22px]">
              <div className="text-[11px] font-medium text-[#64748B] uppercase tracking-[0.08em] mb-[10px]">Venue</div>
              <div className="flex items-start gap-3 px-4 py-[14px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-[12px]">
                <div className="w-9 h-9 rounded-[10px] bg-[#FEF3C7] flex items-center justify-center shrink-0">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#B45309" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/><circle cx="12" cy="10" r="3"/>
                  </svg>
                </div>
                <div>
                  <div className="text-[15px] font-medium tracking-[-0.005em] text-[#0F172A]">{programme.venue_name}</div>
                  {programme.venue_address && (
                    <div className="text-[13px] text-[#64748B] mt-0.5 leading-[1.4]">{programme.venue_address}</div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Description (optional) */}
          {programme.description && (
            <div className="mt-[22px]">
              <div className="text-[11px] font-medium text-[#64748B] uppercase tracking-[0.08em] mb-[10px]">About</div>
              <p className="text-[13px] text-[#475569] leading-relaxed">{programme.description}</p>
            </div>
          )}

          {/* CF-PROG-AGE-GROUP: Age groups section */}
          {programme.age_groups.length > 0 && (
            <div className="mt-[22px]">
              <div className="text-[11px] font-medium text-slate-500 uppercase tracking-[0.08em] mb-[10px]">Age groups</div>
              <div className="flex flex-wrap gap-2">
                {programme.age_groups.map((g) => (
                  <span
                    key={g}
                    className="inline-flex items-center px-[10px] py-1 bg-brand-50 text-brand-800 rounded-[6px] text-xs font-medium leading-4"
                  >
                    {g}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Cancellation policy — hidden on a cancelled programme: "Free
              cancellation…" would contradict the direct-refund reminder (T-21). */}
          {!isCancelled && (
          <div className="mt-[22px] pb-1">
            <div className="text-[11px] font-medium text-[#64748B] uppercase tracking-[0.08em] mb-[10px]">Cancellation policy</div>
            <div className="flex items-start gap-3 px-4 py-[14px] bg-[#F0FDF4] border border-[#BBF7D0] rounded-[12px]">
              <div className="w-9 h-9 rounded-[10px] bg-[#DCFCE7] flex items-center justify-center shrink-0">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#15803D" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2l8 3v7c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V5z"/><path d="M9 12l2 2 4-4"/>
                </svg>
              </div>
              <div>
                <div className="text-[14px] font-medium tracking-[-0.005em] text-[#0F172A]">{cancellationTitle}</div>
                <div className="text-[13px] text-[#475569] mt-0.5 leading-[1.4]">{cancellationSub}</div>
              </div>
            </div>
          </div>
          )}

          {/* Share sheet — inline after body content */}
          {shareOpen && (
            <div className="border-t border-[#E2E8F0] mt-4 pt-0 pb-2">
              <div className="text-[11px] font-medium text-[#64748B] uppercase tracking-[0.08em] mt-4 mb-3">Share this programme</div>
              <div className="flex flex-col gap-2">
                {/* WhatsApp */}
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-[14px] px-4 py-[14px] bg-[#F0FDF4] border-[1.5px] border-[#BBF7D0] hover:border-[#86EFAC] rounded-[12px] transition-colors"
                >
                  <div className="w-10 h-10 rounded-[10px] bg-[#25D366] text-white flex items-center justify-center shrink-0">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347zm-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.304-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                    </svg>
                  </div>
                  <div className="flex-1 text-left">
                    <div className="text-[15px] font-medium tracking-[-0.005em] text-[#0F172A]">WhatsApp</div>
                    <div className="text-[13px] text-[#64748B] mt-0.5">Opens WhatsApp with a pre-filled message</div>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6"/></svg>
                </a>

                {/* Copy link */}
                <button
                  onClick={handleCopyLink}
                  className="flex items-center gap-[14px] px-4 py-[14px] bg-[#F8FAFC] border-[1.5px] border-[#E2E8F0] hover:border-[#CBD5E1] rounded-[12px] text-left transition-colors w-full"
                >
                  <div className="w-10 h-10 rounded-[10px] bg-[#E2E8F0] text-[#475569] flex items-center justify-center shrink-0">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M10 13a5 5 0 007.07 0l3-3a5 5 0 00-7.07-7.07l-1.72 1.72"/><path d="M14 11a5 5 0 00-7.07 0l-3 3a5 5 0 007.07 7.07l1.72-1.72"/>
                    </svg>
                  </div>
                  <div className="flex-1">
                    <div className="text-[15px] font-medium tracking-[-0.005em] text-[#0F172A]">{copied === 'link' ? 'Copied!' : 'Copy link'}</div>
                    <div className="text-[13px] text-[#64748B] mt-0.5">crikly.app/programmes/…</div>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6"/></svg>
                </button>

                {/* Copy text */}
                <button
                  onClick={handleCopyText}
                  className="flex items-center gap-[14px] px-4 py-[14px] bg-[#F8FAFC] border-[1.5px] border-[#E2E8F0] hover:border-[#CBD5E1] rounded-[12px] text-left transition-colors w-full"
                >
                  <div className="w-10 h-10 rounded-[10px] bg-[#E2E8F0] text-[#475569] flex items-center justify-center shrink-0">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
                    </svg>
                  </div>
                  <div className="flex-1">
                    <div className="text-[15px] font-medium tracking-[-0.005em] text-[#0F172A]">{copied === 'text' ? 'Copied!' : 'Copy text'}</div>
                    <div className="text-[13px] text-[#64748B] mt-0.5">Full programme details, ready to paste</div>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6"/></svg>
                </button>
              </div>

              {/* Back button */}
              <button
                onClick={() => setShareOpen(false)}
                className="inline-flex items-center gap-1.5 text-brand-600 text-[14px] font-medium bg-transparent border-none cursor-pointer pt-[14px] mt-1 hover:underline"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 12H5M12 19l-7-7 7-7"/>
                </svg>
                Back
              </button>
            </div>
          )}
        </div>

        {/* STAGE1-CANCEL-OFFLINE-2: a cancelled programme is a read-only record —
            no Edit, no Share; the roster is the only place to go. */}
        {isCancelled && (
          <div className="sticky bottom-0 bg-white border-t border-neutral-200 px-5 py-4">
            <button
              data-testid="cancelled-detail-view-roster"
              onClick={() => onNavigate(`/coach/programmes/${programme.id}/roster`)}
              className="h-11 w-full px-[18px] rounded-[12px] text-[14px] font-medium bg-brand-600 hover:bg-brand-700 text-white flex items-center justify-center gap-1.5 transition-colors"
            >
              View roster
            </button>
          </div>
        )}

        {/* Sticky actions bar — hidden when share sheet is open */}
        {!shareOpen && !isCancelled && (
          <div
            className="sticky bottom-0 bg-white border-t border-[#E2E8F0] px-5 py-4 grid gap-2.5 items-center"
            style={{ gridTemplateColumns: 'auto 1fr auto' }}
          >
            {/* Edit — disabled for non-draft per design */}
            <button
              disabled={!isDraft}
              onClick={() => isDraft && onNavigate(`/coach/programmes/${programme.id}/edit`)}
              className="h-11 px-[18px] rounded-[12px] text-[14px] font-medium bg-white text-[#475569] border-[1.5px] border-[#E2E8F0] hover:bg-[#F8FAFC] disabled:opacity-50 disabled:cursor-not-allowed transition-colors inline-flex items-center gap-1.5"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/>
              </svg>
              Edit
            </button>

            {/* Manage / Preview */}
            <button
              onClick={() => onNavigate(isDraft ? `/coach/programmes/${programme.id}/edit` : `/coach/programmes/${programme.id}/roster`)}
              className="h-11 px-[18px] rounded-[12px] text-[14px] font-medium bg-brand-600 hover:bg-brand-700 text-white flex items-center justify-center gap-1.5 transition-colors"
            >
              {isDraft ? 'Preview' : 'Manage'}
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12h14M13 5l7 7-7 7"/>
              </svg>
            </button>

            {/* Share */}
            <button
              onClick={() => setShareOpen(true)}
              className="h-11 px-[18px] rounded-[12px] text-[14px] font-medium bg-white text-[#15803D] border-[1.5px] border-[#BBF7D0] hover:bg-[#F0FDF4] flex items-center gap-1.5 transition-colors"
            >
              Share
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M7 17L17 7M17 7H9M17 7v8"/>
              </svg>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
