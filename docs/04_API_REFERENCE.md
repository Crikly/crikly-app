# Crikly — API Reference

**Version:** 2.8
**Last Updated:** 30 November 2026
**Changed:** LATE-JOIN-1 — both programme-enrolment routes apply the coach's late-join rule on the block path (new `409 late_join_closed` and `409 price_changed`, optional `expectedTotalPence`); the coach programme routes accept and return `late_join_policy`. Previous: BUG-50 — GET /api/cron/process-coach-payouts now writes `payouts.status = 'paid'` (with `processed_at`) the moment `stripe.transfers.create` succeeds, and when it adopts a pre-existing transfer (Decision T-20: "Paid" = Crikly's transfer to the coach's Stripe account succeeded; the coach's Stripe → bank payout is on their own schedule). Previously the job stopped at `'processing'`, so GET /api/coaches/earnings showed every transferred payout as "Transferring" and the This month / All time boxes stayed at £0.00. `'processing'` is now a legacy value nothing writes; the earnings route still maps it to `transferring` and the dry-run still reports it as `already_processing`. No response-shape change on either route. DELETE /api/coaches/account consequence: `'paid'` is not in `PAYOUT_OWED_STATUSES`, so fully-transferred coaches are no longer blocked by step 3. `payout.paid` on the Connect webhook stays log-only by decision. Previous: TECH-06 — GET /api/coaches/earnings now returns programme-enrolment payouts (`payouts.enrolment_id` rows) alongside booking payouts: `transactions` entries gain optional `kind: "programme"` + `programme_name`, `payouts` entries gain optional `enrolment_id` with `session_type: "programme"`; booking shapes unchanged; tolerant fallback when `payouts.enrolment_id` is not yet migrated. GET /api/cron/process-coach-payouts now also pays programme enrolments (group_programme_enrolments) behind the `PAYOUTS_ENROLMENTS_ENABLED` flag: no hold, amount = coach_amount_pence − actual Stripe fee (BR-21), one payouts row per enrolment via `payouts.enrolment_id` (migration 056, XOR with booking_id), pre-transfer re-read parks unpayable enrolments, two read-only dry-run modes (`?dry_run=1` estimated fee, `?dry_run=stripe` actual fee). Deploy order: apply migration 056 to an environment BEFORE deploying this code to it. Previous: BUG-79 — new POST /api/parent/programme-enrolments (authed group-programme enrolment: attaches to the signed-in parent's real `user_profiles` row, never creates a provisional user; ownership-guarded idempotency; confirmation-email metadata filled from the session). Previous: P-10 Phase 2 — new POST /api/parent/bookings (authed checkout: players array with optional per-player childProfileId, ownership-validated; derived session type; shared slot/pricing modules; ownership-guarded idempotency). POST /api/guest/bookings gains the `players` array (legacy participantName fields still accepted for 1 player), migration-054 `additional_participants` storage, and D4/D5 group-tier pricing (`group_price_tiers[count]` authoritative, `price_group_pence` deprecated for pricing, `too_many_players` above the highest tier key). Previous: P-07 — Child Profile Routes section fleshed out from placeholder: full CRUD contract for GET/POST /api/children and GET/PATCH/DELETE /api/children/[id] (shared ChildResponse shape, under-16 DOB rule, per-sport skill via child_sports replacement semantics, lazy parent_profiles creation, soft delete). Previous: BUG-51 — GET /api/coaches/[id]/availability entries gain `session_duration_minutes` (the template's own sport session length from `coach_sports`, `null` for sport-agnostic blocks) so slot generation strides each block by the RIGHT sport's duration; POST /api/guest/bookings slot validation resolves the same per-template durations (read/write parity); GET /api/coaches/[id] `sports` array now deterministically name-sorted (`sport_id` tiebreak). Previous: P-04-C — new PATCH /api/auth/roles: active_role-only switch between held roles for the app shell role pill (403 `ROLE_NOT_HELD` when the role isn't on the account; zero POST setup side-effects). Previous: P-04-B — new GET /api/auth/guest-bookings (unclaimed guest-booking count for the verified session email; degrades to 0, never blocks registration) + POST /api/auth/link-guest-bookings (server-derived atomic transfer via `link_provisional_bookings` RPC, migration 052). AUTH-FLOW-01: POST /api/auth/register and POST /api/auth/oauth accept an optional allow-list-validated `role` that rides the callback redirectTo (invalid values silently dropped). Previous: BUG-49 (final) — DELETE /api/coaches/account: upcoming-only step-2 guard restored (409 `UPCOMING_BOOKINGS`); the fix lives at step 8 — a failed auth.users hard delete (FK-blocked by past booking history, `bookings.coach_profile_id` ON DELETE RESTRICT) now returns 500 `BOOKING_HISTORY` instead of a silent `{ success: true }`. Route documented with the full four-case contract. Supersedes v1.8's any-booking-history 409 approach. Previous: PILOT (revised) — documented GET/POST /api/admin/coaches/[id]/approve: one-click coach approval from the review email, now protected by an `?secret=` query param (timing-safe comparison against `ADMIN_APPROVE_SECRET`; replaces PILOT-01's HMAC token + 7-day expiry). POST /api/coaches/profile submit-for-review now also emails the coach ("under review", Email A) alongside the review-inbox notification (Email B); already-pending submissions are a permanent no-op (links never expire). Previous: Block 0.5 — C-PAY-02: new GET /api/cron/process-coach-payouts (hourly at :05; Stripe Connect transfer per eligible completed booking, amount = coach_price − actual balance_transaction.fee, held-payout contract honoured, idempotent via payout-row-UUID keys + unique booking_id, starvation-proof two-query selection with `parked` visibility). Previous: C-PAY-03: go-live guard on POST /api/coaches/profile (409 `STRIPE_ONBOARDING_INCOMPLETE`, 502 `STRIPE_STATUS_CHECK_FAILED`). C-PAY-01: new GET /api/cron/auto-complete-sessions (hourly; completes confirmed bookings after session end + config delay, starts the BR-03 payout clock). Previous (1.5): BUG-38 — coach slug derivation documented on POST /api/coaches/profile: display_name is the slug source, full_name only as fallback when display_name is unset; full_name edits no longer regenerate the slug while a display_name exists. Previous (1.4): BUG-45 — GET /api/payments/connect/onboard now returns `bank_name` + `bank_last4` from Stripe external_accounts (real payout destination for the Get Paid page). Previous (1.3): BUG-44 — new POST /api/webhooks/stripe-connect route for connected-account events (`account.updated` → `stripe_onboarding_complete`; transfer/payout events log-only for Block 0), verified with `STRIPE_CONNECT_WEBHOOK_SECRET`. Previous (1.2): BUG-23 — camp slot granularity: slot-selection wire format (`uuid` / `uuid.N`) + per-slot pricing/capacity on POST /api/guest/programme-enrolments (new 400 `camp_block_unsupported`, 409 `slot_full`); camp branch (`confirm_camp_slot_spots()`) + email session lines in the Stripe webhook; `camp_mode` on programme list/POST responses; roster session lines. Previous (1.1): BUG-19 Phase 1 — `booked_slots` on GET /api/coaches/[id]/availability; slot-validation 409s on POST /api/guest/bookings

This document is the single source of truth for all API routes.
Update this file in the same commit as every new or modified route.

---

## Conventions

```
Base URL:     https://crikly.app/api
Auth:         Supabase JWT token in Authorization header
Content-Type: application/json
Errors:       { error: string, details?: object }
Money:        Always in pence (integers). Never decimals.
```

### HTTP Status Codes

| Code | Meaning |
|---|---|
| 200 | Success — GET, PATCH |
| 201 | Created — POST |
| 400 | Bad request — validation error |
| 401 | Unauthenticated — no valid session |
| 403 | Forbidden — authenticated but not authorised |
| 404 | Not found |
| 409 | Conflict — e.g. slot already booked |
| 500 | Internal server error |

---

## Auth Routes

### POST /api/auth/register
Register a new user account.

**Request:**
```json
{
  "email": "user@example.com",
  "password": "securepassword",
  "full_name": "John Smith"
}
```

**Response 201:**
```json
{
  "user": { "id": "uuid", "email": "user@example.com" },
  "session": { "access_token": "..." }
}
```

---

### POST /api/auth/roles
Add a role to the authenticated user's account.

**Request:**
```json
{ "role": "parent" }
```

**Response 201:**
```json
{ "role": "parent", "created_at": "..." }
```

---

### PATCH /api/auth/roles
P-04-C: lightweight switch between roles the account ALREADY holds —
updates `user_profiles.active_role` only. None of the POST setup
side-effects run (no `user_roles` upsert, no `coach_profiles` creation,
no welcome email, no `user_metadata` rewrite). Used by the app shell's
role pill; adding a NEW role stays on POST.

**Auth:** Required (session). RLS-respecting cookie-scoped client.

**Request:**
```json
{ "role": "parent" }
```

**Response 200:**
```json
{ "success": true, "redirectTo": "/parent/dashboard" }
```

Errors: 400 `VALIDATION_ERROR` (unknown role), 401 `UNAUTHORIZED`,
403 `ROLE_NOT_HELD` (role not on the account — use POST to add it),
500 `UNKNOWN_ERROR`.

---

### GET /api/auth/guest-bookings
P-04-B: post-registration check for unclaimed guest-checkout bookings.
Matches the AUTHENTICATED session email against Stripe PaymentIntent
metadata (`guest_email`, status `succeeded`), cross-checks hits against
the `payment_intents` audit table, and counts bookings/enrolments still
owned by live provisional profiles. Fired by the terms screen for
parent/player only; count > 0 routes to `/parent/link-bookings`.

**Auth:** Required (session). No parameters — the email is never
client-supplied.

**Response 200:**
```json
{ "success": true, "count": 2 }
```

Failure policy: any scan error (Stripe down, DB blip) returns
`{ "success": true, "count": 0 }` — the registration path is never
blocked. 401 `UNAUTHORIZED` without a session.

---

### POST /api/auth/link-guest-bookings
P-04-B: "Yes, link my bookings" on the Screen 04 confirmation. No request
body — the server re-derives the provisional profiles from the verified
session email and transfers ownership atomically via the
`link_provisional_bookings` SECURITY DEFINER RPC (migration 052):
re-points `bookings.booked_by_user_id` and
`group_programme_enrolments.booked_by_user_id`, then soft-deletes the
emptied provisional profiles. Money columns are never touched.

**Auth:** Required (session).

**Response 200:**
```json
{ "success": true, "bookings": 2, "enrolments": 1 }
```

**Errors:** 401 `UNAUTHORIZED` (no session), 500 `UNKNOWN_ERROR` (scan or
RPC failure — nothing partially applied; the RPC is all-or-nothing).

---

### POST /api/auth/reset-password
Save a new password for a user holding a recovery session (BUG-33). The
session is established by `/auth/callback?type=recovery` from the reset-email
link; this route calls `supabase.auth.updateUser({ password })` on that
session and returns the same profile-state-gated redirect as login.

**Request:**
```json
{ "password": "new password, min 8 chars" }
```

**Response 200:**
```json
{ "success": true, "redirectTo": "/coach/dashboard" }
```

**Errors:** 400 `VALIDATION_ERROR` (missing/short password), 401
`SESSION_EXPIRED` (no recovery session — user should request a new link),
422 `SAME_PASSWORD` (new password equals the old one), 500 `UNKNOWN_ERROR`.

---

## Coach Routes

### GET /api/coaches
Search for coaches. Supports filtering and sorting.
**Status: Implemented — CG-01a**
**Auth: Public — no token required**

**Query params:**
```
sport_id        UUID
location_lat    float
location_lng    float
radius_km       integer (default: 10, max: 500)
session_type    'individual' | 'group'
skill_level     'beginner' | 'intermediate' | 'advanced'
min_price       integer (pence)
max_price       integer (pence)
dbs_verified    boolean
gender          'male' | 'female' | 'other'
min_rating      float (0–5)
sort            'nearest' | 'rating' | 'price_asc' | 'available'
page            integer (default: 1)
limit           integer (default: 20, max: 50)
```

**Notes:**
- `location_lat` and `location_lng` must be supplied together or not at all
- `sort=nearest` requires location params; coaches without coordinates sort last
- Featured coaches (`is_featured=true`) always appear before organic results, sorted by rating
- Only coaches where `is_profile_live=true` and `is_suspended=false` are returned

**Response 200:**
```json
{
  "coaches": [
    {
      "id": "uuid",
      "slug": "james-wright",
      "full_name": "James Wright",
      "bio": "ECB Level 2 coach with 8 years experience...",
      "location_city": "Birmingham",
      "location_lat": 52.4862,
      "location_lng": -1.8904,
      "rating_avg": 4.8,
      "rating_count": 23,
      "sessions_completed": 47,
      "dbs_status": "verified",
      "is_featured": false,
      "gender": "male",
      "distance_km": 3.2,
      "sports": [
        {
          "sport_id": "uuid",
          "sport_name": "Cricket",
          "sport_slug": "cricket",
          "session_types": ["individual", "group"],
          "skill_levels": ["beginner", "intermediate"],
          "min_price_pence": 4500
        }
      ],
      "primary_photo": "https://gzehxfnlfogkhadejowo.supabase.co/storage/v1/..."
    }
  ],
  "total": 42,
  "page": 1,
  "pages": 3
}
```

**Error 400:** Validation failure — invalid param types or out-of-range values

---

### GET /api/coaches/[id]
Get a single coach's full public profile. Accepts either a UUID or a human-readable slug (L-UX01).
- UUID: `/api/coaches/18369fae-ad5b-4dbe-9108-3bd150c90df8`
- Slug: `/api/coaches/james-wright`
**Status: Implemented — CG-01b, L-UX01**
**Auth: Public — no token required**

> BUG-37: `full_name` in this response is the coach's PUBLIC name —
> `coach_profiles.display_name`, falling back to `user_profiles.full_name`
> when no display name is set. Same precedence as GET /api/public/coaches
> and the booking-confirmation emails. The key name is kept as `full_name`
> for backward compatibility.

**Response 200:**
```json
{
  "id": "uuid",
  "slug": "james-wright",
  "full_name": "James Wright",
  "bio": "ECB Level 2 coach...",
  "years_experience": 8,
  "location_city": "Birmingham",
  "location_lat": 52.4862,
  "location_lng": -1.8904,
  "gender": "male",
  "languages": ["English"],
  "dbs_status": "verified",
  "dbs_verified_at": "2025-09-01T00:00:00Z",
  "is_featured": false,
  "rating_avg": 4.8,
  "rating_count": 23,
  "sessions_completed": 47,
  "cancellation_window_hours": 24,
  "min_advance_hours": 24,
  "max_advance_days": 56,
  "sports": [
    {
      "sport_id": "uuid",
      "sport_name": "Cricket",
      "sport_slug": "cricket",
      "session_types": ["individual", "group"],
      "skill_levels": ["beginner", "intermediate"],
      "price_individual_pence": 4500,
      "price_group_pence": 2500,
      "max_group_size": 6,
      "session_duration_minutes": 60,
      "currency": "GBP"
    }
  ],
  "qualifications": [
    {
      "id": "uuid",
      "name": "ECB Level 2",
      "issuing_body": "ECB",
      "issued_date": "2022-06-01",
      "expiry_date": "2027-06-01",
      "status": "active",
      "notes": null,
      "certificate_url": null
    }
  ],
  "photos": [
    { "id": "uuid", "photo_url": "https://...", "is_primary": true, "sort_order": 0 }
  ],
  "availability": [
    { "id": "uuid", "sport_id": null, "day_of_week": 6, "start_time": "09:00", "end_time": "12:00" }
  ]
}
```

**Error 404:** Coach not found or not live

---

### POST /api/coaches/profile
Create or update the authenticated coach's profile.

**Request:** Coach profile fields (see database schema section 3.4)
- BUG-37: `display_name` must be non-empty (after trim) when provided — a
  blank display name would render as a blank coach name on public surfaces.

**Response 201/200:** Updated coach profile object
- BUG-37: GET and POST responses now include `display_name: string | null`
  (`coach_profiles.display_name`) alongside `full_name` (the private
  account name, shown only in Settings as "Account name").

**Go-live guard (C-PAY-03):** `is_profile_live: true` is rejected unless
Stripe Connect onboarding is complete. When the DB flag is still false but a
`stripe_account_id` exists, the route live re-checks Stripe
(`accounts.retrieve` — absorbs the return-redirect vs `account.updated`
webhook race) and syncs `stripe_onboarding_complete: true` on success; only
`true` is ever written here — flipping to `false` stays webhook-owned.
`is_profile_live: false` is never blocked.

**Errors:** 409 `STRIPE_ONBOARDING_INCOMPLETE` (`is_profile_live: true`
rejected — Stripe Connect onboarding not complete), 502
`STRIPE_STATUS_CHECK_FAILED` (live Stripe re-check failed — fail closed,
try again).

**Slug derivation (BUG-38):** the public URL slug is generated from the
**effective public name** — `display_name`, falling back to `full_name` only
when `display_name` is unset (mirrors how public pages render
`display_name ?? full_name`; the private account name must never leak into
the URL). Regeneration triggers: `display_name` edited, OR `full_name`
edited *while `display_name` is null*, OR slug missing. Editing `full_name`
while a `display_name` exists does NOT touch the slug. Collisions get a
`-2`/`-3`… suffix (`findUniqueSlug`). Regenerating changes the public URL —
old slug URLs 404 (no slug-history redirect exists; UUID URLs still resolve
and redirect to the canonical slug).

---

### GET /api/coaches/[id]/availability
Get availability templates, blocked dates, and booking policy for a coach.
**Status: Implemented — CG-01b**
**Auth: Public — no token required**

**Query params:**
```
from_date   date (YYYY-MM-DD, optional)
to_date     date (YYYY-MM-DD, optional)
sport_id    UUID (optional) — filters to templates for this sport or all-sport templates
```

**Response 200:**
```json
{
  "availability": [
    {
      "id": "uuid",
      "sport_id": null,
      "day_of_week": 6,
      "start_time": "09:00",
      "end_time": "12:00",
      "price_override_pence": 7500,
      "venue_name": "Kingston Hospital",
      "session_duration_minutes": 60
    }
  ],
  "blocked_dates": ["2026-04-19", "2026-04-20"],
  "booked_slots": [
    { "date": "2026-07-20", "start_time": "10:00", "end_time": "11:00" }
  ],
  "booking_policy": {
    "cancellation_window_hours": 24,
    "min_advance_hours": 24,
    "max_advance_days": 56
  }
}
```

**Notes:**
- `availability` contains weekly recurring templates (active only)
- `blocked_dates` are expanded from ranges to individual YYYY-MM-DD strings
- `booked_slots` (BUG-14 / BUG-19 Phase 1) are the coach's live bookings as busy intervals so the calendar suppresses booked slots. Statuses `pending_payment`/`confirmed`/`completed` hold a slot; cancelled/no-show/soft-deleted rows are excluded (mirrors migration 034's slot-holding predicate). Window: today → the coach's max-advance horizon, intersected with `from_date`/`to_date`. Privacy: intervals ONLY — no booking id, participant data, or status is ever returned. Read server-side via the admin client (`bookings` has no public SELECT policy) — a deliberate, Lasith-approved exception (BUG-19 Phase 1 Step 0)
- `sport_id` filter matches templates for that sport OR templates with no sport (applies to all)
- `price_override_pence` is the per-block price override in pence, or `null` to use the coach's sport default. Display only — the booking server re-derives the authoritative price (BUG-08 / BUG-09)
- `venue_name` is the block's resolved venue label — the free-text `venue_name`, else the `coach_venues.name` referenced by `coach_venue_id`, else `null`. Display only (UX-09)
- `session_duration_minutes` (BUG-51) is the session length of THIS template's sport, resolved from `coach_sports`, or `null` for a sport-agnostic template (`sport_id` null) — the client then falls back to its default. Slot generation strides each block by its own value, so a multi-sport coach's blocks split correctly per sport

**Error 400:** Validation failure — invalid date format or from_date > to_date
**Error 404:** Coach not found or not live

---

### POST /api/coaches/[id]/availability
Create availability template blocks.

### DELETE /api/coaches/[id]/availability/[blockId]
Remove an availability template block.

### POST /api/coaches/[id]/blocked-dates
Add a blocked date.

### DELETE /api/coaches/[id]/blocked-dates/[date]
Remove a blocked date.

### GET /api/coaches/reviews
**STUB endpoint** — returns hardcoded dummy reviews for the authenticated coach. Auth via `requireCoachContext`. Replace with real `bookings + reviews + coach_replies` joins when `API-COACH-REVIEWS-REAL-WIRING` lands. Response: `{ reviews: Review[], rating_avg, rating_count, rating_change_30d, positive_share }`. Pagination follow-up tracked as `API-COACH-REVIEWS-PAGINATION`. Reply persistence (POST) tracked as `BUG-REVIEWS-REPLY-PERSIST`. See CF-REVIEWS-01.

---

### GET /api/coaches/programme-sessions
Get the authenticated coach's scheduled group programme sessions within a date range. Powers the purple "programme" blocks on `/coach/schedule`.
**Status: Implemented — SCHEDULE-PROG-SESSIONS**
**Auth: Coach role required (`requireCoachContext`)**

**Query params:**
```
from   date (YYYY-MM-DD, required)
to     date (YYYY-MM-DD, required)
```

**Response 200:**
```json
{
  "sessions": [
    {
      "id": "uuid",
      "session_date": "2026-06-07",
      "start_time": "10:00:00",
      "end_time": "11:00:00",
      "programme_id": "uuid",
      "programme_title": "Saturday morning batting",
      "current_spots": 3,
      "max_spots": 8,
      "venue_name": "Kennington Oval"
    }
  ]
}
```

**Notes:**
- Returns one row per scheduled session for any `group_programmes` row where `coach_profile_id` matches the caller, `status = 'active'`, and `deleted_at IS NULL`.
- Filters to `group_programme_sessions.status = 'scheduled'` — completed and cancelled sessions are excluded.
- `venue_name` resolution: per-session `coach_venue_id → coach_venues.name` takes precedence; falls back to `group_programmes.venue_name` when the session has no override.
- Camp-mode `group_programme_sessions.slots` jsonb is intentionally NOT projected — the grid renders one block per session row using the row's `start_time` / `end_time`. Multi-slot camp days will need a separate visual design (follow-up).
- No nested PostgREST joins — three explicit reads (programmes, sessions, venues) merged in application code, mirroring the Fix-65-1 pattern used by `GET /api/coaches/programmes/[programmeId]`.

**Error 400:** Validation failure — missing/malformed `from` or `to`, or `from > to`. Response body: `{ error: "Validation failed", details: string[] }`.
**Error 401 / 403 / 404 / 500:** Standard auth + DB-error responses from `requireCoachContext` and the adminSupabase reads.

### Coach programme routes — `late_join_policy` (LATE-JOIN-1)
**Auth: Required (coach role — `requireCoachContext`)**

- `POST /api/coaches/programmes` and `PATCH /api/coaches/programmes/[programmeId]` accept an optional `late_join_policy`: `"not_allowed"`, `"full_price"` or `"pro_rata"`. Any other value (including `null`) → `400 Validation failed` with `late_join_policy must be one of: not_allowed, full_price, pro_rata`; nothing is written.
- Omitted on POST → the DB default `full_price`. Omitted on PATCH → unchanged.
- PATCH is allowed at any time, including when the programme has enrolments (it is not part of the schedule/pricing lock). It affects enrolments created after the change only.
- `GET /api/coaches/programmes`, `GET /api/coaches/programmes/[programmeId]` and the POST/PATCH responses return `late_join_policy` (a missing or unknown stored value is reported as `full_price`).
- `late_joining_allowed` is no longer read or written by POST (deprecated, migration 057).

### PATCH /api/coaches/programmes/[programmeId] — cancelling (`status: "cancelled"`)
**Auth: Required (coach role — `requireCoachContext`)**

Programme cancellation safeguards (Decision T-21, STAGE1-CANCEL-OFFLINE; see
BR-17 pilot override). Applies only when the body sets `status` to
`"cancelled"`; every other PATCH is unchanged.

**Body:** `{ "status": "cancelled", "confirm_direct_refunds"?: true }`

- A "paid enrolment" is `payment_type='platform'`, `payment_status='succeeded'`, `status='active'`.
- **No paid enrolments:** cancels as before; `confirm_direct_refunds` is not needed.
- **Paid enrolments, flag absent or not strictly `true`:** nothing is changed. **Error 409:**
  `{ error, code: "PAID_ENROLMENTS_CONFIRM_REQUIRED", message, paid_enrolment_count: number }`.
  The UI shows the warning and re-sends with the flag.
- **Paid enrolments, flag `true`:** the programme row is set to `cancelled`, then each paid
  parent, the coach and ops (`OPS_ALERT_EMAIL`) are emailed. Email failures never fail the
  request — the response is still 200.
- **Send-once:** the status update only lands if the status is unchanged since it was read.
  A losing concurrent request gets **Error 409** `{ error: "Conflict detected", message }`;
  a repeat call on a cancelled programme gets the existing **Error 400**. Neither sends email.
- Enrolments, payouts, `payment_status` and Stripe objects are never written. Guest parent
  addresses are read from Stripe PaymentIntent metadata (read-only) and are not stored or logged.
- **Error 500:** the paid-enrolment count could not be read — the cancel is refused (fails closed).

### DELETE /api/coaches/account
**Auth: Required (coach role — `requireCoachContext`)**

Irreversibly deletes the coach account (C-Settings-01-API). Order: block on
upcoming bookings → block on owed payouts → soft-delete `coach_profiles`
(`deleted_at`) → deactivate the coach `user_roles` row → if the coach holds no
other active role, hard-delete `auth.users`. Idempotent: a second call 404s on
the soft-deleted profile.

Four-case contract (BUG-49):
- **409 `UPCOMING_BOOKINGS`** — confirmed/pending_approval bookings dated today
  or later exist. "You have upcoming sessions. Please cancel them first."
- **409 `PENDING_PAYOUTS`** — payouts with status pending/processing/held
  (`PAYOUT_OWED_STATUSES`) exist. "You have pending payouts. Please wait for them to clear."
  `paid` is NOT owed (BUG-50): a coach whose transfers have all succeeded passes this
  step. The route never writes `payouts`; the rows survive (`coach_profile_id` ON DELETE RESTRICT).
- **500 `BOOKING_HISTORY`** — the `auth.users` hard delete failed, typically
  the FK cascade hitting `bookings.coach_profile_id` ON DELETE RESTRICT (past
  bookings are financial records and must survive). Previously this was
  swallowed and the route returned a silent `{ success: true }` with the
  account still alive; now it surfaces and the client does NOT log the user
  out. Note: `coach_profiles` is already soft-deleted at this point — support
  (hello@crikly.app) resolves the remainder manually.
- **200 `{ success: true }`** — no upcoming bookings, no owed payouts, and
  every step (including the `auth.users` delete for only-coach accounts)
  genuinely succeeded.

**Error 500 (generic):** any pre-check read or the soft-delete write fails.

---

## Child Profile Routes

Built in P-07. All routes require an authenticated user holding the
`parent` role (`user_roles`); access is scoped to the caller's own
children (RLS "Parents can manage own children" + an explicit
`parent_profile_id` filter, defence in depth). Every response shape
below is the shared `ChildResponse`:

```json
{
  "id": "uuid",
  "full_name": "Kiran",
  "date_of_birth": "2017-03-14",
  "age": 9,
  "gender": "male | female | other | prefer_not_to_say | null",
  "medical_notes": "string | null",
  "sports": [
    { "sport_id": "uuid", "sport_name": "Cricket", "skill_level": "beginner" }
  ],
  "created_at": "timestamptz",
  "updated_at": "timestamptz"
}
```

Shared validation (`src/lib/children/child-api.ts`): `full_name`
required on create (≤100 chars, trimmed); `date_of_birth` required on
create — real `YYYY-MM-DD` date, in the past, **age under 16** (16+ get
the Player-account error copy, BR-09); `gender` optional (migration-048
enum, `null` clears); `medical_notes` optional (≤500 chars, empty
clears to `null`); `sports` optional — `[{ sport_id, skill_level }]`,
skill in `beginner|intermediate|advanced` (per-sport skill, REQ-P-015),
no duplicate sports, every `sport_id` must be an active row in `sports`.

**Errors (all routes):** 401 unauthenticated · 403 no parent role ·
400 `{ error: 'Validation failed', details: string[] }` · 500 on DB failure.

### GET /api/children
The parent's children (soft-deleted excluded), ordered `created_at`
ascending — the order the identity-colour palette derives from
(`src/constants/childIdentity.ts`). A parent with no `parent_profiles`
row yet gets `{ "children": [] }`, not a 404.

**Response 200:** `{ "children": ChildResponse[] }`

### POST /api/children
Create a child plus its `child_sports` rows. Creates the caller's
`parent_profiles` row lazily on first child (REQ-P-005). A failed
`child_sports` insert rolls back the just-created child row
(best-effort — supabase-js has no transactions).

**Request:** `{ full_name, date_of_birth, gender?, medical_notes?, sports? }`
**Response 201:** `ChildResponse`

### GET /api/children/[id]
One owned child. **404** for a non-UUID id, an unowned child, or a
soft-deleted child.

**Response 200:** `ChildResponse`

### PATCH /api/children/[id]
Partial update — only provided fields are validated and written. When
`sports` is present the child's `child_sports` rows are **replaced**
(`[]` clears all); a failed replacement restores the previous rows
best-effort. Coach booking views read `child_profiles` live, so edits
surface immediately (REQ-P-014).

**Request:** any subset of the POST fields
**Response 200:** `ChildResponse` (updated)

### DELETE /api/children/[id]
Soft delete (`deleted_at = now()`) — never a hard DELETE. `child_sports`
rows remain; the child disappears from every read via the `deleted_at`
filter and past bookings keep their FK. Repeat deletes 404.

**Response 200:** `{ "success": true }`

---

## Parent Routes

### GET /api/parent/todo
P-06 (REQ-P-009): source for the parent To-Do badge in the AppShell.
Every condition is decided server-side (derived query — no dedicated
table, GAP-P-01): `add_child` (no live child profile), `complete_booking`
(latest `pending_payment` booking, resume at `/book/{coach_profile_id}`),
`link_bookings` (unclaimed guest bookings via the P-04-B scan, session
email only). Review prompts join as a fourth condition when the review
flow ships (P-14/P-20).

**Auth:** Required (parent role — 401/403 via `requireParentRole`).

**Response 200** (`Cache-Control: no-store`):
```json
{
  "count": 2,
  "items": [
    { "type": "add_child", "href": "/parent/children/new" },
    { "type": "link_bookings", "href": "/parent/link-bookings" }
  ]
}
```

Failure policy: each condition check degrades independently (item
omitted, error logged) — the endpoint never 500s because Stripe or one
query is down (guest-bookings precedent).

---

## Booking Routes

### POST /api/bookings
Create a new booking. Triggers payment intent creation.

**Request:**
```json
{
  "coach_profile_id": "uuid",
  "sport_id": "uuid",
  "session_date": "2026-04-12",
  "session_start_time": "09:00",
  "session_end_time": "10:00",
  "session_type": "individual",
  "child_profile_id": "uuid",
  "promo_code": "LAUNCH50"
}
```

**Response 201:**
```json
{
  "booking": { "id": "uuid", "booking_reference": "CRK-2026-0001", ... },
  "payment_intent": { "client_secret": "pi_..._secret_..." }
}
```

**Business rules applied:**
- BR-01: Commission added on top of coach price
- BR-06: Booking auto-confirmed on successful payment
- BR-07: messaging_unlocked set to true

---

### POST /api/guest/bookings
Guest (logged-out) checkout. Creates a provisional user, a `pending_payment` booking, and a Stripe PaymentIntent, then returns the client secret so the browser can confirm payment with the Stripe Payment Element. The booking is flipped to `confirmed` by the `payment_intent.succeeded` webhook (BR-06).
**Status: Implemented — P-00c-API**
**Auth: None (public). Uses the service-role client — provisional users have no Supabase Auth credentials.**

**Request:**
```json
{
  "coachId": "uuid",
  "sportId": "uuid",
  "sessionType": "individual",
  "date": "2026-06-27",
  "startTime": "10:00",
  "pricePence": 4000,
  "participantName": "Yuwin",
  "participantAge": 10,
  "idempotencyToken": "client-generated-uuid",
  "guest": {
    "fullName": "Alex Parent",
    "email": "alex@example.com",
    "phone": "07700 900000",
    "address": "1 High St",
    "townCity": "London",
    "postcode": "SW1A 1AA"
  }
}
```

**Response 200:**
```json
{
  "clientSecret": "pi_..._secret_...",
  "bookingReference": "CRK-2026-7F3A9K",
  "bookingId": "uuid"
}
```
On a retry carrying the same `idempotencyToken`, the existing booking + PaymentIntent are returned (no new rows created).

**Participants (UX-16 / P-10 Phase 2):** who the session is for. New clients send a `players` array (1..N entries of `{name, age?}` — replaces `sessionType`+`participantName` semantics: the request is a group booking exactly when `players.length > 1`, and `sessionType` must agree or the body is rejected). Legacy clients may still send `participantName`/`participantAge` for a 1-player booking. Each name is REQUIRED (trimmed, ≤100 chars); ages optional (integer 1–99). `childProfileId` is FORBIDDEN on this route (guests have no profiles). Storage: `players[0]` → `bookings.participant_name`/`participant_age` (back-compat); players 2..N → `bookings.additional_participants` jsonb (migration 054) with `child_profile_id: null`. PaymentIntent metadata carries `participant_name`, `participant_age`, and `player_count` (groups) for the confirmation email.

**Group pricing (D4/D5, 16 Aug):** group bookings price from `coach_sports.group_price_tiers[player_count]` — the TOTAL coach fee for that size. `price_group_pence` is DEPRECATED for price derivation. Requires `'group'` in `session_types`; max players = the highest tier key (primary included); per-block overrides never apply to groups.

**Error responses:**
```
400 invalid_body              malformed/missing fields (incl. players/sessionType mismatch,
                              childProfileId on the guest route)
400 sport_unavailable         coach does not offer this sport (or inactive)
400 session_type_unavailable  no individual price / group not enabled / no tier for count
400 too_many_players          players.length exceeds the highest group_price_tiers key
400 invalid_session_time      start time + duration is malformed / crosses midnight
404 coach_unavailable         coach not found, not live, paused, or suspended
409 price_mismatch            client pricePence ≠ server canonical price (tamper/stale)
409 date_blocked              the coach blocked this date (blocked_dates)
409 outside_booking_window    past date, beyond max_advance_days, or inside min_advance_hours
409 slot_taken                slot held by a live booking or programme session (`reason`
                              names the conflict); also the migration-034 unique-index
                              race backstop at insert time
409 slot_not_available        time is not inside any active availability block that date
502 payment_init_failed       Stripe PaymentIntent could not be created
500 internal_error            DB failure (rolls back via soft-delete — no orphan rows)
```

**Slot validation (BUG-19 Phase 1 / BUG-21):** before any money object is created, the requested slot must be one the public calendar would offer — computed with the same `bookableSlots()` function (`src/lib/availability/slots.ts`): inside an active availability block (recurring or ad-hoc; deliberately sport-unfiltered, matching the calendar), not on a blocked date, inside the coach's advance windows, and not overlapping a programme session (persisted or legacy recurring pattern) or a live booking — including overlapping-but-unequal start times, which the unique index alone cannot catch. All four slot 409s fire before the provisional user, booking row, and PaymentIntent exist. BUG-51: each template is strided by ITS OWN sport's `session_duration_minutes` (resolved from `coach_sports`; sport-agnostic blocks fall back to the booked sport's duration) — mirroring the calendar exactly, so a multi-sport coach's slots on another sport's grid validate without false 409s.

**Business rules applied:**
- BR-01: Commission read from `platform_config`, added on top of the coach price. The client `pricePence` is re-verified server-side and never trusted for the charge. The canonical coach price is `price_individual_pence` for 1-player bookings — with the matching `availability_templates` block's `price_override_pence` when its window contains `startTime` (BUG-09; individual only) — and `group_price_tiers[player_count]` for groups (D4). Derivation is shared with POST /api/parent/bookings via `src/lib/booking/slot-pricing.ts` + `src/lib/booking/participants.ts`.
- BR-10: All amounts integer pence; Stripe charged `parent_total_pence`.
- BR-12: `booking_reference` is `CRK-YYYY-XXXXXX` (random base32).
- Funds (P-00c-API MVP): plain PaymentIntent captured by the platform for the full total; the coach/commission split is recorded on `payment_intents` for the payout system. No Connect destination charge — coaches need not have completed Stripe onboarding.

---

### POST /api/parent/bookings
Authed (signed-in parent) checkout — the P-10 single-flow counterpart of `POST /api/guest/bookings`. Creates a `pending_payment` booking and a Stripe PaymentIntent for the session holder's account; the `payment_intent.succeeded` webhook flips it to `confirmed` (BR-06). A separate endpoint from the guest route by design (different auth context, child-ownership validation, no guest-details handling); slot validation, override pricing, tier pricing, and player validation are shared modules, so the two routes cannot drift.
**Status: Implemented — P-10 Phase 2**
**Auth: Parent role + `parent_profiles` row (requireParentContext — 401/403/404). Child ownership checked with the RLS client; money writes use the service-role client (payment_intents is service-role-only by design).**

**Request:**
```json
{
  "coachId": "uuid",
  "sportId": "uuid",
  "date": "2026-08-27",
  "startTime": "10:00",
  "pricePence": 9000,
  "players": [
    { "name": "Yuwin", "age": 10, "childProfileId": "uuid" },
    { "name": "Sam", "age": 9 }
  ],
  "idempotencyToken": "client-generated-uuid"
}
```
`players` is REQUIRED (no legacy fields on this route); `players[0]` is the primary. `sessionType` is DERIVED (`group` ⇔ `players.length > 1`), never client-asserted. `childProfileId` entries are optional per player (null = a one-session guest player, approved Option C); each one must belong to the signed-in parent (else `403 child_not_found`) and can appear at most once. The primary's `childProfileId` becomes `bookings.child_profile_id`; players 2..N land in `bookings.additional_participants` (migration 054) with their child links preserved — child session history counts both paths (D3).

**Response 200:** same shape as the guest route (`clientSecret`, `bookingReference`, `bookingId`). Retries with the same `idempotencyToken` return the existing booking + intent — but only when that booking belongs to the caller (a foreign token can never fetch someone else's client secret; it burns to per-booking keys).

**Error responses:** the guest route's table, plus `401 Unauthorised` / `403 Forbidden — parent role required` / `404 Parent profile not found` from the auth gate and `403 child_not_found` for an unowned/deleted child link. Pricing, slot-validation, and rollback semantics are identical (shared modules; soft-delete rollback, no provisional user involved).

**Follow-up (tracked):** the confirmation email currently keys off `guest_email` PaymentIntent metadata, which authed bookings do not set — authed booking confirmation email lands with the webhook follow-up.

---

### POST /api/guest/programme-enrolments
Guest (logged-out) group-programme enrolment checkout. Same shape as `/api/guest/bookings`: creates a provisional user, a `payment_status='pending'` enrolment, and a Stripe PaymentIntent, then returns the client secret. The `payment_intent.succeeded` webhook flips `payment_status` to `succeeded` and atomically claims a spot — via `increment_programme_spots()` for regular programmes, or `confirm_camp_slot_spots()` per (session, slot) for camps (BR-06; BUG-23).
**Status: Implemented — P-00c-ENROL; camp slot granularity BUG-23**
**Auth: None (public). Uses the service-role client — provisional users have no Supabase Auth credentials.**

**Request:**
```json
{
  "coachId": "uuid",
  "programmeId": "uuid",
  "paymentType": "per_session",
  "selectedSessionIds": ["uuid", "uuid"],
  "idempotencyToken": "client-generated-uuid",
  "guest": {
    "fullName": "Alex Parent",
    "email": "alex@example.com",
    "phone": "07700 900000",
    "address": "1 High St",
    "townCity": "London",
    "postcode": "SW1A 1AA"
  }
}
```
`selectedSessionIds` is required and non-empty for `paymentType: "per_session"`; ignored for `"block_upfront"`.

`expectedTotalPence` (optional integer, LATE-JOIN-1): the parent total the checkout page displayed. It is never used as a price — the server compares it with its own figure and answers `409 price_changed` when they differ. Block path only; ignored for `per_session`.
The checkout (`GuestEnrolmentFlow`) always sends it for a block enrolment, on both the guest and the signed-in parent route.

**Slot-selection wire format (BUG-23):** each entry is `"uuid"` (slot 0 — the only block of a non-camp session; unchanged) or `"uuid.N"` (block N of a camp-mode session, ordinal into `group_programme_sessions.slots`). Entries are validated per PAIR server-side (session in programme, scheduled, not past, `N` < the session's real block count; non-camp rejects `N > 0`) and deduped by pair. **Each pair is one session at the per-session price** — a full camp day (both slots) = 2 pairs = 2×, commission on top (BR-01). Camp junction rows are written via `reserve_camp_slot_sessions()` — an atomic per-slot capacity reservation, so a losing racer 409s BEFORE any Stripe intent exists; occupancy counts succeeded enrolments + pending holds under 15 minutes. Camp programmes are `per_session` only (approved ruling).

**Response 200:**
```json
{
  "clientSecret": "pi_..._secret_...",
  "enrolmentReference": "CRK-2026-7F3A9K",
  "enrolmentId": "uuid"
}
```
On a retry carrying the same `idempotencyToken`, the existing enrolment + PaymentIntent are returned (no new rows created).
Exception (LATE-JOIN-1): when the retry sends an `expectedTotalPence` that differs from the stored enrolment's `parent_total_pence`, the stored intent is NOT replayed — the request is priced afresh and a new enrolment + PaymentIntent are created under a per-enrolment Stripe key, so a parent is never handed an intent for a total they are no longer shown. Applies to both enrolment routes.

**Error responses:**
```
400 invalid_body              malformed/missing fields, empty session list, or a malformed slot entry
400 payment_type_mismatch     paymentType ≠ programme.payment_type
400 session_price_unavailable per_session with no price_per_session_pence set
400 block_price_unavailable   block_upfront with no block_price_pence set
400 camp_block_unsupported    block_upfront requested for a camp-mode programme (BUG-23 ruling)
404 coach_unavailable         coach not found, not live, paused, or suspended
404 programme_unavailable     programme not found, not active, or not owned by the coach
409 invalid_sessions          a selected pair is missing/not scheduled/over/not in this programme/slot out of range. "Over" = the selected block's END time has passed in Europe/London (a session in progress or later today is still bookable; a camp afternoon outlives its morning). Rule: isSessionBlockOver in src/lib/programmes/bookability.ts
409 spots_taken               regular programme already full at create (soft check; camps use slot_full)
409 programme_ended          block_upfront only: the programme's last non-cancelled session has ended (Europe/London); refused before pricing — nothing written, no Stripe intent. A started-but-not-ended programme stays open. Rule: src/lib/programmes/bookability.ts
409 late_join_closed          block_upfront only (LATE-JOIN-1): the programme has started and its late-join rule closes it — `not_allowed`; or `pro_rata` with no session left to start or an amount under 100p. Refused in the pricing step — nothing written, no Stripe intent.
409 price_changed             block_upfront only (LATE-JOIN-1): `expectedTotalPence` differs from the server's total, or the price is pro-rated and no `expectedTotalPence` was sent. Body: `{ error, totalPence }` (the current total). Nothing written, no Stripe intent.
409 slot_full                 camp only — a selected (session, slot) has no spots left (atomic, pre-charge; body lists the full pairs)
502 payment_init_failed       Stripe PaymentIntent could not be created
500 internal_error            DB failure (rolls back: enrolment soft-failed, provisional user soft-deleted)
```

**Business rules applied:**
- BR-01: Commission read from `platform_config`, added on top of the re-derived coach price (per_session = `price_per_session_pence × n`; block = `block_price_pence`). Client amounts are never trusted.
- BR-18 (LATE-JOIN-1): on the block path the coach price comes from `lateJoinQuote()` (`src/lib/programmes/late-join.ts`) using `group_programmes.late_join_policy` and the non-cancelled session rows. Not started, or `full_price` (default): `block_price_pence`. `pro_rata` after the first session start: `round(block_price_pence × remaining / total)`. A session is gone once its START has passed (Europe/London). The enrolment stores `joined_at_session_number`, `sessions_paid_for` (remaining sessions when pro-rated) and a `late_join_policy` snapshot. Commission and BR-21 then apply to that coach amount unchanged.
- BR-10: All amounts integer pence; Stripe charged `parent_total_pence`.
- BR-12: `enrolment_reference` is `CRK-YYYY-XXXXXX` (random base32).
- Capacity: soft-checked at create; the authoritative atomic guard runs at webhook confirm via `increment_programme_spots()`. A full-at-confirm race logs `MANUAL REFUND NEEDED` (P-00c-ENROL S0 decision 3).
- Funds: same MVP shape as `/api/guest/bookings` — `payment_intents` audit row keyed on `enrolment_id` (not `booking_id`).

### POST /api/parent/programme-enrolments
Authed (signed-in parent) group-programme enrolment checkout — the BUG-79 counterpart of `POST /api/guest/programme-enrolments`, mirroring how `/api/parent/bookings` pairs with `/api/guest/bookings`. Creates a `payment_status='pending'` enrolment attached to the parent's REAL `user_profiles` row (no provisional user is ever created) and a Stripe PaymentIntent; the `payment_intent.succeeded` webhook confirms it exactly as for guest enrolments. Price derivation, capacity, and camp slot reservation are copied 1:1 from the guest route.
**Status: Implemented — BUG-79**
**Auth: Parent role + `parent_profiles` row (requireParentContext — 401/403/404). Money writes use the service-role client.**

**Request:** the guest route's body **without** the `guest` block:
```json
{
  "coachId": "uuid",
  "programmeId": "uuid",
  "paymentType": "per_session",
  "selectedSessionIds": ["uuid", "uuid.1"],
  "participantName": "Yuwin",
  "participantAge": 10,
  "idempotencyToken": "client-generated-uuid"
}
```
`child_profile_id` / `player_profile_id` are stored as `null` — child-profile selection for enrolments is P-12 scope. `participantName` is the roster snapshot, as on the guest route.

**Response 200:** same shape as the guest route (`clientSecret`, `enrolmentReference`, `enrolmentId`). Retries with the same `idempotencyToken` return the existing enrolment + intent only when that enrolment belongs to the caller (a foreign token burns to a per-enrolment key).

**Error responses:** the guest route's table, plus `401 Unauthorised` / `403 Forbidden — parent role required` / `404 Parent profile not found` from the auth gate. Rollback soft-fails the enrolment only — `user_profiles` is never touched.

**Confirmation email:** the enrolment webhook sends to `guest_email` / `guest_name` PaymentIntent metadata; this route fills those from the SESSION (auth user email + profile `full_name`), never from the client body, so the webhook and email system are unchanged.

**Page-level routing:** `/book/[coachId]/programmes/[programmeId]` detects a signed-in parent server-side (same `loadAuthedCheckout` gate as `/book/[coachId]`) and `GuestEnrolmentFlow` POSTs here instead of the guest route. Guests and signed-in non-parents keep the guest path unchanged.

---

### GET /api/bookings
Get bookings for the authenticated user.

**Query params:**
```
status    'confirmed' | 'completed' | 'cancelled_parent' | 'cancelled_coach'
role      'parent' | 'player' | 'coach'
page      integer
```

---

### GET /api/bookings/[id]
Get a single booking's full details.

---

### POST /api/bookings/[id]/cancel
Cancel a booking.

**Request:**
```json
{ "reason": "Optional cancellation reason" }
```

**Business rules:**
- BR-04: Refund logic based on who cancels and when

**Response 200:**
```json
{
  "booking": { "status": "cancelled_parent", ... },
  "refund": { "amount_pence": 6600, "status": "pending" }
}
```

---

### POST /api/bookings/[id]/complete
Coach marks a session as complete.

**Response 200:** Updated booking + triggers review request notification

---

## Payment Routes

### Stripe Webhook
See **`## Webhook Routes → POST /api/webhooks/stripe`** below. (The path `/api/payments/webhook` was a pre-CF planning placeholder; the real endpoint lives at `/api/webhooks/stripe`. The events that planning entry listed — `payment_intent.succeeded`, `payment_intent.payment_failed`, `transfer.created`, `customer.subscription.updated` — are NOT implemented yet; they will land when the booking-payments work begins.)

---

### GET /api/payments/connect/onboard
Returns the authenticated coach's current Stripe Connect status.

**Auth:** Required (coach session)

**Response 200 — no account linked:**
```json
{ "connected": false }
```

**Response 200 — account linked:**
```json
{
  "connected": true,
  "charges_enabled": true,
  "payouts_enabled": true,
  "details_submitted": true,
  "bank_name": "Monzo Bank",
  "bank_last4": "5678"
}
```

`bank_name` / `bank_last4` (BUG-45): the coach's real payout destination from
Stripe `external_accounts` — the `default_for_currency` bank account, falling
back to the first bank account; both `null` when onboarding hasn't attached a
bank account yet. Only the bank name and last4 ever leave this route — never
full account or routing numbers. Consumed by the Get Paid page
(`src/components/coach/GetPaid.tsx`), which shows truthful fallbacks
("Payouts via Stripe" / "Connected via Stripe") when null.

**Errors:** 401 Unauthorised, 404 coach profile not found, 500 internal

---

### POST /api/payments/connect/onboard
Creates a Stripe Express account (if not already linked) and returns an
account link URL to redirect the coach through Stripe onboarding.
On subsequent calls, generates a fresh account link for the existing account.

**Auth:** Required (coach session)

**Response 200:**
```json
{ "onboarding_url": "https://connect.stripe.com/..." }
```

**Return URLs:**
- Success: `NEXT_PUBLIC_APP_URL/coach/get-paid?success=true`
- Refresh: `NEXT_PUBLIC_APP_URL/coach/get-paid?refresh=true`

**Errors:** 401 Unauthorised, 404 coach profile not found, 500 internal

---

### POST /api/subscriptions/upgrade
Upgrade coach to Premium subscription.

**Request:**
```json
{ "billing_period": "monthly" | "annual" }
```

---

## Review Routes

### POST /api/reviews
Submit a review after a session.

**Request:**
```json
{
  "booking_id": "uuid",
  "rating": 5,
  "comment": "Excellent coach, very patient."
}
```

---

### GET /api/coaches/[id]/reviews
Get all reviews for a coach.

---

### GET /api/coaches/earnings
Returns earnings summary, payout history and the unified transaction list for the authenticated coach.
**Status: Implemented — CD-09-api, extended C-PAY-05 / C-PAY-06 / TECH-06 (programme-enrolment payouts)**
**Auth: Required (coach session)**

**Response 200:**
```json
{
  "summary": {
    "total_earned_pence": 245000,
    "pending_pence": 5500,
    "this_month_pence": 82500,
    "last_month_pence": 77500,
    "in_clearance_pence": 6000,
    "currency": "GBP"
  },
  "payouts": [
    {
      "id": "uuid",
      "booking_id": "uuid",
      "booking_reference": "CRK-2026-0012",
      "session_date": "2026-04-10",
      "session_type": "individual",
      "coach_price_pence": 5586,
      "amount_pence": 5500,
      "currency": "GBP",
      "status": "paid",
      "scheduled_at": "2026-04-12T10:00:00Z",
      "processed_at": "2026-04-12T10:05:00Z"
    },
    {
      "id": "uuid",
      "booking_id": null,
      "enrolment_id": "uuid",
      "booking_reference": "CRK-2026-E00001",
      "session_date": "2026-10-16",
      "session_type": "programme",
      "coach_price_pence": 13500,
      "amount_pence": 13277,
      "currency": "GBP",
      "status": "paid",
      "scheduled_at": "2026-10-16T09:30:00Z",
      "processed_at": "2026-10-16T10:05:00Z"
    }
  ],
  "transactions": [
    {
      "id": "uuid",
      "status": "in_clearance",
      "session_date": "2026-04-14",
      "booking_reference": "CRK-2026-0015",
      "participant_name": "Aarav Shah",
      "coach_price_pence": 6000,
      "fee_pence": null,
      "net_pence": 6000,
      "currency": "GBP",
      "payout_eligible_at": "2026-04-16T10:00:00Z",
      "scheduled_at": null,
      "processed_at": null,
      "held_reason": null,
      "failure_reason": null
    },
    {
      "id": "uuid",
      "status": "transferring",
      "session_date": "2026-10-16",
      "booking_reference": "CRK-2026-E00001",
      "participant_name": "Aarav Shah",
      "coach_price_pence": 13500,
      "fee_pence": 223,
      "net_pence": 13277,
      "currency": "GBP",
      "payout_eligible_at": null,
      "scheduled_at": "2026-10-16T09:30:00Z",
      "processed_at": "2026-10-16T10:05:00Z",
      "held_reason": null,
      "failure_reason": null,
      "kind": "programme",
      "programme_name": "Summer Cricket Camp"
    }
  ]
}
```

**Notes:**
- `summary.total_earned_pence` — lifetime sum of all `paid` payouts (BR-03: coach receives full `amount_pence`). **BUG-50:** `paid` = the C-PAY-02 Stripe transfer to the coach's connected account succeeded (Decision T-20); `processed_at` is that moment. A payout therefore lands in this box, the This month box and the list as `paid` in the same cron run that transferred it.
- `summary.pending_pence` — sum of payouts with status `pending` or legacy `processing` (not displayed by the Earnings page)
- `summary.this_month_pence` — paid payouts where `processed_at` ≥ first day of current UTC month
- `summary.last_month_pence` — paid payouts in the prior calendar month
- `summary.in_clearance_pence` — C-PAY-06: gross sum of completed bookings still inside the BR-03 hold window with no active payout row
- `payouts` — max 50 rows, ordered by `scheduled_at DESC`, joined to bookings for reference/date/type. **TECH-06:** a programme-enrolment payout (`payouts.enrolment_id` set, `booking_id` null — migration 056) is joined to `group_programme_enrolments` instead: `enrolment_id` present, `booking_reference` = the enrolment reference, `session_date` = the enrolment's payment-confirmation date (`updated_at`), `session_type` = `"programme"`, `coach_price_pence` = `coach_amount_pence`. Booking items carry no `enrolment_id` key — their shape is unchanged.
- `coach_price_pence` — C-PAY-05: gross session price from the booking; `null` if the booking row is missing. The Stripe fee is not stored — C-PAY-02 writes `amount_pence = coach_price_pence − actual Stripe fee`, so clients derive the fee as `coach_price_pence − amount_pence`
- `transactions` — C-PAY-06: unified list, newest `session_date` first. In-clearance bookings (completed, `payout_eligible_at > now()`, no payout row with status `processing`/`paid`/`held` — PostgREST anti-join) carry the gross as `net_pence` with `fee_pence: null`; payout rows carry the real net and derived fee. `status`: `in_clearance` | `transferring` (payout `pending`, or legacy `processing` — BUG-50) | `paid` (transfer to the coach's Stripe account succeeded) | `failed` | `on_hold` (payout `held`)
- `participant_name` — coalesce of `child_profiles.full_name` → player's `user_profiles.full_name` → `bookings.participant_name` (migration-035 guest snapshot) → `"Player"`. Programme rows: `group_programme_enrolments.participant_name` (checkout snapshot) → `"Participant"`
- **TECH-06 programme rows in `transactions`:** `kind: "programme"` and `programme_name` (`group_programmes.title`, `null` if unreadable) are present ONLY on programme-enrolment payouts; booking and in-clearance rows carry neither key. `booking_reference` holds the enrolment reference, `payout_eligible_at` is `null` (no hold, BR-03 / T-16), fee is derived exactly as for bookings. Held and failed states map identically. The page labels these rows "Programme · <programme_name>". Rendered whether or not `PAYOUTS_ENROLMENTS_ENABLED` is on — the page only shows what exists in `payouts`.
- **Deploy-order tolerance:** if `payouts.enrolment_id` does not exist yet (code deployed before migration 056), the route retries the payouts query with the pre-TECH-06 column list, so booking payouts keep rendering. Coach RLS: enrolment details come from `group_programme_enrolments_select_coach`; the programme title comes through the coach's own-programmes SELECT policy on `group_programmes`, so it reads for draft, completed and cancelled programmes too.
- All money values in pence integers — never decimals

**Errors:** 401 Unauthorised, 403 coach role required, 404 coach profile not found, 500 `Failed to fetch earnings` / `Failed to fetch booking details` / `Failed to fetch enrolment details`

---

## Notification Routes

### PATCH /api/notifications/preferences
Update notification preferences for the authenticated user.

### GET /api/notifications
Get in-app notifications for the authenticated user.

### PATCH /api/notifications/[id]/read
Mark a notification as read.

### POST /api/notifications/test
Send a test email to the authenticated user. Development/staging use only.

**Auth:** Required

**Request body:**
```json
{ "type": "booking_confirmation" | "new_booking" }
```

**Response:**
```json
{ "success": true, "sentTo": "user@example.com", "type": "booking_confirmation" }
```

Sends a dummy email via Resend to verify delivery. Uses fixed stub data (coach "Test Coach", sport "Cricket", £55.00 parent total / £50.00 coach earnings).

---

## Webhook Routes

### POST /api/webhooks/stripe
Receive and process Stripe webhook events. Handles `account.updated`, `payment_intent.succeeded`, `payment_intent.payment_failed`, and `payment_intent.canceled`; every other event type is acknowledged with 200 and ignored.
**Status: Implemented — BUG-STRIPE-ONBOARDING-COMPLETE-WIRING + P-00c-API + BUG-13b**
**Auth: Stripe signature (no Crikly auth — `STRIPE_WEBHOOK_SECRET` is the trust root)**

**Headers:**
```
stripe-signature   required — verified against STRIPE_WEBHOOK_SECRET
```

**Body:** raw JSON event payload — must NOT be re-serialised before signature verification. The route reads `await request.text()` and passes the unmodified bytes to `stripe.webhooks.constructEvent`.

**Events handled:**

| `event.type` | Action |
|---|---|
| `account.updated` | Computes `isComplete = charges_enabled && payouts_enabled` from `event.data.object` (Stripe.Account) and `UPDATE coach_profiles SET stripe_onboarding_complete = isComplete WHERE stripe_account_id = account.id`. Both directions written, so a Stripe-side capability revocation flips the flag back to `false`. |
| `payment_intent.succeeded` | Branches on metadata. **Programme enrolment (P-00c-ENROL):** `metadata.enrolment_id` present → sets `payment_intents.status = 'succeeded'`, then calls `confirm_programme_enrolment()` (migration 041, BUG-15) — ONE transaction that flips `payment_status` `pending → succeeded` AND claims the spot (**camps** → `confirm_camp_slot_spots()` per BUG-23 ruling 3; **regular** → `increment_programme_spots()`); `{confirmed:false}` = redelivery no-op; `{spot_claimed:false}` = a durable `payment_alerts` (needs_refund) row was written in the same transaction, the **confirmation email is suppressed**, and the ops email fires. Otherwise sends `sendProgrammeConfirmation` — for camps the email lists the exact slots bought (`sessionLines`: "Tue 4 Aug — Morning (9:00am – 12:00pm)"). **1-to-1 booking (P-00c-API):** `metadata.booking_id` → `UPDATE bookings SET status = 'confirmed', messaging_unlocked = true WHERE id = booking_id AND status = 'pending_payment'` (BR-06, BR-07), then `sendBookingConfirmation`; the succeeded-after-release restore-conflict path writes a `payment_alerts` (restore_conflict) row and suppresses the email. Email failure is swallowed and never affects the response. |
| `payment_intent.payment_failed` | Sets `payment_intents.status = 'failed'` with `stripe_error_code` / `stripe_error_message`. A booking stays `pending_payment` — for Crikly's card-only intents a failed attempt is retryable, never definitive (BUG-13b); the update also bumps the audit row's `updated_at`, which the reaper reads as activity so a retrying payer keeps their slot. A programme enrolment is marked `payment_status = 'failed'` (only while still `pending`). Truly abandoned rows are released by `GET /api/cron/release-expired-bookings`. |
| `payment_intent.canceled` | **BUG-13b.** Definitive — a cancelled intent can never be charged. Sets `payment_intents.status = 'failed'` / `stripe_status = 'canceled'` (never downgrading a `succeeded` row). Booking intents: **releases the slot** — soft-deletes the booking (`deleted_at` + `cancelled_at` + `cancellation_reason = 'payment_intent_cancelled'`, status stays `pending_payment`) scoped to live `pending_payment` rows (idempotent), and soft-deletes the provisional guest profile. Enrolment intents: audit mark only (`payment_status = 'failed'` while `pending`) — a pending enrolment holds no spot. |
| any other | `console.info` log only, no DB writes, returns 200. |

**Succeeded-after-release backstop (BUG-13b):** if `payment_intent.succeeded` arrives for a booking the release path already freed (soft-deleted, status still `pending_payment`, release `cancellation_reason`), the handler restores it — undelete + `confirmed` + email; the migration-034 partial unique index re-checks on UPDATE so Postgres arbitrates whether the slot is still free. If restore fails (23505 — slot re-booked), it logs `MANUAL REFUND NEEDED` loudly. Unreachable by design (the reaper cancels the intent before releasing); auto-refund deferred to Phase 2 hardening.

**Response 200:** `{ "received": true }` — processed, replayed (ledger hit), in-flight duplicate, poison-bounded, unhandled type, or a PERMANENT handler outcome (durable `payment_alerts` row wherever money needs a human — BUG-15 refund policy B).

**Response 500 (BUG-15):** TRANSIENT failure — the `stripe_webhook_events` ledger is unavailable (returned before any side effect) or a handler hit a transient DB error (`RetryableWebhookError`). Stripe redelivers within its ~72h window; every handler is idempotent under redelivery (status-scoped writes + the atomic `confirm_programme_enrolment`). Events failing repeatedly are poison-bounded at 8 attempts: marked processed + a `payment_alerts` (webhook_poisoned) row — never silently lost.

**Idempotency ledger:** every event that passes signature verification is recorded in `stripe_webhook_events` (docs/03 §7.4) BEFORE any handler runs — replays return 200 immediately; rows older than 30 days are pruned by the reaper cron.

**Response 400:**
- Missing `stripe-signature` header.
- Signature verification fails (`stripe.webhooks.constructEvent` threw).
- `request.text()` failed to read the body.

**Response 500:** `STRIPE_WEBHOOK_SECRET` is not set in the runtime environment. Configuration error — Stripe will retry until the env is fixed.

**Setup notes:**
- The endpoint must be registered in the Stripe Dashboard for both **test** and **live** modes (Developers → Webhooks → Add endpoint). Subscribe to `account.updated`, `payment_intent.succeeded`, `payment_intent.payment_failed`, and `payment_intent.canceled` (BUG-13b) — every event is a billable round-trip.
- Webhook receivers have no Crikly user session — the route uses `createAdminClient()` to write to `coach_profiles`; ownership is implicit in the `stripe_account_id` match.
- **Card data is never touched.** This route only reads booleans (`charges_enabled`, `payouts_enabled`) from `Stripe.Account`. PCI scope unchanged.
- Local testing: `stripe listen --forward-to localhost:3000/api/webhooks/stripe` + `stripe trigger account.updated`.

### POST /api/webhooks/stripe-connect
Receive and process Stripe webhook events from **connected accounts** (coach Stripe accounts). Handles `account.updated`; acknowledges `transfer.created`, `transfer.failed`, `payout.created`, `payout.paid`, and `payout.failed` with a log-only 200; every other event type is acknowledged with 200 and ignored. **BUG-50 / Decision T-20:** these money events never drive `payouts.status` — a payout row becomes `paid` in the C-PAY-02 cron when the synchronous `stripe.transfers.create` succeeds. `payout.*` here are the coach's own Stripe-balance → bank payouts (`po_` ids, not stored); `transfer.*` are platform-account events that Stripe does not deliver to a Connect endpoint; `transfer.failed` is not an event type in the current API and is kept only so a stray legacy delivery is acknowledged.
**Status: Implemented — BUG-44**
**Auth: Stripe signature (no Crikly auth — `STRIPE_CONNECT_WEBHOOK_SECRET` is the trust root; never `STRIPE_WEBHOOK_SECRET`)**

**Headers:**
```
stripe-signature   required — verified against STRIPE_CONNECT_WEBHOOK_SECRET
```

**Body:** raw JSON event payload — must NOT be re-serialised before signature verification. The route reads `await request.text()` and passes the unmodified bytes to `stripe.webhooks.constructEvent`.

**Events handled:**

| `event.type` | Action |
|---|---|
| `account.updated` | Computes `isComplete = charges_enabled && payouts_enabled` from `event.data.object` (Stripe.Account) and `UPDATE coach_profiles SET stripe_onboarding_complete = isComplete WHERE stripe_account_id = account.id`. Both directions written, so a Stripe-side capability revocation flips the flag back to `false` (BUG-44 ruling A — identical semantics to the platform route's handler; `details_submitted` alone is NOT sufficient). Zero matching rows is an info-log no-op (env mismatch / soft-deleted coach). |
| `transfer.created` / `transfer.failed` / `payout.created` / `payout.paid` / `payout.failed` | `console.info` log only (event type, `event.account`, object id), no DB writes, returns 200. |
| any other | `console.info` log only, no DB writes, returns 200. |

**Response 200:** `{ "received": true }` — processed, log-only, or unhandled type.

**Response 400:** missing `stripe-signature` header; signature verification failed; body read failed.

**Response 500:** `STRIPE_CONNECT_WEBHOOK_SECRET` (or the Stripe API key) is not set — configuration error; or the `account.updated` DB update hit a transient failure — Stripe redelivers, and the boolean write is idempotent so retries are always safe.

**Idempotency (BUG-44 ruling B):** no `stripe_webhook_events` ledger on this route for Block 0 — the only DB write is an idempotent boolean update, so redeliveries are harmless by construction. Adopting the shared ledger is a logged follow-up.

**Setup notes:**
- Register in the Stripe Dashboard (Tekly Solutions, `acct_1TF06pPDhbWKSHdt`) as a **Connect** endpoint — "Listen to events on Connected accounts" — for both test and live modes. Subscribe to `account.updated`, `transfer.created`, `transfer.failed`, `payout.created`, `payout.paid`, `payout.failed`.
- Webhook receivers have no Crikly user session — the route uses `createAdminClient()`; ownership is implicit in the `stripe_account_id` match.
- **Card data is never touched.** PCI scope unchanged.
- Local testing: `stripe listen --forward-connect-to localhost:3000/api/webhooks/stripe-connect --project-name tekly` (prints the `whsec_...` for `STRIPE_CONNECT_WEBHOOK_SECRET` in `.env.local`).
- Follow-up (logged in BUG-44 Step 0): remove the platform route's duplicate `account.updated` handler once this endpoint is live.

---

## Cron Routes

### GET /api/cron/release-expired-bookings
The `pending_payment` reaper (BUG-13b). Releases guest bookings whose checkout was abandoned with no definitive Stripe signal, so their slots stop blocking the public calendar and the write side.
**Status: Implemented — BUG-13b**
**Auth: `Authorization: Bearer $CRON_SECRET`** — Vercel sends this automatically for cron invocations when the env var is set; 401 otherwise, 500 if `CRON_SECRET` is unconfigured.

**Schedule:** `*/10 * * * *` via `vercel.json`. Repo config only — activates when deployed with `CRON_SECRET` set (Lasith-owned). Local testing: `curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/release-expired-bookings`.

**TTL policy (BUG-13b Step 0, soft TTL tightened to 15 min pre-push by Lasith):** soft TTL 15 min from booking creation; 15 min activity grace on `payment_intents.updated_at` (an actively retrying payer is never reaped); 2 h hard cap after which even `processing`/`requires_action` intents get a cancel attempt. Batch cap 50 rows/run, oldest first.

**Race safety — cancel-first arbitration:** a row is released ONLY after `stripe.paymentIntents.cancel()` succeeds (a cancelled intent can never be charged). A PI found `succeeded` is never released (loud log — webhook delivery problem). A refused cancel (raced to success) skips the row. Bookings with no `payment_intents` row (creation crashed mid-flight; the intent's secret never left the server) release directly.

**Release:** soft delete + `cancellation_reason = 'expired_pending_payment'` (see `src/lib/booking/release.ts`) + provisional guest profile soft-deleted alongside. Frees the slot atomically across the migration-034 unique index, the public calendar read, and the write-side commitments guard.

**Response 200:** `{ "checked": n, "released": n, "skipped_active": n, "skipped_stripe": n, "errors": n, "claims_reconciled": n, "ledger_pruned": n }` — `claims_reconciled` (BUG-19 P2) counts drift-released coach_time_claims (expected 0); `ledger_pruned` (BUG-15) counts stripe_webhook_events rows older than 30 days deleted this run.

**Phase 2 (BUG-19):** `coach_time_claims` expiry joins this route as a second sweep — same cadence, same cancel-first arbitration for money-bearing holds.

### GET /api/cron/auto-complete-sessions
Session auto-completion (C-PAY-01). Flips confirmed bookings to `completed` once the session has been over for `platform_config.default_autocomplete_delay_hours` (default 2), stamping `completed_at = now()` and `payout_eligible_at = now() + platform_config.default_payout_delay_hours` (BR-03). This transition is the trigger the C-PAY-02 payout transfer job acts on.
**Status: Implemented — C-PAY-01**
**Auth: `Authorization: Bearer $CRON_SECRET`** — same pattern as the reaper; 401 otherwise, 500 if `CRON_SECRET` is unconfigured.

**Schedule:** `0 * * * *` (hourly) via `vercel.json`. Repo config only — activates when deployed with `CRON_SECRET` set (Lasith-owned). Local testing: `curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/auto-complete-sessions`.

**Mechanics:** all logic lives in the DB function `auto_complete_due_bookings()` (migration 044) — one atomic set-based UPDATE; eligibility uses UK wall-clock (`(session_date + session_end_time) AT TIME ZONE 'Europe/London'`, DST-proof); both delay values are read from `platform_config` inside the function (never hardcoded). Idempotent: only `status = 'confirmed' AND deleted_at IS NULL` rows match, so re-runs and overlapping fires are no-ops. No cancelled, no_show, pending_payment, or already-completed booking is ever touched.

**Response 200:** `{ "completed": n }`. **Response 500:** `{ "error": "internal_error" }` (RPC failure — safe to retry next run).

### GET /api/cron/process-coach-payouts
The coach payout transfer job (C-PAY-02, extended by TECH-06). Moves money owed to coaches from the platform Stripe account to their Connect account for two kinds of payable: a **booking** once it is `completed` and `payout_eligible_at <= now()` (BR-03 48h clock, stamped by C-PAY-01), and — behind the `PAYOUTS_ENROLMENTS_ENABLED` flag — a **programme enrolment** (`group_programme_enrolments`) as soon as its parent payment succeeded (BR-03 / T-16: no hold).
**Status: Implemented — C-PAY-02; enrolments TECH-06 (flag-gated)**
**Auth: `Authorization: Bearer $CRON_SECRET`** — same pattern as the other crons; 401 otherwise, 500 if `CRON_SECRET` is unconfigured.

**Schedule:** `5 * * * *` (hourly at :05 — five minutes after C-PAY-01's completion pass) via `vercel.json`. Repo config only — activates when deployed with `CRON_SECRET` set (Lasith-owned). Local testing: `curl -H "Authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/process-coach-payouts`.

**Feature flag (TECH-06):** `PAYOUTS_ENROLMENTS_ENABLED` — Lasith-owned on Vercel. Unset / anything but `true`: the real run never queries enrolment tables and its booking behaviour, queries and response are byte-identical to pre-TECH-06. The read-only dry-run modes are the one exception: they list enrolment candidates even while the flag is off, so the listing can be approved before the flag is flipped. **Deploy order: apply migration 056 to an environment BEFORE deploying this code to it**, and switch the flag on only after the dry-run listing (below) has been approved.

**Selection (starvation-proof):** no query can return settled work. Bookings: (A) discovery — completed bookings with `payout_eligible_at <= now()` and NO payout row yet (PostgREST anti-join `payouts!left` + is-null); (B) work queue — payout rows `status IN ('pending','held') OR (failed AND retry_count < 5)` due by `scheduled_at`, booking embedded `!inner` (which also excludes enrolment rows). Enrolments, flag on only: (C) discovery — `payment_status='succeeded'`, `payment_type='platform'`, `status <> 'cancelled'`, programme live (not cancelled / soft-deleted), NO payout row yet, and no open `payment_alerts` row of kind `needs_refund`; (B2) work queue — same status predicate over rows with `enrolment_id` set, enrolment embedded `!inner`. Each capped at 50; merged (queue rows win) and processed oldest money first.

**Amount (BR-21):** gross − `balance_transaction.fee`, the ACTUAL Stripe fee expanded off the succeeded PaymentIntent's `latest_charge` — never estimated. Gross = `bookings.coach_price_pence` or `group_programme_enrolments.coach_amount_pence`. If the fee ≥ gross the row is skipped loudly with no payout row written — admin must resolve. An enrolment with no, or more than one, succeeded `payment_intents` row is an error: nothing is paid, investigate.

**Idempotency (one payable never receives two transfers):** payout row written BEFORE the transfer fires (write-intent-first); `payouts.booking_id` UNIQUE (migration 045) and `payouts.enrolment_id` UNIQUE (migration 056, exactly one of the two set) — one row per payable. The `transfers.create` idempotency key is **fresh per attempt**: the row UUID for the first attempt, then `<uuid>:<retry_count>` (Stripe caches a response, including a 4xx error, per key for ~24h, so a constant key made a failed attempt unrecoverable for a day). Double payment is prevented without a constant key: rows already `paid` (or legacy `processing`) are never selected or fired and every failure/deferral write is guarded by `.eq('status', <status read>)`; a pre-existing row that already carries `stripe_transfer_id` NEVER calls `transfers.create` again (the transfer is retrieved read-only and adopted; if it cannot be retrieved the row is errored and nothing fires); a pre-existing row with no transfer id is reconciled on EVERY attempt against `transfers.list({ transfer_group, destination })` matched on `source_transaction` = the parent's charge or `metadata.payout_id`, adopting any existing transfer; the same lookup runs immediately after an unknown-outcome error (connection error, timeout, 5xx) before the row is marked failed; and two overlapping runs read the same `retry_count`, so they send the same key and Stripe deduplicates them.

**Pre-transfer re-read (enrolments, TECH-06):** immediately before `transfers.create` the enrolment is re-read; if it is no longer payable (cancelled, refunded, programme cancelled/deleted, open `needs_refund` alert, row missing) the payout row is parked — `status='failed'`, `failure_reason='enrolment_not_payable: <reason>'`, `retry_count=5` — and no transfer fires. Resolution belongs to the manual refund flow (REQ-C-056 / BR-17, not built).

**Transfer:** `stripe.transfers.create` with `destination` = coach Connect account, `transfer_group` = `booking_reference` (bookings) or `enrolment_reference` / `ENROL-<uuid>` when null (enrolments), `source_transaction` = the charge id (draws from the charge's balance, preventing insufficient-platform-balance failures), metadata `booking_id` or `enrolment_id` + `payout_id`. New enrolment rows get `scheduled_at` = the enrolment's payment-confirmation time (`updated_at`).

**Held contract (C-PAY-03, migration 043):** no `stripe_account_id` → `status='held'`/`no_stripe_account`; onboarding incomplete → `held`/`stripe_onboarding_incomplete`. A hold is not a failure (no `retry_count`, no `failure_reason`). Held rows re-evaluate every run at zero Stripe cost; release (held → pending, `held_reason` cleared in the same UPDATE) and transfer happen in the same run once Stripe is ready. Applies identically to booking and enrolment rows.

**Failure handling:** per-row isolation — a Stripe failure marks that row `failed` (`failure_reason`, `retry_count`+1) and the loop continues; failed rows retry hourly up to 5 attempts, then park (excluded from the queue so they can't crowd it) with a loud `parked` count logged every run for manual investigation. **Platform-balance deferral (TECH-06):** `source_transaction` lets a transfer succeed only while the parent's charge is unsettled; once settled it draws on the platform's available balance, so a `balance_insufficient` error is a deferral, not a failure — the row goes back to `pending` with `failure_reason` `balance_insufficient: …` and `retry_count`+1 (fresh key next time), is counted under `deferred`, never parks, and is retried hourly until the balance covers it. The coach keeps seeing "Transferring".

**Success write (BUG-50, Decision T-20):** `stripe.transfers.create` is synchronous — it returns a Transfer or throws; a Transfer has no `status` field and no pending state. On return (and when the ghost guard adopts a pre-existing transfer) the job writes `status='paid'`, `stripe_transfer_id`, `processed_at=now()`, `failure_reason=null` in one UPDATE. "Paid" means the money is in the coach's Stripe connected-account balance; Stripe pays it on to their bank on the coach's own payout schedule, which Crikly does not track (`payout.*` Connect events stay log-only). Before BUG-50 this write set `'processing'` and nothing ever promoted it, so every transferred payout read "Transferring" forever; `'processing'` is now a legacy value that nothing writes. Both skip guards (real run and dry-run) treat `paid` and legacy `processing` as settled, so neither can ever be fired again; the dry-run reports them as `would: 'skip'`, `reason: 'already_paid'` / `'already_processing'`. Un-parking a genuinely failed row after its cause is fixed: `UPDATE payouts SET status='pending', failure_reason=NULL WHERE id=… AND status='failed' AND retry_count>=5 AND stripe_transfer_id IS NULL` (leave `retry_count` so the next key is fresh). If the `needs_refund` alert lookup fails, enrolments are deferred for that run (fail closed) and bookings proceed.

**Dry-run (TECH-06):** `?dry_run=1` — runs the selection queries only and lists what the job would do; Stripe fee ESTIMATED (1.5% + 20p on the amount charged, labelled `fee_source: 'estimated'`); no Stripe call, no write. `?dry_run=stripe` — same, but reads the ACTUAL fee per candidate via a read-only `paymentIntents.retrieve` (`fee_source: 'stripe'`). Both return before the transfer loop; the dry-run code only receives `paymentIntents.retrieve`, so it cannot create or list transfers. Both list enrolment candidates **even when `PAYOUTS_ENROLMENTS_ENABLED` is off** (preview before flipping); `enrolments_enabled` in the response always reports the real flag, not the preview. Any other value → 400 `invalid_dry_run`. Response: `{ dry_run, enrolments_enabled, fee_source, candidates: [{ kind, id, reference, coach_profile_id, stripe_account_connected, stripe_onboarding_complete, gross_pence, currency, fee_pence, fee_source, net_pence, charge_settled, charge_available_on, funding, existing_payout, would: 'transfer'|'hold'|'skip'|'adopt_or_transfer'|'error', reason }], excluded_enrolments: [{ id, reference, reason }], parked, platform_available_pence, total_needed_from_available_pence, shortfall_pence }`. In `stripe` mode the balance fields are filled from one read-only `balance.retrieve`: per candidate `funding` is `covered_by_pending_charge` (the parent's charge has not settled; no available funds needed) or `needs_available_funds` (charge settled); `total_needed_from_available_pence` sums `net_pence` over would-transfer candidates that need available funds and `shortfall_pence` is that total minus the platform's available balance, floored at 0 (`null` if the balance read failed). In `1` mode all of these are `null`.

**Response 200:** `{ "checked": n, "transferred": n, "adopted": n, "released": n, "held": n, "failed": n, "deferred": n, "skipped": n, "errors": n, "parked": n }` — the same keys with the flag on or off; enrolment items increment the same counters. `deferred` (TECH-06) counts balance-insufficient deferrals. **Response 500:** `{ "error": "internal_error" }` (candidate/batch query failure — safe to retry next run).

---

## Admin Routes

All admin routes require `admin` role with appropriate permission level.

### GET /api/admin/coaches/[id]/approve — PILOT
**Auth: `?secret=` query param — timing-safe comparison against server-only
`ADMIN_APPROVE_SECRET`. No admin session, no expiry.**

One-click coach approval, linked from the review-notification email (Email B,
founder inbox only). GET is deliberately side-effect-free — email link
scanners auto-fetch hrefs — and renders an HTML confirmation page whose
single button POSTs back to the same URL. Responses are minimal HTML pages,
not JSON.

- Wrong/missing secret, unknown coach, or never-submitted (draft) coach → 403
  "Invalid link" (secret is checked before any DB read)
- `stripe_onboarding_complete=false` → 409 (C-PAY-03 guard — never approve a
  coach without a payout destination)
- Already live → 200 "Already approved" (no form)

### POST /api/admin/coaches/[id]/approve — PILOT
Re-runs the full GET verification (never trusts the rendered page), then sets
`coach_profiles.is_profile_live=true` and sends the "profile live" email
(Email C) to the coach. Idempotent — a repeat POST returns the already-
approved page without re-writing or re-emailing. Uses the service-role client
(documented justification: single UPDATE of one row, gated on the secret;
the clicker has no Supabase session).

Pilot code isolation: logic lives in `src/lib/pilot/` — end of pilot deletes
that directory plus this route.

### GET /api/admin/dashboard
Platform overview metrics.

### GET /api/admin/users
List all users. Supports filtering and search.

### PATCH /api/admin/users/[id]/suspend
Suspend a user account.

### GET /api/admin/dbs-verifications
List pending DBS verification requests.

### PATCH /api/admin/dbs-verifications/[id]
Approve or reject a DBS verification.

### POST /api/admin/refunds
Issue a manual refund for a dispute.

### GET /api/admin/disputes
List all disputes.

### PATCH /api/admin/disputes/[id]
Update a dispute status and resolution.

---

## Adding New Routes

When adding a new route:
1. Add it to this document in the same commit
2. Include: method, path, request body, response, business rules applied
3. Write integration tests in `src/app/api/[route]/route.test.ts`
4. Tag: `docs(api): add [route name] v[version]`

---

*Crikly API Reference v1.0 — March 2026*
*Placeholder — routes documented as they are built.*
*Every new route must be added here before merging to develop.*
