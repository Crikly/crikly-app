'use client'

// P-00c-ENROL — guest programme-enrolment checkout. A programme-shaped copy of
// GuestBookingFlow (do NOT modify that file): same "Your details" form, Stripe
// PaymentElement + ExpressCheckoutElement, and confirmation screen; differs in
// the summary content, the POST target (/api/guest/programme-enrolments), the
// error copy, and the "You're enrolled!" confirmation.

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  Elements,
  PaymentElement,
  ExpressCheckoutElement,
  useStripe,
  useElements,
} from '@stripe/react-stripe-js'
import type {
  StripeElementsOptions,
  StripeError,
  StripeExpressCheckoutElementConfirmEvent,
  StripeExpressCheckoutElementReadyEvent,
} from '@stripe/stripe-js'
import {
  ArrowLeft,
  Lock,
  Check,
  Copy,
  Share2,
  AlertCircle,
  Info,
  X,
} from 'lucide-react'
import { PROGRAMME_FEE_DISCLOSURE } from '@/constants/programme-refunds'
import { Input } from '@/components/ui/Input'
import { AddressAutocomplete } from '@/components/booking/AddressAutocomplete'
import { readParticipantHandoff } from '@/lib/booking/participant-handoff'
import {
  ChildSelector,
  type ChildSelectorOption,
} from '@/components/parent/children/ChildSelector'
// BUG-79: type + confirmation CTA are IMPORTED from the 1-to-1 flow (that
// file is not modified) so both checkouts share one definition.
import {
  ConfirmationAccountCta,
  type AuthedCheckoutPrefill,
} from '@/components/booking/GuestBookingFlow'
import { getStripePromise } from '@/lib/stripe/browser'
import {
  BookingSummaryCard,
  formatPence,
  type BookingSummary,
} from '@/components/booking/BookingSummaryCard'
import { LATE_JOIN_CLOSED_LABEL, PROGRAMME_ENDED_LABEL } from '@/constants/programmes'

type EnrolmentError =
  | 'payment'
  | 'spots_taken'
  | 'invalid_sessions'
  | 'slot_full'
  | 'child_not_found'
  | 'programme_ended'
  | 'late_join_closed'
  | 'price_changed'

/** PROGRAMME-CHILD-PICKER: the authed prefill plus the parent's saved
 * children (server-assembled — COPPA, never fetched client-side). Defined
 * here, not on the 1-to-1 type, so GuestBookingFlow stays untouched. */
export interface AuthedEnrolmentContext extends AuthedCheckoutPrefill {
  childrenList: ChildSelectorOption[]
}

interface GuestForm {
  fullName: string
  email: string
  phone: string
  address: string
  townCity: string
  postcode: string
  cardholderName: string
  billingAddress: string
  billingTownCity: string
  billingPostcode: string
  /** BUG-20: who the programme is for — required (mirrors UX-16 on bookings). */
  participantName: string
  /** Age in years as typed — optional; kept as string, it's form state. */
  participantAge: string
}

const EMPTY_FORM: GuestForm = {
  fullName: '',
  email: '',
  phone: '',
  address: '',
  townCity: '',
  postcode: '',
  cardholderName: '',
  billingAddress: '',
  billingTownCity: '',
  billingPostcode: '',
  participantName: '',
  participantAge: '',
}

interface GuestEnrolmentFlowProps {
  coachId: string
  programmeId: string
  paymentType: 'per_session' | 'block_upfront'
  /** Session UUIDs being paid for (per_session only — empty for block_upfront). */
  selectedSessionIds: string[]
  summary: BookingSummary
  initialError?: EnrolmentError
  /** BUG-79: server-detected parent session (parent-gated on the page).
   * Non-null switches the checkout to authed mode — contact fields pre-fill
   * from the account and the enrolment POSTs to
   * /api/parent/programme-enrolments, and "Who is this for?" becomes the
   * ChildSelector (PROGRAMME-CHILD-PICKER). Null/undefined = guest
   * behaviour, byte-identical. */
  authedCheckout?: AuthedEnrolmentContext | null
}

interface ConfirmedState {
  enrolmentReference: string
  email: string
}

const stripePromise = getStripePromise()

/**
 * Outer orchestrator. Owns the checkout ↔ confirmed view switch. The checkout
 * view is wrapped in <Elements> (deferred-intent mode) so the inner form can use
 * the Stripe hooks.
 */
export function GuestEnrolmentFlow({
  coachId,
  programmeId,
  paymentType,
  selectedSessionIds,
  summary,
  initialError,
  authedCheckout,
}: GuestEnrolmentFlowProps) {
  const [confirmed, setConfirmed] = useState<ConfirmedState | null>(null)
  const [copied, setCopied] = useState<boolean>(false)

  const totalPence = summary.sessionFeePence + summary.platformFeePence
  const programmeHref = `/coaches/${coachId}/programmes/${programmeId}`

  const elementsOptions = useMemo<StripeElementsOptions>(
    () => ({
      mode: 'payment',
      amount: totalPence,
      currency: 'gbp',
      paymentMethodTypes: ['card'],
      appearance: {
        theme: 'stripe',
        variables: {
          colorPrimary: '#0077CC',
          borderRadius: '10px',
          fontFamily: 'DM Sans, system-ui, sans-serif',
        },
      },
    }),
    [totalPence],
  )

  async function handleCopyReference(): Promise<void> {
    if (!confirmed) return
    try {
      await navigator.clipboard?.writeText(confirmed.enrolmentReference)
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      // Clipboard unavailable — silently ignore.
    }
  }

  async function handleShareReference(): Promise<void> {
    if (!confirmed) return
    try {
      if (navigator.share) {
        await navigator.share({
          title: 'Crikly enrolment confirmed',
          text: `My Crikly programme enrolment is confirmed — reference ${confirmed.enrolmentReference}.`,
          url: programmeHref,
        })
      } else {
        await handleCopyReference()
      }
    } catch {
      // Share dismissed or unsupported.
    }
  }

  // ── Confirmation view ──────────────────────────────────────────────────────

  if (confirmed) {
    return (
      <div className="mx-auto flex w-full max-w-md lg:max-w-[560px] flex-col items-center text-center lg:py-12">
        {/* Brand lockup — mobile only; desktop shows the PublicHeader */}
        <div className="mt-3 mb-[30px] flex items-center gap-[7px] lg:hidden">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-[7px] bg-brand-600 text-[13px] font-bold leading-none tracking-[-0.02em] text-white">
            c
          </span>
          <span className="text-[16px] font-bold tracking-[-0.02em] text-brand-800">Crikly</span>
        </div>

        {/* Success circle */}
        <div className="flex h-[88px] w-[88px] items-center justify-center rounded-full bg-[#DCFCE7] lg:h-24 lg:w-24">
          <div className="flex h-[60px] w-[60px] items-center justify-center rounded-full bg-success lg:h-[66px] lg:w-[66px]">
            <Check
              strokeWidth={2.4}
              className="h-[30px] w-[30px] text-white lg:h-[34px] lg:w-[34px]"
              aria-hidden="true"
            />
          </div>
        </div>

        <h1 className="mt-6 text-[27px] font-medium tracking-[-0.01em] text-neutral-900 lg:text-[32px]">
          {"You're enrolled!"}
        </h1>
        <p className="mt-2.5 max-w-[290px] text-base text-neutral-600 lg:max-w-[380px] lg:text-[16px]">
          A confirmation email is on its way to{' '}
          <span className="font-medium text-neutral-900">{confirmed.email || 'your email'}</span>
        </p>

        {/* Reference card */}
        <div className="mt-7 flex w-full items-center justify-between gap-3 rounded-[12px] bg-neutral-50 px-4 py-3.5 lg:px-5 lg:py-4">
          <div className="min-w-0 text-left">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-brand-800 opacity-75">
              Enrolment reference
            </p>
            <p className="mt-[5px] font-mono text-[19px] font-semibold tracking-[0.06em] text-brand-600 lg:text-[20px]">
              {confirmed.enrolmentReference}
            </p>
          </div>
          <div className="flex flex-shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleCopyReference}
              aria-label="Copy enrolment reference"
              data-testid="copy-reference-button"
              className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-brand-100 bg-white text-brand-600 transition-transform hover:bg-brand-50 active:scale-95 lg:h-[42px] lg:w-[42px]"
            >
              {copied ? (
                <Check size={18} className="text-success" aria-hidden="true" />
              ) : (
                <Copy size={18} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={handleShareReference}
              aria-label="Share enrolment"
              data-testid="share-button"
              className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-brand-100 bg-white text-brand-600 transition-transform hover:bg-brand-50 active:scale-95 lg:h-[42px] lg:w-[42px]"
            >
              <Share2 size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Paid summary */}
        <div className="mt-4 w-full text-left">
          <BookingSummaryCard summary={summary} variant="paid" />
        </div>

        {/* Account nudge — guests: "Create account"; signed-in parent: link to bookings */}
        <ConfirmationAccountCta authed={Boolean(authedCheckout)} />

        {/* Back link */}
        <Link
          href={programmeHref}
          className="mt-6 inline-flex items-center gap-1.5 text-[14px] font-medium text-neutral-600 transition-colors hover:text-neutral-900 lg:mt-7"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          Back to programme
        </Link>
      </div>
    )
  }

  // ── Checkout view (wrapped in Elements) ────────────────────────────────────

  return (
    <Elements stripe={stripePromise} options={elementsOptions}>
      <GuestEnrolmentForm
        coachId={coachId}
        programmeId={programmeId}
        paymentType={paymentType}
        selectedSessionIds={selectedSessionIds}
        summary={summary}
        initialError={initialError}
        authedCheckout={authedCheckout}
        onConfirmed={(enrolmentReference, email) => setConfirmed({ enrolmentReference, email })}
      />
    </Elements>
  )
}

// ── Inner form (must live inside <Elements> to use the Stripe hooks) ──────────

interface GuestEnrolmentFormProps {
  coachId: string
  programmeId: string
  paymentType: 'per_session' | 'block_upfront'
  selectedSessionIds: string[]
  summary: BookingSummary
  initialError?: EnrolmentError
  authedCheckout?: AuthedEnrolmentContext | null
  onConfirmed: (enrolmentReference: string, email: string) => void
}

function GuestEnrolmentForm({
  coachId,
  programmeId,
  paymentType,
  selectedSessionIds,
  summary,
  initialError,
  authedCheckout,
  onConfirmed,
}: GuestEnrolmentFormProps) {
  const stripe = useStripe()
  const elements = useElements()

  // BUG-79: a signed-in parent's contact details pre-fill from the account
  // (all fields stay editable — the form remains source of truth).
  const [form, setForm] = useState<GuestForm>(() =>
    authedCheckout
      ? {
          ...EMPTY_FORM,
          fullName: authedCheckout.fullName,
          email: authedCheckout.email,
          phone: authedCheckout.phone,
          townCity: authedCheckout.townCity,
          postcode: authedCheckout.postcode,
        }
      : EMPTY_FORM,
  )
  const [billingSame, setBillingSame] = useState<boolean>(true)
  const [error, setError] = useState<EnrolmentError | null>(initialError ?? null)
  const [submitting, setSubmitting] = useState<boolean>(false)
  // BUG-20: participant name is required — inline error under the field.
  const [participantError, setParticipantError] = useState<boolean>(false)

  // PROGRAMME-CHILD-PICKER: a signed-in parent picks ONE saved child (an
  // enrolment is exactly one participant) OR types a one-off player. The
  // two are mutually exclusive — picking a child closes the typed row and
  // clears it; opening the row clears the pick (BUG-77 exclusivity rule).
  // A parent with no children yet starts with the typed row open so they
  // are never stuck behind an empty selector.
  const childrenList = useMemo(
    () => authedCheckout?.childrenList ?? [],
    [authedCheckout?.childrenList],
  )
  const [selectedChildId, setSelectedChildId] = useState<string | null>(null)
  const [soloGuestOpen, setSoloGuestOpen] = useState<boolean>(
    () => Boolean(authedCheckout) && childrenList.length === 0,
  )
  const selectedChild = useMemo(
    () => childrenList.find((child) => child.id === selectedChildId) ?? null,
    [childrenList, selectedChildId],
  )

  const handleChildSelect = (childId: string) => {
    setSelectedChildId(childId)
    setSoloGuestOpen(false)
    setParticipantError(false)
    setForm((prev) => ({ ...prev, participantName: '', participantAge: '' }))
  }

  // BUG-77 pattern: the ChildSelector "+" tile NEVER navigates away from the
  // checkout (its Link default is /parent/children/new). Capture-phase
  // intercept because ChildSelector (P-07) is reused as-is; next/link skips
  // navigation once default is prevented. Expands the inline typed row.
  const handleAddTileCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element
    if (!target.closest('[data-testid="child-selector-add"]')) return
    event.preventDefault()
    setSelectedChildId(null)
    setSoloGuestOpen(true)
  }

  /** BUG-20 gate, authed-aware: a picked child OR a typed name. */
  const participantAssigned = selectedChild !== null || form.participantName.trim().length > 0

  // BUG-24: pre-fill "Who is this for?" from the availability panel's
  // sessionStorage handoff (never URL params — child names must not land in
  // shareable links). Effect, not initial state: sessionStorage doesn't exist
  // during SSR and reading it post-hydration avoids a markup mismatch. The
  // form stays the source of truth — the parent can edit or clear the values.
  useEffect(() => {
    const handoff = readParticipantHandoff()
    if (!handoff) return
    // One-shot mount prefill from an external store — the same accepted
    // pattern as BookingCard's URL-param hydration (BookingCard.tsx).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setForm((prev) =>
      prev.participantName || prev.participantAge
        ? prev
        : { ...prev, participantName: handoff.name, participantAge: handoff.age },
    )
    // Authed: make the prefilled typed value visible (the selector would
    // otherwise hide it until the parent taps "Add player").
    setSoloGuestOpen(true)
  }, [])

  // Stable per-checkout idempotency token — a retried submit reuses the same
  // enrolment + PaymentIntent instead of creating orphans.
  const [idempotencyToken] = useState<string>(() => crypto.randomUUID())

  const [walletsAvailable, setWalletsAvailable] = useState<boolean>(false)

  function handleExpressReady(event: StripeExpressCheckoutElementReadyEvent): void {
    setWalletsAvailable(event.availablePaymentMethods != null)
  }

  const totalPence = summary.sessionFeePence + summary.platformFeePence
  // LATE-JOIN-1: a block enrolment tells the server the total this page is
  // showing. The server never uses it as a price — it refuses (price_changed)
  // when its own figure differs, so a parent is never charged an amount they
  // were not shown (a session started, or the coach changed the rule or
  // price, after this page loaded). Per-session totals are unaffected.
  const expectedTotal: { expectedTotalPence?: number } =
    paymentType === 'block_upfront' ? { expectedTotalPence: totalPence } : {}
  const programmeHref = `/coaches/${coachId}/programmes/${programmeId}`
  const billingSummary =
    [form.address, form.townCity, form.postcode].filter(Boolean).join(', ') ||
    'Uses the address from your details above.'

  function setField(key: keyof GuestForm, value: string): void {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  function buildBillingAddress(): {
    line1: string
    city: string
    state: string
    postal_code: string
    country: string
  } {
    // state is '' because the Payment Element opts out of address collection
    // (fields.billing_details.address: 'never'); UK addresses have no state,
    // but Stripe still requires the key to be present in confirmParams.
    return billingSame
      ? { line1: form.address, city: form.townCity, state: '', postal_code: form.postcode, country: 'GB' }
      : {
          line1: form.billingAddress,
          city: form.billingTownCity,
          state: '',
          postal_code: form.billingPostcode,
          country: 'GB',
        }
  }

  /**
   * Create the enrolment + PaymentIntent server-side. Returns the client secret
   * and enrolment reference, or sets an error and returns null.
   */
  async function createEnrolment(
    guest: { fullName: string; email: string; phone: string; address: string; townCity: string; postcode: string },
  ): Promise<{ clientSecret: string; enrolmentReference: string } | null> {
    // BUG-20: age is optional — send a number only when the field parses.
    const ageNumber = Number.parseInt(form.participantAge, 10)
    const participantAge = Number.isInteger(ageNumber) ? ageNumber : null

    // BUG-79: a signed-in parent enrols through the authed route — same
    // response shape, same Stripe confirm flow, enrolment attached to their
    // real account. Guests take the pre-existing branch below, byte-identical.
    if (authedCheckout) {
      // PROGRAMME-CHILD-PICKER: a picked child sends its id (ownership is
      // verified server-side) AND its name/age, so participant_name stays
      // populated for the roster fallback, webhook and confirmation email —
      // the same pairing /api/parent/bookings stores for its primary player.
      const participant = selectedChild
        ? {
            participantName: selectedChild.firstName,
            // An infant's derived age is 0; the route (and the DB CHECK)
            // accept 1–99 or null, so send null exactly like a blank field.
            participantAge: selectedChild.age >= 1 ? selectedChild.age : null,
            childProfileId: selectedChild.id,
          }
        : {
            participantName: form.participantName.trim(),
            participantAge,
            childProfileId: null,
          }
      try {
        const res = await fetch('/api/parent/programme-enrolments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            coachId,
            programmeId,
            paymentType,
            selectedSessionIds,
            ...participant,
            idempotencyToken,
            ...expectedTotal,
          }),
        })

        // The picked child no longer belongs to this account (deleted in
        // another tab) — not charged; ask for a fresh pick.
        if (res.status === 403) {
          setError('child_not_found')
          return null
        }
        if (res.status === 409) {
          const body = (await res.json().catch(() => ({}))) as { error?: string }
          if (body.error === 'spots_taken') setError('spots_taken')
          else if (body.error === 'invalid_sessions') setError('invalid_sessions')
          else if (body.error === 'slot_full') setError('slot_full')
          else if (body.error === 'programme_ended') setError('programme_ended')
          else if (body.error === 'late_join_closed') setError('late_join_closed')
          else if (body.error === 'price_changed') setError('price_changed')
          else setError('payment')
          return null
        }
        // 404 = coach/programme no longer bookable — the parent was NOT
        // charged; reuse the stale-selection copy rather than "check your card".
        if (res.status === 404) {
          setError('invalid_sessions')
          return null
        }
        if (!res.ok) {
          setError('payment')
          return null
        }

        const data = (await res.json()) as { clientSecret?: string; enrolmentReference?: string }
        if (!data.clientSecret || !data.enrolmentReference) {
          setError('payment')
          return null
        }
        return { clientSecret: data.clientSecret, enrolmentReference: data.enrolmentReference }
      } catch {
        setError('payment')
        return null
      }
    }

    try {
      const res = await fetch('/api/guest/programme-enrolments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coachId,
          programmeId,
          paymentType,
          selectedSessionIds,
          participantName: form.participantName.trim(),
          participantAge,
          idempotencyToken,
          guest,
          ...expectedTotal,
        }),
      })

      if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        if (body.error === 'spots_taken') setError('spots_taken')
        else if (body.error === 'invalid_sessions') setError('invalid_sessions')
        // BUG-23: a camp (session, slot) filled in the race window — the
        // parent was NOT charged; never show the "check your card" copy.
        else if (body.error === 'slot_full') setError('slot_full')
        // BUG-PAST-PROGRAMME: refused before any charge — never "check your card".
        else if (body.error === 'programme_ended') setError('programme_ended')
        // LATE-JOIN-1: both are refused before any charge — never "check your card".
        else if (body.error === 'late_join_closed') setError('late_join_closed')
        else if (body.error === 'price_changed') setError('price_changed')
        else setError('payment')
        return null
      }
      if (!res.ok) {
        setError('payment')
        return null
      }

      const data = (await res.json()) as { clientSecret?: string; enrolmentReference?: string }
      if (!data.clientSecret || !data.enrolmentReference) {
        setError('payment')
        return null
      }
      return { clientSecret: data.clientSecret, enrolmentReference: data.enrolmentReference }
    } catch {
      setError('payment')
      return null
    }
  }

  // Card payment via the Payment Element.
  async function handlePay(): Promise<void> {
    if (!stripe || !elements || submitting) return
    // BUG-20: the participant name is required — the roster and confirmation
    // email are meaningless without it (same rule as the 1-on-1 flow, UX-16).
    // Authed: a picked child satisfies the gate (PROGRAMME-CHILD-PICKER).
    if (!participantAssigned) {
      setParticipantError(true)
      return
    }
    setError(null)
    setSubmitting(true)

    const { error: submitError } = await elements.submit()
    if (submitError) {
      setError('payment')
      setSubmitting(false)
      return
    }

    const created = await createEnrolment({
      fullName: form.fullName,
      email: form.email,
      phone: form.phone,
      address: form.address,
      townCity: form.townCity,
      postcode: form.postcode,
    })
    if (!created) {
      setSubmitting(false)
      return
    }

    // BUG-29: every field declared 'never' on the Payment Element MUST be
    // passed here — Stripe REJECTS (IntegrationError) on an undefined field,
    // and an uncaught rejection froze the button on "Processing…" forever.
    // Empty string satisfies the contract for optional fields. The try/catch
    // is the second layer: card declines still resolve into confirmError and
    // keep their branch; only thrown rejections land in the catch.
    let confirmError: StripeError | undefined
    try {
      const result = await stripe.confirmPayment({
        elements,
        clientSecret: created.clientSecret,
        confirmParams: {
          return_url: `${window.location.origin}${programmeHref}`,
          payment_method_data: {
            billing_details: {
              name: form.cardholderName || form.fullName,
              email: form.email,
              phone: form.phone,
              address: buildBillingAddress(),
            },
          },
        },
        redirect: 'if_required',
      })
      confirmError = result.error
    } catch (err) {
      console.error('[GuestEnrolmentFlow] confirmPayment threw:', err)
      setError('payment')
      setSubmitting(false)
      return
    }

    if (confirmError) {
      setError('payment')
      setSubmitting(false)
      return
    }

    onConfirmed(created.enrolmentReference, form.email)
  }

  // Wallet payment (Apple Pay / Google Pay) via the Express Checkout Element.
  async function handleExpressConfirm(event: StripeExpressCheckoutElementConfirmEvent): Promise<void> {
    if (!stripe || !elements || submitting) {
      event.paymentFailed({ reason: 'fail' })
      return
    }
    // BUG-20: wallets skip the form's submit path, so gate here too — the
    // wallet sheet has already closed, so fail the payment and surface the
    // inline field error.
    if (!participantAssigned) {
      setParticipantError(true)
      event.paymentFailed({ reason: 'fail' })
      return
    }
    setError(null)
    setSubmitting(true)

    const billing = event.billingDetails
    const created = await createEnrolment({
      fullName: billing?.name || form.fullName || 'Guest',
      email: billing?.email || form.email,
      phone: billing?.phone || form.phone,
      address: billing?.address?.line1 || form.address,
      townCity: billing?.address?.city || form.townCity,
      postcode: billing?.address?.postal_code || form.postcode,
    })
    if (!created) {
      event.paymentFailed({ reason: 'fail' })
      setSubmitting(false)
      return
    }

    // BUG-29 layer 2 (defensive): confirmPayment can REJECT on integration
    // errors (vs resolving {error} for card declines) — never let a rejection
    // freeze the submitting state. Wallet argument shape is unchanged.
    let confirmError: StripeError | undefined
    try {
      const result = await stripe.confirmPayment({
        elements,
        clientSecret: created.clientSecret,
        confirmParams: { return_url: `${window.location.origin}${programmeHref}` },
        redirect: 'if_required',
      })
      confirmError = result.error
    } catch (err) {
      console.error('[GuestEnrolmentFlow] express confirmPayment threw:', err)
      setError('payment')
      setSubmitting(false)
      return
    }

    if (confirmError) {
      setError('payment')
      setSubmitting(false)
      return
    }

    onConfirmed(created.enrolmentReference, billing?.email || form.email)
  }

  // ── Shared UI fragments ────────────────────────────────────────────────────

  const errorBanner = error ? (
    <div role="alert" className="flex items-start gap-2.5 rounded-[10px] bg-danger/10 p-3.5 text-danger">
      <AlertCircle size={18} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
      <div className="min-w-0 text-sm">
        {error === 'spots_taken' ? (
          <>
            <p className="font-medium">This programme just filled up.</p>
            <Link href={programmeHref} className="mt-1 inline-block font-medium underline">
              Back to programme
            </Link>
          </>
        ) : error === 'invalid_sessions' ? (
          <>
            <p className="font-medium">One of your selected sessions is no longer available.</p>
            <Link href={programmeHref} className="mt-1 inline-block font-medium underline">
              Choose your sessions again
            </Link>
          </>
        ) : error === 'slot_full' ? (
          <>
            <p className="font-medium">One of your selected sessions just filled up. You haven&apos;t been charged.</p>
            <Link href={programmeHref} className="mt-1 inline-block font-medium underline">
              Choose your sessions again
            </Link>
          </>
        ) : error === 'programme_ended' ? (
          <>
            <p className="font-medium">{PROGRAMME_ENDED_LABEL}. You haven&apos;t been charged.</p>
            <Link href={programmeHref} className="mt-1 inline-block font-medium underline">
              Back to programme
            </Link>
          </>
        ) : error === 'late_join_closed' ? (
          <>
            <p className="font-medium">{LATE_JOIN_CLOSED_LABEL}. You haven&apos;t been charged.</p>
            <Link href={programmeHref} className="mt-1 inline-block font-medium underline">
              Back to programme
            </Link>
          </>
        ) : error === 'price_changed' ? (
          <>
            <p className="font-medium">
              The price of this programme has changed since you opened this page. You haven&apos;t been charged.
            </p>
            <Link href={programmeHref} className="mt-1 inline-block font-medium underline">
              See the current price
            </Link>
          </>
        ) : error === 'child_not_found' ? (
          <p className="font-medium">
            We couldn&apos;t find that child on your account. Choose who this is for again — you haven&apos;t been charged.
          </p>
        ) : (
          <p className="font-medium">
            {"Payment couldn't be completed. Please check your card details and try again."}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={() => setError(null)}
        aria-label="Dismiss error"
        data-testid="dismiss-error-button"
        className="-mr-1 -mt-1 ml-auto flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md hover:bg-black/5"
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  ) : null

  const payButton = (
    <button
      type="button"
      onClick={handlePay}
      disabled={!stripe || submitting}
      data-testid="pay-button"
      className="flex h-[52px] w-full items-center justify-center gap-2 rounded-[10px] bg-brand-600 text-[16px] font-semibold tracking-[-0.01em] text-white transition-all hover:bg-brand-700 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <Lock size={17} aria-hidden="true" />
      {submitting ? 'Processing…' : `Pay ${formatPence(totalPence)}`}
    </button>
  )

  const stripeNote = (
    <div className="flex items-center justify-center gap-1.5 text-[12px] text-neutral-400">
      <Lock size={13} aria-hidden="true" />
      <span>
        Secured by{' '}
        <span className="font-semibold text-slate-500">Stripe</span>
        <span className="hidden lg:inline">{" · Your card details never touch Crikly's servers."}</span>
      </span>
    </div>
  )

  // STAGE1-CANCEL-OFFLINE (T-21): approved pre-payment disclosure. Rendered
  // twice — above the wallet buttons (Apple Pay / Google Pay complete payment
  // without ever reaching the Pay button) and directly above the Pay button —
  // so every payment route passes it. Copy is the shared approved constant.
  const refundDisclosure = (testId: string) => (
    <div
      data-testid={testId}
      className="flex items-start gap-2 rounded-[10px] bg-neutral-50 px-3 py-2.5 text-[13px] leading-[1.5] text-neutral-600"
    >
      <Info size={16} aria-hidden="true" className="mt-0.5 flex-shrink-0 text-brand-600" />
      <p>{PROGRAMME_FEE_DISCLOSURE}</p>
    </div>
  )

  const terms = (
    <p className="px-1.5 text-center text-[12px] leading-[1.5] text-neutral-400">
      By enrolling you agree to our{' '}
      <Link href="/terms" className="font-medium text-brand-600">
        Terms
      </Link>{' '}
      and{' '}
      <Link href="/privacy" className="font-medium text-brand-600">
        Privacy Policy
      </Link>
    </p>
  )

  return (
    <div>
      {/* Page header */}
      <Link
        href={programmeHref}
        className="inline-flex items-center gap-1.5 text-[14px] font-medium text-slate-500 transition-colors hover:text-neutral-900"
      >
        <ArrowLeft size={16} aria-hidden="true" />
        Back to programme
      </Link>
      <h1 className="mt-[18px] text-2xl font-semibold tracking-[-0.02em] text-neutral-900 lg:text-[30px]">
        Complete your enrolment
      </h1>
      <p className="mb-6 mt-2 text-base text-slate-500 lg:mb-7">
        {`Review your enrolment with ${summary.coachName} and pay securely. You won't be charged until you confirm.`}
      </p>

      {/* 3-item grid — reflows between mobile (1 col) and desktop (2 col) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start lg:gap-8">

        {/* ① Summary — DOM-first → mobile top; desktop col-2 row-1, sticky */}
        <div className="lg:col-start-2 lg:row-start-1 lg:sticky lg:top-24">
          <BookingSummaryCard summary={summary} variant="checkout" />
        </div>

        {/* ② Form column — desktop col-1, spans both rows */}
        <div className="flex flex-col gap-6 lg:col-start-1 lg:row-start-1 lg:row-span-2 lg:gap-5">

          {/* Who is this for? — BUG-20/BUG-24: participant is captured HERE
              (single funnel); pre-filled from the availability panel's
              sessionStorage handoff when the parent came from there. */}
          <section className="flex flex-col">
            <div className="flex flex-col gap-[14px] lg:gap-4 lg:rounded-[12px] lg:border lg:border-neutral-100 lg:bg-white lg:p-6">
              <div>
                <h2 className="text-base font-semibold tracking-[-0.01em] text-neutral-900 lg:text-lg">
                  Who is this for?
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  {authedCheckout
                    ? 'Pick one of your children, or add a player for this enrolment only.'
                    : 'Tell us about the player. Used for this enrolment only.'}
                </p>
              </div>
              {/* PROGRAMME-CHILD-PICKER: signed-in parents pick a saved child
                  (ChildSelector, P-07, reused as-is). The "+" tile expands the
                  typed row inline instead of navigating (BUG-77 pattern). */}
              {authedCheckout && (
                <div onClickCapture={handleAddTileCapture}>
                  <ChildSelector
                    childrenList={childrenList}
                    selectedChildId={selectedChildId}
                    onSelect={handleChildSelect}
                    label="Who is this for?"
                    addLabel="Add player"
                  />
                </div>
              )}
              {(!authedCheckout || soloGuestOpen) && (
                <>
                  {authedCheckout && (
                    <p className="text-[13px] text-gray-500">
                      Guest players are for this enrolment only — no profile needed.
                    </p>
                  )}
                  <div className="grid grid-cols-[1fr_120px] gap-3 lg:grid-cols-[1fr_160px] lg:gap-4">
                    <Input
                      label="Player's name"
                      placeholder="e.g. Sam"
                      autoComplete="off"
                      value={form.participantName}
                      data-testid="participant-name-input"
                      onChange={(e) => {
                        setField('participantName', e.target.value)
                        setParticipantError(false)
                      }}
                    />
                    <Input
                      label="Age (optional)"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={99}
                      placeholder="—"
                      autoComplete="off"
                      value={form.participantAge}
                      data-testid="participant-age-input"
                      onChange={(e) => setField('participantAge', e.target.value)}
                    />
                  </div>
                </>
              )}
              {participantError && (
                <p className="text-sm text-danger" role="alert" data-testid="participant-error">
                  {authedCheckout && childrenList.length > 0
                    ? 'Choose who this enrolment is for to continue.'
                    : "Add the player's name to continue."}
                </p>
              )}
            </div>
          </section>

          {/* Your details */}
          <section className="flex flex-col">
            <div className="flex flex-col gap-[14px] lg:gap-4 lg:rounded-[12px] lg:border lg:border-neutral-100 lg:bg-white lg:p-6">
              <h2 className="text-base font-semibold tracking-[-0.01em] text-neutral-900 lg:text-lg">
                Your details
              </h2>
              <Input
                label="Full name"
                placeholder="Your full name"
                autoComplete="name"
                value={form.fullName}
                onChange={(e) => setField('fullName', e.target.value)}
              />
              <div className="grid grid-cols-1 gap-[14px] lg:grid-cols-2 lg:gap-4">
                <Input
                  label="Email address"
                  type="email"
                  placeholder="you@example.com"
                  autoComplete="email"
                  value={form.email}
                  onChange={(e) => setField('email', e.target.value)}
                />
                <Input
                  label="Phone"
                  type="tel"
                  placeholder="07700 900000"
                  autoComplete="tel"
                  value={form.phone}
                  onChange={(e) => setField('phone', e.target.value)}
                />
              </div>
              <AddressAutocomplete
                label="Address"
                placeholder="Start typing your address"
                value={form.address}
                data-testid="guest-address-input"
                onChange={(value) => setField('address', value)}
                onSelect={({ addressLine, townCity, postcode }) => {
                  setField('address', addressLine)
                  if (townCity) setField('townCity', townCity)
                  if (postcode) setField('postcode', postcode)
                }}
              />
              <div className="grid grid-cols-[1fr_120px] gap-3 lg:grid-cols-[1fr_160px] lg:gap-4">
                <Input
                  label="Town/city"
                  autoComplete="address-level2"
                  value={form.townCity}
                  onChange={(e) => setField('townCity', e.target.value)}
                />
                <Input
                  label="Postcode"
                  autoComplete="postal-code"
                  className="uppercase"
                  value={form.postcode}
                  onChange={(e) => setField('postcode', e.target.value)}
                />
              </div>
            </div>
          </section>

          {/* Payment */}
          <section className="flex flex-col">
            <div className="flex flex-col gap-3 lg:gap-4 lg:rounded-[12px] lg:border lg:border-neutral-100 lg:bg-white lg:p-6">
              <h2 className="text-base font-semibold tracking-[-0.01em] text-neutral-900 lg:text-lg">
                Payment
              </h2>

              {refundDisclosure('programme-fee-disclosure')}

              {/* Express checkout — real Apple Pay / Google Pay only. */}
              <div>
                <ExpressCheckoutElement
                  onReady={handleExpressReady}
                  onConfirm={handleExpressConfirm}
                  options={{
                    emailRequired: true,
                    billingAddressRequired: true,
                    buttonHeight: 48,
                    paymentMethods: {
                      applePay: 'auto',
                      googlePay: 'auto',
                      link: 'never',
                      amazonPay: 'never',
                      klarna: 'never',
                      paypal: 'never',
                    },
                  }}
                />

                {/* Static placeholders — shown only while no real wallet is available. */}
                {!walletsAvailable && (
                  <div className="grid grid-cols-2 gap-2.5 lg:gap-3" aria-hidden="true">
                    <div
                      data-testid="apple-pay-placeholder"
                      className="flex h-12 items-center justify-center gap-1.5 rounded-[10px] bg-black"
                    >
                      <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                        <path
                          fill="#fff"
                          d="M17.05 12.04c-.03-2.6 2.12-3.85 2.22-3.91-1.21-1.77-3.09-2.01-3.76-2.04-1.6-.16-3.12.94-3.93.94-.81 0-2.06-.92-3.39-.89-1.74.03-3.35 1.01-4.25 2.57-1.81 3.14-.46 7.79 1.3 10.34.86 1.25 1.88 2.65 3.22 2.6 1.29-.05 1.78-.83 3.34-.83 1.56 0 2 .83 3.37.81 1.39-.03 2.27-1.27 3.12-2.53.98-1.45 1.39-2.85 1.41-2.92-.03-.01-2.7-1.04-2.73-4.12z"
                        />
                        <path
                          fill="#fff"
                          d="M14.46 4.47c.71-.86 1.19-2.06 1.06-3.25-1.02.04-2.26.68-2.99 1.54-.66.76-1.23 1.98-1.08 3.15 1.14.09 2.3-.58 3.01-1.44z"
                        />
                      </svg>
                      <span className="text-[17px] font-semibold tracking-[-0.01em] text-white">Pay</span>
                    </div>
                    <div
                      data-testid="google-pay-placeholder"
                      className="flex h-12 items-center justify-center gap-1.5 rounded-[10px] bg-black"
                    >
                      <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.16c-.27 1.4-1.07 2.59-2.28 3.38v2.81h3.69C21.64 18.72 23 15.78 23 12.27z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.69-2.81c-1.02.69-2.33 1.1-4.24 1.1-3.26 0-6.02-2.2-7.01-5.16H1.18v2.9C3.15 21.32 7.26 24 12 24z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M4.99 14.22c-.25-.69-.39-1.43-.39-2.22s.14-1.53.39-2.22V6.88H1.18C.43 8.39 0 10.15 0 12s.43 3.61 1.18 5.12l3.81-2.9z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.77c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.26 0 3.15 2.68 1.18 6.88l3.81 2.9C5.98 6.97 8.74 4.77 12 4.77z"
                        />
                      </svg>
                      <span className="text-[17px] font-medium tracking-[-0.01em] text-white">Pay</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Or divider */}
              <div className="flex items-center gap-3 py-0.5">
                <span className="h-px flex-1 bg-neutral-100" />
                <span className="whitespace-nowrap text-[12px] font-medium text-neutral-400">
                  Or pay with card
                </span>
                <span className="h-px flex-1 bg-neutral-100" />
              </div>

              {/* Cardholder name */}
              <Input
                label="Cardholder name"
                placeholder="Name on card"
                autoComplete="cc-name"
                value={form.cardholderName}
                onChange={(e) => setField('cardholderName', e.target.value)}
              />

              {/* Billing address */}
              <div className="flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => setBillingSame((prev) => !prev)}
                  data-testid="billing-same-toggle"
                  aria-pressed={billingSame}
                  className="flex items-center gap-2.5 text-left"
                >
                  <span
                    className={[
                      'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-[6px]',
                      billingSame
                        ? 'border border-brand-600 bg-brand-600'
                        : 'border-[1.5px] border-[#CBD5E1] bg-white',
                    ].join(' ')}
                  >
                    {billingSame && (
                      <Check size={14} strokeWidth={2.6} className="text-white" aria-hidden="true" />
                    )}
                  </span>
                  <span className="text-[14px] font-medium text-slate-800">
                    Billing address same as my details
                  </span>
                </button>
                {billingSame ? (
                  <p className="pl-[30px] text-[13px] leading-[1.45] text-slate-500">
                    {billingSummary}
                  </p>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    <Input
                      placeholder="Billing address"
                      autoComplete="billing street-address"
                      value={form.billingAddress}
                      onChange={(e) => setField('billingAddress', e.target.value)}
                    />
                    <div className="grid grid-cols-[1fr_120px] gap-2.5 lg:grid-cols-[1fr_160px]">
                      <Input
                        placeholder="Town/city"
                        autoComplete="billing address-level2"
                        value={form.billingTownCity}
                        onChange={(e) => setField('billingTownCity', e.target.value)}
                      />
                      <Input
                        placeholder="Postcode"
                        autoComplete="billing postal-code"
                        className="uppercase"
                        value={form.billingPostcode}
                        onChange={(e) => setField('billingPostcode', e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Real Stripe card fields. */}
              <div className="rounded-[10px] border border-[#CBD5E1] bg-white p-3.5">
                <PaymentElement
                  options={{
                    layout: 'tabs',
                    paymentMethodOrder: ['card'],
                    fields: {
                      billingDetails: {
                        name: 'never',
                        email: 'never',
                        phone: 'never',
                        address: 'never',
                      },
                    },
                    wallets: { applePay: 'never', googlePay: 'never' },
                  }}
                />
              </div>

            </div>
          </section>

          {/* Pay block — bottom of the left column on all screen sizes */}
          <div className="flex flex-col gap-[14px]">
            {errorBanner}
            {refundDisclosure('programme-fee-disclosure-pay')}
            {payButton}
            {stripeNote}
            {terms}
          </div>
        </div>

      </div>
    </div>
  )
}
