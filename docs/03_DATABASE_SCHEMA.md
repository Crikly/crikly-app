# Crikly — Database Schema

**Version:** 1.13
**Last Updated:** 30 November 2026
**Changed:** LATE-JOIN-1 (migration 057) — `group_programmes.late_join_policy` (coach's late-join rule, default `full_price`) and `group_programme_enrolments.late_join_policy` (snapshot at purchase) added; `late_joining_allowed` deprecated; `joined_at_session_number` is now written for block enrolments. Previous: BUG-50 (no migration) — `payouts.status` terminal state is `'paid'`, written by the C-PAY-02 job the moment the synchronous Stripe transfer succeeds (Decision T-20, 21 Oct 2026); `processed_at` is the paid timestamp. `'processing'` is now a LEGACY value (rows transferred before BUG-50) that nothing writes; it stays in the CHECK, in `PAYOUT_STATUSES` and in `PAYOUT_OWED_STATUSES` until corrected by a one-time data fix. Previous: Migration 056 — TECH-06 programme-enrolment payouts: `payouts.booking_id` becomes nullable and `payouts.enrolment_id` (FK → group_programme_enrolments, ON DELETE RESTRICT, UNIQUE `payouts_enrolment_id_key`) is added, with CHECK `payouts_booking_xor_enrolment` so exactly one of the two is set — the `payment_intents_booking_xor_enrolment` pattern from migration 033. Additive, no rewrite; every existing row keeps booking_id. RLS unchanged (coach SELECT keys on coach_profile_id). Apply to an environment BEFORE deploying the TECH-06 code to it. Previous: Migration 055 — RLS fix: `group_programme_enrolments_select_own` compared `booked_by_user_id` (a user_profiles.id) directly to `auth.uid()`, so parents could never read their own enrolments through the RLS client; recreated with the EXISTS-through-`user_profiles.auth_user_id` pattern of migration 0415's `_select_coach` fix. `_update_own` carries the same broken predicate but is DELIBERATELY left untouched (fixing it would newly enable parent-side UPDATE — belongs with the future enrolment-cancel work). Previous: Migration 054 — P-10 schema gap: `bookings.additional_participants` jsonb NULL — group-booking players 2..N as `[{name, age, child_profile_id|null}]`; primary player stays in participant_name/participant_age (back-compat); array-type CHECK only, entry rules app-side (053/AF-H-56 pattern); no FK on child_profile_id (point-in-time snapshot). Previous: Migration 052 — P-04-B guest→account linking: `link_provisional_bookings(p_target_profile_id uuid, p_provisional_profile_ids uuid[])` SECURITY DEFINER RPC (service_role only, FOR UPDATE row-locked) atomically re-points `bookings.booked_by_user_id` + `group_programme_enrolments.booked_by_user_id` from live provisional guest profiles to the new real account and soft-deletes the emptied provisional rows; money columns untouched. Documented in §7 alongside `confirm_programme_enrolment`. Previous: Migrations 047–051 — P-01 Block 1 parent schema foundations. `child_sports` + `player_sports` junction tables with per-sport `skill_level` replace `child_profiles`/`player_profiles` `sport_ids uuid[]` and profile-level `skill_level` (both dropped — zero rows in every environment; REQ-P-015). Optional `gender` on child + player profiles (REQ-P-012/021). `platform_config.adult_age` (default 18) — supersedes `child_transition_age`, which is now DEPRECATED (REQ-P-017/019). DB-level player minimum-age constraint trigger `enforce_player_min_age()` (REQ-P-017). Reviews gain a 24-hour reviewer edit window (`updated_at` column, UPDATE RLS policy, `guard_review_update()` immutable-field trigger; REQ-P-067). GAP-P-06 (To-Do source) deferred to Block 11. Previous: Migration 046 — PILOT-01: `coach_profiles.submitted_for_review_at` (timestamptz NULL) — manual coach approval for the pilot. NULL = draft; set + `is_profile_live=false` = pending Lasith's approval; set + `is_profile_live=true` = live. Backfilled to `updated_at` for already-live coaches; `valid_review_state` CHECK forbids live-without-timestamp; partial index `idx_coach_profiles_pending_review` for the approval queue. Liveness is now granted only by the signed admin approve route (`GET /api/admin/coaches/[id]/approve`). Previous: Migration 045 — Block 0.5 C-PAY-02: `payouts.booking_id` now UNIQUE (`payouts_booking_id_key`; replaces the non-unique index from 006) — one payout row per booking makes the row UUID a stable Stripe transfer idempotency key, so a double transfer is impossible at the DB layer. Previous: Migrations 043 + 044 — Block 0.5. C-PAY-03: `payouts.status` gains 'held' + `held_reason` column (held-payout contract for C-PAY-02); `is_profile_live` gated on Stripe onboarding at the API layer. C-PAY-01: `platform_config.default_autocomplete_delay_hours` (default 2) + `auto_complete_due_bookings()` function — confirmed bookings auto-complete after session end and start the BR-03 payout clock.
**Maintainer:** Lasith Jayarathne
**Single source of truth for all database tables.**

Read this file before touching any database table.
Every migration must update this document in the same commit.

---

## Table of Contents

1. [Design Principles](#1-design-principles)
2. [Module 1 — Identity & Auth](#2-module-1--identity--auth)
3. [Module 2 — Profiles](#3-module-2--profiles)
4. [Module 3 — Platform Config](#4-module-3--platform-config)
5. [Module 4 — Availability & Scheduling](#5-module-4--availability--scheduling)
6. [Module 5 — Bookings](#6-module-5--bookings)
7. [Module 6 — Payments & Payouts](#7-module-6--payments--payouts)
8. [Module 7 — Training Passport & Reviews](#8-module-7--training-passport--reviews)
9. [Module 8 — Subscriptions & Tiers](#9-module-8--subscriptions--tiers)
10. [Module 9 — Notifications & Messaging](#10-module-9--notifications--messaging)
11. [Module 10 — Admin & Governance](#11-module-10--admin--governance)
12. [Entity Relationships](#12-entity-relationships)

---

## 1. Design Principles

```
Every table has: id (uuid), created_at, updated_at
Every table has RLS enabled — no exceptions
Soft deletes only: deleted_at timestamp — never hard DELETE
All prices stored as integers in pence (£9.99 = 999)
Currency stored as ISO code alongside every price field
All timestamps in UTC
UUIDs for all primary keys — never sequential integers
Foreign keys always explicitly defined
No orphaned records — referential integrity enforced
```

---

## 2. Module 1 — Identity & Auth

### 2.1 user_profiles

One row per registered user. Extends Supabase auth.users.

**Purpose:** Stores shared identity data used across all roles.
**Owner:** The user themselves.
**Migration:** 001_create_user_profiles.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| auth_user_id | uuid | YES | — | FK → auth.users(id) ON DELETE CASCADE. Nullable since P-00c-DB — provisional (guest) users have no auth credentials yet |
| full_name | text | NO | — | Display name |
| avatar_url | text | YES | null | Supabase Storage URL |
| phone | text | YES | null | Optional — for SMS Phase 2 |
| whatsapp_number | text | YES | null | Optional — for WhatsApp Phase 3 |
| location_city | text | YES | null | Used as default search location |
| location_postcode | text | YES | null | Used for geo search |
| location_lat | numeric(10,7) | YES | null | Coordinates for distance search |
| location_lng | numeric(10,7) | YES | null | Coordinates for distance search |
| country_code | text | NO | 'GB' | ISO country code |
| active_role | text | YES | null | Currently active role in app; NULL = no role selected yet (Fix-AUDIT-01) |
| auth_provider | text | NO | 'email' | 'email', 'google', 'apple' |
| terms_accepted_at | timestamptz | YES | null | When user accepted T&Cs — required before use |
| deletion_requested_at | timestamptz | YES | null | GDPR right to deletion request |
| deleted_at | timestamptz | YES | null | Soft delete |
| is_provisional | boolean | NO | false | P-00c-DB — marks a guest-created row for the cleanup cron. Provisional rows go through the service-role API only |
| provisional_until | timestamptz | YES | null | P-00c-DB — set to now() + 6 months at the API layer on creation; read by a future cleanup cron |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | Auto-updated |

**RLS Policies:**
- SELECT: Own record only (auth.uid() = auth_user_id)
- INSERT: Own record only
- UPDATE: Own record only
- DELETE: Not permitted (soft delete via deleted_at)
- Public SELECT (live coaches): exposes a row to anonymous clients only when a live coach_profile references it AND is_provisional = false (P-00c-DB hardening — provisional rows never exposed to unauthenticated requests)

**Indexes:**
- auth_user_id_idx (unique — Postgres allows multiple NULLs, so many provisional rows coexist)
- deleted_at_idx (partial — where deleted_at is null)

**Migrations:** 001_create_user_profiles.sql · 20260623120000_provisional_user_support.sql (P-00c-DB: auth_user_id nullable + is_provisional + provisional_until + public-policy guard)

---

### 2.2 user_roles

Tracks which roles a user has activated. One row per role per user.

**Purpose:** Multi-role account support.
**Migration:** 001_create_user_profiles.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| user_profile_id | uuid | NO | — | FK → user_profiles(id) |
| role | text | NO | — | 'parent', 'player', 'coach', 'admin' |
| is_active | boolean | NO | true | Can deactivate a role without deleting |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(user_profile_id, role) — one row per role per user

**RLS Policies:**
- SELECT: Own records only
- INSERT: Own records only
- UPDATE: Own records only

---

## 3. Module 2 — Profiles

### 3.1 parent_profiles

Exists only for users with the 'parent' role.

**Purpose:** Parent-specific data for booking sessions for their children.
**Migration:** 002_create_profiles.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| user_profile_id | uuid | NO | — | FK → user_profiles(id) |
| preferred_sport_ids | uuid[] | YES | null | Array of sport IDs from sports table |
| deleted_at | timestamptz | YES | null | Soft delete |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Own record only
- INSERT: Own record only
- UPDATE: Own record only

---

### 3.2 child_profiles

Children attached to a parent account. Unlimited per parent.

**Purpose:** Stores child details visible to confirmed coaches.
**Migration:** 002_create_profiles.sql; 048 (gender); 050 (sport_ids + skill_level dropped → child_sports)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| parent_profile_id | uuid | NO | — | FK → parent_profiles(id) |
| full_name | text | NO | — | Child's full name |
| date_of_birth | date | NO | — | Used for age gate and adult-age→player transition (`platform_config.adult_age`) |
| gender | text | YES | null | 'male', 'female', 'other', 'prefer_not_to_say' (CHECK). Optional — avatar + confirmed-coach session context, never public (REQ-P-012). Migration 048 |
| medical_notes | text | YES | null | Safety critical — visible to confirmed coaches |
| notes_for_coach | text | YES | null | Context for coaching sessions |
| transition_status | text | NO | 'child' | 'child', 'transition_pending', 'transitioned' |
| transitioned_player_id | uuid | YES | null | FK → player_profiles(id) after transition |
| transition_initiated_at | timestamptz | YES | null | When adult-age birthday transition started |
| passport_privacy | text | NO | 'booking_only' | 'open', 'booking_only', 'private' |
| deleted_at | timestamptz | YES | null | Soft delete |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

> Migration 050: `sport_ids uuid[]` and `skill_level` DROPPED — sport membership and per-sport
> skill now live in `child_sports` (§3.2b). Zero rows existed in any environment at drop time.

**RLS Policies:**
- ALL: Parent only (auth matches parent_profile_id.user_profile_id.auth_user_id)
- SELECT (coach): Only coaches with a confirmed booking for this child

**Indexes:**
- parent_profile_id_idx
- date_of_birth_idx (for birthday transition cron job)

---

### 3.2b child_sports

Sports a child plays, with per-sport skill level. Parent > Child > Sport (REQ-P-015).

**Purpose:** Many-to-many child ↔ sport, carrying per-sport skill. Mirrors coach_sports.
**Migration:** 050_child_sports_player_sports_junctions.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| child_profile_id | uuid | NO | — | FK → child_profiles(id) ON DELETE CASCADE |
| sport_id | uuid | NO | — | FK → sports(id) ON DELETE RESTRICT |
| skill_level | text | NO | — | 'beginner', 'intermediate', 'advanced' (CHECK) |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:** UNIQUE(child_profile_id, sport_id)
**No deleted_at:** managed membership rows, mirrors coach_sports — owner may hard-DELETE.

**RLS Policies:**
- ALL: the child's parent (ownership chain child_profiles → parent_profiles → user_profiles)
- SELECT (coach): only coaches holding a confirmed/completed, non-deleted booking with the child
  (deliberately tighter than the migration-002 child_profiles coach policy)

**Indexes:**
- sport_id_idx (FK support; profile-leading lookups covered by the UNIQUE index)

---

### 3.3 player_profiles

Adult players (`platform_config.adult_age`, default 18+) who book coaching for themselves.

**Purpose:** Player-specific data including their own Training Passport.
**Migration:** 002_create_profiles.sql; 048 (gender); 049 (min-age trigger); 050 (sport_ids + skill_level dropped → player_sports)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| user_profile_id | uuid | NO | — | FK → user_profiles(id) |
| date_of_birth | date | NO | — | Must be `adult_age`+ (default 18) — enforced by `enforce_player_min_age()` constraint trigger (migration 049, REQ-P-017). Was 16+ pre-Block-1 |
| gender | text | YES | null | 'male', 'female', 'other', 'prefer_not_to_say' (CHECK). Optional (REQ-P-021). Migration 048 |
| medical_notes | text | YES | null | Shared with confirmed coaches |
| passport_privacy | text | NO | 'booking_only' | 'open', 'booking_only', 'private' |
| deleted_at | timestamptz | YES | null | Soft delete |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

> Migration 050: `sport_ids uuid[]` and `skill_level` DROPPED — now in `player_sports` (§3.3b).
> Migration 049: `enforce_player_min_age()` — AFTER INSERT/UPDATE OF date_of_birth constraint
> trigger reading `platform_config.adult_age` (SECURITY DEFINER, empty search_path, fail-safe
> default 18 if the config row is missing). Binds ALL write paths including service role.
> Known accepted mismatch: `src/app/api/auth/roles/route.ts` still gates at hardcoded 16 —
> harmless (no code inserts player_profiles yet); Block 3 follow-up to read `adult_age`.

**RLS Policies:**
- SELECT/UPDATE: Own record only
- SELECT (coach): Only coaches with a confirmed booking for this player

---

### 3.3b player_sports

Sports an adult player plays, with per-sport skill level (REQ-P-021).

**Purpose:** Many-to-many player ↔ sport, carrying per-sport skill. Mirrors coach_sports.
**Migration:** 050_child_sports_player_sports_junctions.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| player_profile_id | uuid | NO | — | FK → player_profiles(id) ON DELETE CASCADE |
| sport_id | uuid | NO | — | FK → sports(id) ON DELETE RESTRICT |
| skill_level | text | NO | — | 'beginner', 'intermediate', 'advanced' (CHECK) |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:** UNIQUE(player_profile_id, sport_id)
**No deleted_at:** managed membership rows, mirrors coach_sports — owner may hard-DELETE.

**RLS Policies:**
- ALL: the player themself (ownership chain player_profiles → user_profiles)
- SELECT (coach): only coaches holding a confirmed/completed, non-deleted booking with the player

**Indexes:**
- sport_id_idx (FK support; profile-leading lookups covered by the UNIQUE index)

---

### 3.4 coach_profiles

Verified sports coaches offering sessions.

**Purpose:** All coach-specific data for their public profile and business settings.
**Migration:** 002_create_profiles.sql (+ 027 is_paused, 046 submitted_for_review_at)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| user_profile_id | uuid | NO | — | FK → user_profiles(id) |
| bio | text | YES | null | Public biography |
| years_experience | integer | YES | null | Years of coaching experience |
| stripe_account_id | text | YES | null | Stripe Connect account ID |
| stripe_onboarding_complete | boolean | NO | false | Has completed Stripe Connect setup |
| dbs_status | text | NO | 'none' | 'none', 'pending', 'verified', 'expired' |
| dbs_verified_at | timestamptz | YES | null | When DBS badge was approved |
| dbs_expires_at | timestamptz | YES | null | Annual renewal date |
| is_profile_live | boolean | NO | false | Visible in search results. C-PAY-03 Guard 1: the API (POST /api/coaches/profile) rejects setting this true unless stripe_onboarding_complete is true (with a live Stripe re-check to absorb webhook lag). PILOT-01: clients can no longer set this true at all — `is_profile_live: true` submits for review instead; only the signed admin approve route grants liveness (same Stripe guard re-checked at approval) |
| submitted_for_review_at | timestamptz | YES | null | PILOT-01 (Migration 046): NULL = draft; set + not live = pending manual approval; set + live = approved. Signed into the 7-day approve-link HMAC, so re-submission rotates the link. CHECK `valid_review_state`: live rows must have this set |
| is_paused | boolean | NO | false | Coach-controlled pause — true = hidden from search; existing bookings continue (Migration 027) |
| subscription_tier_id | uuid | YES | null | FK → subscription_tiers(id) |
| cancellation_window_hours | integer | NO | 24 | Min hours before session to cancel |
| min_advance_hours | integer | NO | 24 | Min hours ahead parents can book |
| max_advance_days | integer | NO | 56 | Max days ahead parents can book (8 weeks) |
| rating_avg | numeric(3,2) | YES | null | Cached average rating (updated on review) |
| rating_count | integer | NO | 0 | Total number of reviews |
| gender | text | YES | null | 'male', 'female', 'other', 'prefer_not_to_say' — for search filter |
| is_featured | boolean | NO | false | Admin can manually feature coach in search results |
| is_suspended | boolean | NO | false | Account suspended by admin |
| is_flagged | boolean | NO | false | Flagged for admin review |
| sessions_completed | integer | NO | 0 | Total completed sessions (trust signal) |
| deleted_at | timestamptz | YES | null | Soft delete |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Public (profile is publicly visible when is_profile_live = true)
- SELECT: Own profile (always, even when not live)
- INSERT/UPDATE: Own record only

**Indexes:**
- user_profile_id_idx (unique)
- is_profile_live_idx (partial — where is_profile_live = true)
- idx_coach_profiles_pending_review (partial — where submitted_for_review_at is not null and is_profile_live = false; Migration 046)
- dbs_status_idx
- rating_avg_idx

---

### 3.5 coach_sports

Sports a coach offers, with per-sport pricing and settings.

**Purpose:** A coach can offer multiple sports with different rates.
**Migration:** 002_create_profiles.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| sport_id | uuid | NO | — | FK → sports(id) |
| session_types | text[] | NO | — | ['individual', 'group', 'both'] |
| skill_levels | text[] | NO | — | ['beginner', 'intermediate', 'advanced'] |
| price_individual_pence | integer | YES | null | Price in pence for 1-on-1 session |
| price_group_pence | integer | YES | null | Price in pence per person for group |
| max_group_size | integer | YES | null | Coach's group-size cap (2–6, API-enforced — CF-PRICE-01) |
| group_price_tiers | jsonb | YES | null | Group size ("2".."6") → TOTAL price in integer pence, e.g. `{"2": 4500, "3": 5500}`. NULL = group not offered. Sizes absent from the map are unavailable. Deep validation at API layer; DB CHECK enforces object type only. Migration 053 |
| session_duration_minutes | integer | NO | 60 | Default session length |
| currency | text | NO | 'GBP' | ISO currency code |
| is_active | boolean | NO | true | Coach can deactivate a sport |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(coach_profile_id, sport_id)
- CHECK: group_price_tiers IS NULL OR jsonb_typeof(group_price_tiers) = 'object' (migration 053)

**RLS Policies:**
- SELECT: Public (when coach profile is live)
- INSERT/UPDATE/DELETE: Coach only

---

### 3.6 coach_qualifications

Qualifications and certifications a coach holds.

**Purpose:** Structured + free text qualifications for trust building.
**Migration:** 002_create_profiles.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| qualification_type_id | uuid | YES | null | FK → qualification_types(id) — NULL if custom |
| custom_name | text | YES | null | Free text if not in structured list |
| issuing_body | text | YES | null | e.g. 'ECB', 'FA', 'LTA' |
| issued_date | date | YES | null | |
| expiry_date | date | YES | null | |
| notes | text | YES | null | Additional context |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Public (when coach profile is live)
- INSERT/UPDATE/DELETE: Coach only

---

### 3.7 coach_photos

Multiple photos for a coach profile. Premium coaches can upload more.

**Purpose:** Coach gallery — builds trust with parents through visual presence.
**Migration:** 002_create_profiles.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| photo_url | text | NO | — | Supabase Storage URL |
| sort_order | integer | NO | 0 | Display order (0 = first) |
| is_primary | boolean | NO | false | Main profile photo shown in search |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Business Rules:**
- Free tier: max 1 photo (enforced via tier_features limit)
- Premium tier: unlimited photos
- One photo must be primary at all times (is_primary = true)

**RLS Policies:**
- SELECT: Public (when coach profile is live)
- INSERT/UPDATE/DELETE: Coach only

---

### 3.8 coach_session_types

Pricing per sport, duration, and session type (individual/group).

**Purpose:** Allows coaches to offer different prices for different durations (e.g. 30min, 60min, 90min).
**Migration:** 015_coach_schema_gaps.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| sport_id | uuid | NO | — | FK → sports(id) |
| name | text | NO | — | e.g. "60min Individual Cricket" |
| duration_minutes | integer | NO | — | Session length (30, 60, 90, etc.) |
| session_type | text | NO | — | 'individual' or 'group' |
| price_pence | integer | NO | — | Price in pence |
| currency | text | NO | 'GBP' | ISO currency code |
| is_active | boolean | NO | true | Coach can deactivate a session type |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(coach_profile_id, sport_id, duration_minutes, session_type)

**RLS Policies:**
- SELECT: Public (when coach profile is live)
- SELECT: Own records (coach always sees their own)
- INSERT/UPDATE/DELETE: Coach only

**Indexes:**
- (coach_profile_id, sport_id)

---

### 3.9 coach_venues

Locations where coaches offer sessions.

**Purpose:** Coaches can specify multiple venues (e.g. "Lords Cricket Ground", "Hyde Park").
**Migration:** 015_coach_schema_gaps.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| name | text | NO | — | Venue name |
| address | text | YES | null | Full address |
| postcode | text | YES | null | Postcode for distance search |
| lat | numeric(10,7) | YES | null | Latitude for map display |
| lng | numeric(10,7) | YES | null | Longitude for map display |
| is_default | boolean | NO | false | Default venue shown in profile |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Public (when coach profile is live)
- SELECT: Own records (coach always sees their own)
- INSERT/UPDATE/DELETE: Coach only

**Indexes:**
- coach_profile_id

---

## 4. Module 3 — Platform Config

### 4.1 sports

Admin-configured list of sports and activities available on the platform.

**Purpose:** Generic sport table — adding a new sport is one row, zero code changes.
**Migration:** 003_create_platform_config.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| name | text | NO | — | 'Cricket', 'Football', 'Tennis' |
| slug | text | NO | — | 'cricket', 'football', 'tennis' |
| icon_url | text | YES | null | Sport icon for UI |
| is_active | boolean | NO | true | Admin can disable a sport |
| sort_order | integer | NO | 0 | Display order in UI |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(slug)

**RLS Policies:**
- SELECT: Public
- INSERT/UPDATE/DELETE: Admin only

---

### 4.2 qualification_types

Admin-defined list of coaching qualifications coaches can select.

**Purpose:** Structured qualification list for filtering and trust.
**Migration:** 003_create_platform_config.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| sport_id | uuid | YES | null | FK → sports(id) — null means applies to all sports |
| name | text | NO | — | 'ECB Level 1', 'FA Level 2' |
| issuing_body | text | NO | — | 'ECB', 'FA', 'LTA' |
| is_active | boolean | NO | true | |
| sort_order | integer | NO | 0 | |
| created_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Public
- INSERT/UPDATE/DELETE: Admin only

---

### 4.3 countries

Admin-configured list of countries the platform operates in.

**Purpose:** Multi-country support — adding a new country is config, not code.
**Migration:** 003_create_platform_config.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| code | text | NO | — | 'GB', 'LK', 'AU' — ISO 3166-1 alpha-2 |
| name | text | NO | — | 'United Kingdom' |
| currency_code | text | NO | — | 'GBP', 'LKR', 'AUD' — ISO 4217 |
| default_commission_rate | numeric(5,4) | NO | 0.1000 | 10% default |
| payout_delay_hours | integer | NO | 48 | Hours after session before coach payout |
| default_cancellation_hours | integer | NO | 24 | Default cancellation window |
| default_min_advance_hours | integer | NO | 24 | Default min booking advance |
| default_max_advance_days | integer | NO | 56 | Default max booking window (8 weeks) |
| tax_year_start_month | integer | NO | 4 | UK = April (4), others vary |
| is_active | boolean | NO | false | Must be explicitly activated |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(code)

**RLS Policies:**
- SELECT: Public
- INSERT/UPDATE/DELETE: Admin only

**Seed Data:**
```sql
INSERT INTO countries (code, name, currency_code, is_active)
VALUES ('GB', 'United Kingdom', 'GBP', true);
```

---

### 4.4 platform_config

Global platform configuration values. Single row table.

**Purpose:** Admin-configurable business rules that affect the whole platform.
**Migration:** 003_create_platform_config.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| default_commission_rate | numeric(5,4) | NO | 0.1000 | 10% — overridden per country |
| default_payout_delay_hours | integer | NO | 48 | Hours before coach payout |
| default_autocomplete_delay_hours | integer | NO | 2 | Hours after session end before a confirmed booking auto-completes (C-PAY-01, migration 044). CHECK >= 0 |
| default_cancellation_hours | integer | NO | 24 | Default cancellation window |
| default_min_advance_hours | integer | NO | 24 | Min hours before booking |
| default_max_advance_days | integer | NO | 56 | Max days ahead to book |
| dbs_verification_fee_pence | integer | NO | 2999 | £29.99 in pence |
| dbs_fee_currency | text | NO | 'GBP' | |
| max_featured_coaches_per_page | integer | NO | 3 | Featured slots in search results |
| child_transition_age | integer | NO | 16 | ⚠️ DEPRECATED — superseded by `adult_age` (migration 047, REQ-P-019). Kept for type stability; removal is a future cleanup migration |
| child_transition_window_days | integer | NO | 30 | Days to complete transition |
| adult_age | integer | NO | 18 | Admin-configurable adult age (migration 047, REQ-P-017/019). Drives player eligibility (`enforce_player_min_age()`), the child→player conversion trigger, and the child/adult boundary. CHECK 16–25 (typo guard) |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Authenticated users
- UPDATE: Admin only

---

### 4.5 feature_flags

Admin-controlled feature toggles. No deployment needed to enable/disable features.

**Purpose:** Enable gradual rollouts, A/B testing, rapid response to issues.
**Migration:** 003_create_platform_config.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| key | text | NO | — | 'training_passport', 'group_sessions' |
| enabled | boolean | NO | false | Toggle this to enable/disable |
| description | text | YES | null | What this flag controls |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(key)

**RLS Policies:**
- SELECT: Authenticated users
- INSERT/UPDATE/DELETE: Admin only

---

## 5. Module 4 — Availability & Scheduling

### 5.1 availability_templates

Weekly recurring availability pattern for a coach per sport.

**Purpose:** Coach sets their schedule once — it repeats automatically.
**Migration:** 004_create_availability.sql, 015_coach_schema_gaps.sql, coach_column_additions (coach_venue_id), 022_add_venue_to_availability_templates (venue_name, venue_address)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| sport_id | uuid | YES | null | FK → sports(id) — null means all sports |
| day_of_week | integer | NO | — | 0=Sunday, 1=Monday...6=Saturday |
| start_time | time | NO | — | e.g. '09:00:00' |
| end_time | time | NO | — | e.g. '12:00:00' |
| is_active | boolean | NO | true | Coach can pause availability |
| price_override_pence | integer | YES | null | NULL = use sport default, non-null = override price for this block |
| session_type_id | uuid | YES | null | FK → coach_session_types(id) — links to specific pricing/duration |
| venue_name | text | YES | null | Free-text venue label for this block (migration 022). NULL = no venue / resolve via coach_venue_id |
| venue_address | text | YES | null | Full venue address from autocomplete (migration 022) |
| coach_venue_id | uuid | YES | null | FK → coach_venues(id) (migration coach_column_additions) — venue-picker path; resolves to coach_venues.name when venue_name is null |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Business Rules:**
- No overlapping blocks on the same day for the same coach
- end_time must be after start_time
- Minimum slot duration = 30 minutes

**RLS Policies:**
- SELECT: Public (used to show availability in search)
- INSERT/UPDATE/DELETE: Coach only

**Indexes:**
- coach_profile_id_idx
- (coach_profile_id, day_of_week) composite index

---

### 5.2 blocked_dates

Specific dates a coach is unavailable despite their weekly template.

**Purpose:** Holidays, personal time, events — override the recurring template.
**Migration:** 004_create_availability.sql, 015_coach_schema_gaps.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| blocked_date | date | NO | — | The specific date blocked (or range start) |
| blocked_date_end | date | YES | null | NULL = single date, non-null = range end (inclusive) |
| label | text | YES | null | User-facing label (e.g. "Easter", "Christmas holiday") |
| reason | text | YES | null | Optional — internal only, not shown to parents |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- None (removed UNIQUE constraint in Migration 015 to allow ranges)

**RLS Policies:**
- SELECT: Coach only (blocked dates are private)
- INSERT/UPDATE/DELETE: Coach only

---

## 6. Module 5 — Bookings

### 6.1 bookings

The core transaction record. Created on successful payment.

**Purpose:** Every confirmed session between a parent/player and a coach.
**Migration:** 005_create_bookings.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_reference | text | NO | — | Human-readable reference e.g. 'CRK-2026-001' |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| sport_id | uuid | NO | — | FK → sports(id) |
| booked_by_user_id | uuid | NO | — | FK → user_profiles(id) — parent or player |
| child_profile_id | uuid | YES | null | FK → child_profiles(id) — null if player booking |
| player_profile_id | uuid | YES | null | FK → player_profiles(id) — null if parent booking |
| session_type | text | NO | — | 'individual', 'group' |
| session_date | date | NO | — | Date of session |
| session_start_time | time | NO | — | Start time |
| session_end_time | time | NO | — | End time |
| coach_price_pence | integer | NO | — | Coach's fee in pence |
| commission_rate | numeric(5,4) | NO | — | Commission rate applied at time of booking |
| commission_pence | integer | NO | — | Commission amount in pence |
| parent_total_pence | integer | NO | — | coach_price + commission in pence |
| currency | text | NO | 'GBP' | ISO currency code |
| status | text | NO | 'confirmed' | 'pending_payment', 'confirmed', 'completed', 'cancelled_parent', 'cancelled_coach', 'no_show' (see migration 032) |
| messaging_unlocked | boolean | NO | false | True after booking confirmed |
| promo_code_id | uuid | YES | null | FK → promo_codes(id) — if discount applied |
| discount_applied_pence | integer | YES | null | Actual discount amount in pence |
| cancellation_window_hours | integer | NO | 24 | Snapshot of coach's policy at booking time |
| cancelled_at | timestamptz | YES | null | When cancellation occurred |
| cancelled_by | text | YES | null | 'parent', 'coach', 'admin' |
| cancellation_reason | text | YES | null | Optional reason |
| completed_at | timestamptz | YES | null | When the session was marked complete (C-PAY-01: set by the auto-completion cron) |
| payout_eligible_at | timestamptz | YES | null | When payout can be processed (completed_at + delay) |
| review_requested_at | timestamptz | YES | null | When review reminder was sent to parent/player |
| group_booking_id | uuid | YES | null | FK → group_bookings(id) if group session |
| notes_for_coach | text | YES | null | Snapshot from child/player profile at time of booking |
| participant_name | text | YES | null | Who the session is for, as entered at guest checkout — snapshot, no FK (migration 035, UX-16). Null on pre-UX-16 rows and on logged-in bookings that link child_profile_id. Required for new guest bookings at the API layer. |
| participant_age | integer | YES | null | Participant age in years at booking time (migration 035, UX-16). CHECK 1–99. Optional — adult players may omit it. |
| additional_participants | jsonb | YES | null | Group-booking players 2..N (migration 054, P-10): `[{name text, age int\|null, child_profile_id uuid\|null}]`. Primary player stays in participant_name/participant_age (back-compat). child_profile_id links a parent's child for authed bookings, null for guest players — deliberately no FK (point-in-time record, survives profile removal; coach_time_claims.source_id precedent). Child session-history queries also match on it via jsonb containment. CHECK: array type only; entry rules (names required, ages 1–99 optional, max entries = highest group_price_tiers key − 1 counting the primary) live in the shared app-side participants validator used by both booking routes (migration-053/AF-H-56 pattern). NULL = 1-on-1 booking. |
| deleted_at | timestamptz | YES | null | Soft delete |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Business Rules:**
- booking_reference generated as: CRK-YYYY-NNNN (year + sequential)
- commission_rate = snapshot from platform_config at booking time (never changes after booking)
- payout_eligible_at = completed_at + payout_delay_hours from platform_config
- Auto-completion (C-PAY-01): the hourly cron /api/cron/auto-complete-sessions
  calls auto_complete_due_bookings() (migration 044) — a confirmed, live
  booking whose (session_date + session_end_time, UK wall-clock via
  AT TIME ZONE 'Europe/London') is more than
  platform_config.default_autocomplete_delay_hours in the past flips to
  'completed' with completed_at = now() and payout_eligible_at per BR-03.
  Idempotent; only status = 'confirmed' rows are ever touched.
- messaging_unlocked = true immediately on creation (booking is auto-confirmed)
- Only ONE booking can exist for a given coach/date/time slot

**RLS Policies:**
- SELECT: Own bookings (parent/player who booked OR coach being booked)
- INSERT: Authenticated parent or player only
- UPDATE: Limited — only status fields, by relevant party
- DELETE: Not permitted (soft delete only)

**Indexes:**
- coach_profile_id_idx
- booked_by_user_id_idx
- session_date_idx
- status_idx
- payout_eligible_at_idx (for payout cron job)
- (coach_profile_id, session_date, session_start_time) partial unique index
  WHERE deleted_at IS NULL AND status NOT IN ('cancelled_parent','cancelled_coach','no_show')
  (replaces plain UNIQUE constraint — migration 034, BUG-13: freed/cancelled/soft-deleted slots no longer block re-booking)

---

### 6.2 group_bookings

Container for group sessions. Multiple bookings link to one group booking.

**Purpose:** Tracks group sessions created by coaches, with capacity management.
**Migration:** 005_create_bookings.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| coach_sport_id | uuid | NO | — | FK → coach_sports(id) |
| sport_id | uuid | NO | — | FK → sports(id) |
| title | text | NO | — | Group session name e.g. 'Saturday Morning Cricket' |
| description | text | YES | null | What the session covers |
| session_date | date | NO | — | Date of group session |
| session_start_time | time | NO | — | Start time |
| session_end_time | time | NO | — | End time |
| max_participants | integer | NO | — | Maximum spots |
| current_participants | integer | NO | 0 | Current confirmed bookings |
| price_per_person_pence | integer | NO | — | Price in pence per participant |
| currency | text | NO | 'GBP' | |
| status | text | NO | 'open' | 'open', 'full', 'cancelled', 'completed' |
| created_by | text | NO | — | 'coach' or 'admin' |
| deleted_at | timestamptz | YES | null | |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Public (parents can see open group sessions)
- INSERT: Coach only
- UPDATE: Coach who created it, or admin

---

### 6.3 group_programmes

Recurring group training programmes offered by coaches.

**Purpose:** Ongoing weekly/recurring group sessions (e.g. "Saturday Morning Cricket Club").
**Migration:** 015_coach_schema_gaps.sql; 030_add_image_url_to_programmes.sql (image_url column added — CF-PROGRAMMES-IMAGE-PICKER); 031_persist_programme_sessions_and_camp_mode.sql (camp_mode column added — CF-PROG-SESSIONS-DB); 057_late_join_policy.sql (late_join_policy column added — LATE-JOIN-1)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| sport_id | uuid | NO | — | FK → sports(id) |
| title | text | NO | — | Programme name |
| description | text | YES | null | What the programme covers |
| schedule_type | text | NO | 'fixed' | 'fixed' = set start/end, 'rolling' = ongoing |
| day_of_week | integer | NO | — | 0=Sunday, 1=Monday...6=Saturday |
| days_of_week | integer[] | YES | null | Multi-day pattern (Fix-58 / migration 018). Authoritative when present; day_of_week is the single-day legacy field. |
| start_time | time | NO | — | Session start time |
| duration_minutes | integer | NO | — | Session length |
| session_count | integer | YES | null | Number of sessions (Fixed) — derived from `session_dates.length` when sessions are persisted. |
| starts_at | timestamptz | YES | null | First session anchor — derived from `session_dates[0]` when sessions persisted, else from form's start date. |
| ends_at | timestamptz | YES | null | Last session anchor (Fixed) or rolling end date (Rolling). Derived from `session_dates[-1]` when sessions persisted. |
| max_spots | integer | NO | — | Maximum participants |
| current_spots | integer | NO | 0 | Current enrolled participants — when > 0, schedule/price are locked at the API and UI. |
| payment_type | text | NO | 'per_session' | 'per_session' or 'block_upfront' |
| price_per_session_pence | integer | YES | null | Price per session in pence |
| block_price_pence | integer | YES | null | Upfront block price in pence |
| block_session_count | integer | YES | null | Number of sessions in block |
| late_join_policy | text | NO | 'full_price' | LATE-JOIN-1 (migration 057, BR-18). What a new parent may do once the first session of a **block** programme has started (Europe/London): `not_allowed` = closed; `full_price` = pays the whole block price (default — the behaviour before the column existed); `pro_rata` = pays `block_price_pence × remaining / total` sessions. CHECK on the three values. Read only on the `block_upfront` enrolment path (rule: `src/lib/programmes/late-join.ts`). The coach may change it at any time; it affects enrolments created afterwards only. |
| late_joining_allowed | boolean | NO | false | **DEPRECATED** (migration 057). Never enforced and its stored values are unreliable (the create form lost the coach's choice). No longer written or read — use `late_join_policy`. |
| currency | text | NO | 'GBP' | ISO currency code |
| status | text | NO | 'draft' | 'draft', 'active', 'full', 'completed', 'cancelled' |
| skill_level | text | NO | — | 'beginner', 'intermediate', 'advanced', 'all' |
| age_groups | text[] | NO | '{}' | Target age groups (CF-PROG-AGE-GROUP). 'All ages' is XOR with specific groups; min 1 enforced UI+API. |
| venue_name | text | YES | null | Coach-entered or autocomplete-picked venue label. |
| venue_address | text | YES | null | Full address from autocomplete (Google Places). |
| min_participants | integer | YES | null | Minimum to run (informational). |
| cancellation_window_hours | integer | NO | 24 | Hours before a session that parents can cancel for refund. |
| image_url | text | YES | null | Cover photo URL — Unsplash curated pick or coach upload (migration 030). Null = use sport-based placeholder in UI. |
| camp_mode | boolean | NO | false | When true, each `group_programme_sessions` row may carry a non-null `slots` jsonb array (multi-slot days). When false, every session row's `slots` is null. (Migration 031, CF-PROG-SESSIONS-DB.) |
| deleted_at | timestamptz | YES | null | Soft delete |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Public (when status is 'active' or 'full' and coach is live)
- SELECT: Own programmes (coach always sees their own)
- INSERT/UPDATE/DELETE: Coach only

**Indexes:**
- (coach_profile_id, status)
- (sport_id, status)

---

### 6.4 group_programme_sessions

Individual scheduled sessions within a `group_programmes` row. The session list is the canonical schedule — `group_programmes.starts_at` / `ends_at` / `session_count` / `days_of_week` are derived from it on POST and PATCH.

**Purpose:** One row per scheduled date, with optional camp-mode multi-slot times.
**Migration:** 015_coach_schema_gaps.sql (initial table); 031_persist_programme_sessions_and_camp_mode.sql (slots column + UNIQUE constraint, CF-PROG-SESSIONS-DB — also when the POST/PATCH routes started actually writing into this table).

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| group_programme_id | uuid | NO | — | FK → group_programmes(id) ON DELETE CASCADE |
| session_date | date | NO | — | The calendar date this session falls on. |
| start_time | time | NO | — | Single block start. When `slots` is non-null, this mirrors `slots[0].startTime` for downstream consumers that read only this column. |
| end_time | time | NO | — | Single block end. Mirrors `slots[0].endTime` when `slots` is non-null. |
| slots | jsonb | YES | null | Camp-mode time blocks: array of `{"startTime":"HH:MM","endTime":"HH:MM"}`. NULL means single block. CHECK constraint enforces `jsonb_typeof = 'array'` when present; per-element shape enforced server-side. |
| coach_venue_id | uuid | YES | null | FK → coach_venues(id) ON DELETE SET NULL. Per-session venue override (rarely used today). |
| status | text | NO | 'scheduled' | 'scheduled', 'completed', 'cancelled'. |
| cancelled_at | timestamptz | YES | null | Set when a single session is cancelled (refunds processed elsewhere). |
| cancellation_reason | text | YES | null | Coach-provided context for cancellation. |
| completed_at | timestamptz | YES | null | Set on completion. |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | Bumped on every UPSERT during PATCH reconciliation. |

**Constraints:**
- UNIQUE (group_programme_id, session_date) — migration 031. Enables UPSERT-by-conflict during PATCH reconciliation.
- CHECK (slots IS NULL OR jsonb_typeof(slots) = 'array') — migration 031.

**RLS Policies:**
- SELECT: Public when the parent programme is `status = 'active'`.
- INSERT / UPDATE / DELETE: Coach only (verified by joining through `group_programmes` to `coach_profiles.user_profile_id = auth.uid()`).

**Indexes:**
- (group_programme_id, session_date) — implicit BTREE from the UNIQUE constraint. Serves queries filtered by `group_programme_id` alone too.

**Reconciliation model (CF-PROG-SESSIONS-DB):**
- POST `/api/coaches/programmes`: after the `group_programmes` insert, bulk inserts every entry of `body.session_dates`. If the bulk insert fails the orphan programme row is deleted (atomic semantics from the coach's POV).
- PATCH `/api/coaches/programmes/{id}` (when `current_spots = 0`): deletes rows whose `session_date` is no longer in the form's list, then UPSERTs the form's list with `ON CONFLICT (group_programme_id, session_date) DO UPDATE`.
- PATCH when `current_spots > 0`: session reconciliation is silently skipped (a single `console.info` audit log is emitted server-side). Other PATCH fields still update.
- GET `/api/coaches/programmes/{id}`: returns `session_dates` projected from this table (sorted by `session_date` ascending) and `camp_mode` from `group_programmes`.
- The list endpoint `GET /api/coaches/programmes` deliberately does **not** return `session_dates` (N+1 risk) — list consumers use the existing `starts_at` / `ends_at` summary.

---

### 6.5 group_programme_enrolments

Tracks which children/players are enrolled in group programmes.

**Purpose:** Links participants to recurring programmes, separate from one-off bookings.
**Migration:** 015_coach_schema_gaps.sql; 020 (participant_name); 033_programme_enrolment_payment.sql (guest paid-checkout lifecycle — P-00c-ENROL); 039_add_participant_age_to_enrolments.sql (participant_age, BUG-24/BUG-20); 057_late_join_policy.sql (late_join_policy snapshot — LATE-JOIN-1)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| programme_id | uuid | NO | — | FK → group_programmes(id) (renamed from group_programme_id, migration 015) |
| booked_by_user_id | uuid | NO | — | FK → user_profiles(id) — parent, player, or provisional guest |
| child_profile_id | uuid | YES | null | FK → child_profiles(id) — null for guest/player |
| player_profile_id | uuid | YES | null | FK → player_profiles(id) — null for guest/child |
| payment_type | text | NO | — | 'platform' or 'offline' (platform = paid via Stripe; offline = coach cash) |
| payment_model | text | NO | — | 'per_session' or 'block' (maps from programme payment_type 'block_upfront' → 'block') |
| block_amount_pence | integer | YES | null | Block total in pence (block model only) |
| sessions_paid_for | integer | YES | null | Count of sessions paid. per_session: the sessions selected. block: `block_session_count`, or the REMAINING sessions when the price was pro-rated (LATE-JOIN-1). |
| joined_at_session_number | integer | NO | 1 | 1-based number of the first session the participant can attend. Written on every block enrolment since LATE-JOIN-1 (above 1 = joined after the programme started); per-session and offline rows keep the default 1. |
| late_join_policy | text | YES | null | Snapshot of `group_programmes.late_join_policy` when a block enrolment was bought (migration 057). Audit only — the amounts charged live in `coach_amount_pence` / `parent_total_pence`, so changing the programme's rule later never affects an existing enrolment. NULL for enrolments before migration 057, per-session enrolments and offline participants. CHECK: NULL or one of the three values. |
| participant_name | text | YES | null | Who the programme is for — entered at guest checkout (BUG-20, REQUIRED at the API layer for new guest enrolments) or by the coach for offline participants (migration 020) |
| participant_age | integer | YES | null | Participant age in years at enrolment time, as entered at guest checkout. Optional — adult players may omit it. CHECK 1–99. Mirrors bookings.participant_age (migration 035). (migration 039) |
| status | text | NO | 'active' | 'active', 'cancelled', 'completed' |
| payment_status | text | NO | 'pending' | 'pending', 'succeeded', 'failed', 'refunded' (migration 033). Enrolment only holds a spot once 'succeeded'. |
| enrolment_reference | text | YES | null | CRK-YYYY-XXXXXX human reference (migration 033). UNIQUE when present. |
| coach_amount_pence | integer | YES | null | Coach fee snapshot in pence (migration 033, BR-01) |
| commission_pence | integer | YES | null | Platform commission in pence (migration 033, BR-01) |
| parent_total_pence | integer | YES | null | Total charged to the payer in pence (migration 033) |
| commission_rate | numeric(5,4) | YES | null | Commission rate snapshot (migration 033) |
| currency | text | NO | 'GBP' | ISO currency code (migration 033, BR-10) |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- Partial UNIQUE (enrolment_reference) WHERE enrolment_reference IS NOT NULL (migration 033)

**RLS Policies:**
- SELECT: Own enrolments (parent/player who enrolled) — predicate fixed in migration 055 (EXISTS through `user_profiles.auth_user_id`; the original compared `booked_by_user_id` to `auth.uid()` and never matched). NOTE: `_update_own` still carries the broken predicate — intentionally, until the enrolment-cancel work decides parent-side UPDATE access.
- SELECT: Coach sees enrolments for their programmes
- INSERT: Authenticated users only

**Indexes:**
- programme_id
- booked_by_user_id

---

### 6.6 group_programme_enrolment_sessions

Per-session/per-slot record for a `per_session` programme enrolment — one row per **slot** the enrolment paid for.

**Purpose:** Records exactly which sessions — and for camp-mode programmes, which time SLOTS — a guest/parent paid for under the per-session model. Slot identity added by BUG-23 (REQ-P-NEW-01): each camp slot is one session at the per-session price; full day = both slots = 2×.
**Migration:** 033_programme_enrolment_payment.sql; 040_camp_slot_granularity.sql (slot_index, widened UNIQUE, capacity functions)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| enrolment_id | uuid | NO | — | FK → group_programme_enrolments(id) ON DELETE CASCADE |
| group_programme_session_id | uuid | NO | — | FK → group_programme_sessions(id) |
| slot_index | integer | NO | 0 | Which time block of the session this row pays for — ordinal into group_programme_sessions.slots; 0 for single-block/non-camp. Mirrors coach_time_claims.slot_index. CHECK 0–19. Legacy pre-040 camp rows pinned to 0 (RAISE NOTICE at migration time — sold as whole-day at 1×). (migration 040) |
| price_pence | integer | NO | — | Per-SLOT price snapshot in pence (= per-session price, BUG-23 ruling 1; BR-10) |
| created_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE (enrolment_id, group_programme_session_id, slot_index) — widened in migration 040
- CHECK (price_pence >= 0); CHECK (slot_index BETWEEN 0 AND 19)

**RLS Policies:**
- SELECT: Own enrolment (the user who booked) OR the coach who owns the programme
- INSERT/UPDATE/DELETE: Service role only (no user policies — guest rows created server-side; camp rows via reserve_camp_slot_sessions())

**Indexes:**
- (enrolment_id, group_programme_session_id, slot_index) — implicit from the UNIQUE constraint
- group_programme_session_id (reverse lookup)

**Occupancy definition (BUG-23, shared by the three functions below):** a (session, slot) spot is held by a junction row whose enrolment is not cancelled AND is either `payment_status='succeeded'` OR `'pending'` created within the last 15 minutes (BUG-13b SOFT_TTL convention — a live checkout holds its spot; an abandoned one self-expires, no reaper).

---

### 6.7 Programme capacity functions

`increment_programme_spots(p_programme_id uuid) RETURNS boolean` (migration 033). Atomically increments `group_programmes.current_spots` by 1 **only while `current_spots < max_spots`**, and returns whether a spot was taken. Called from the Stripe webhook on **non-camp** programme-enrolment confirmation; a `false` return means the programme filled between checkout and payment confirmation (caller logs + flags for manual refund — P-00c-ENROL S0 decision 3). `SET search_path = public`; EXECUTE granted to `service_role`.

**Camp capacity is PER SLOT** (BUG-23 ruling 3: `max_spots` applies to each (session, slot) independently; camps skip `increment_programme_spots` and `current_spots` stays 0). Three functions, migration 040, all SECURITY DEFINER `SET search_path = ''`:

- `camp_slot_occupancy(p_programme_id uuid) RETURNS TABLE(session_id, slot_index, taken)` — aggregate per-slot taken counts (no PII); feeds the public picker's "N left"/"Full" states. EXECUTE: anon, authenticated, service_role.
- `reserve_camp_slot_sessions(p_enrolment_id uuid, p_price_pence integer, p_selections jsonb) RETURNS jsonb` — atomic pre-charge reservation: locks the involved session rows FOR UPDATE in sorted-id order (deadlock-safe serialization), counts occupancy per requested pair, inserts the enrolment's junction rows or returns `{ok:false, full:[…]}` so the API can 409 **before any Stripe intent exists**. EXECUTE: service_role only.
- `confirm_camp_slot_spots(p_enrolment_id uuid) RETURNS boolean` — webhook-time re-check (counts succeeded others under the same lock); `false` → caller logs MANUAL REFUND NEEDED, mirroring increment_programme_spots semantics. EXECUTE: service_role only.

---

### 6.8 coach_time_claims

Canonical ledger of committed coach time — the DB-level double-sell guarantee (BUG-19 Phase 2). One row per way a coach's time is committed: a live 1-on-1 booking (including a `pending_payment` hold) or a scheduled programme-session time block (camp-mode sessions produce one row **per** `slots[]` block via `slot_index`). Two overlapping ACTIVE claims for one coach cannot coexist — enforced by a partial GiST exclusion constraint, not application code.

**Purpose:** Make coach double-selling structurally impossible at the database layer, beneath the BUG-19 Phase 1 app-level guards.
**Migrations:** 036_coach_time_claims.sql (table, `timerange` type, btree_gist, RLS); 037_coach_time_claims_backfill.sql (backfill + legacy-overlap sweep); 038_coach_time_claims_constraint_triggers.sql (exclusion constraint, sync triggers, cron reconciler).

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) ON DELETE CASCADE |
| claim_date | date | NO | — | Calendar date of the committed time. |
| start_time | time | NO | — | Block start (wall-clock UK, mirrors the source row). |
| end_time | time | NO | — | Block end. CHECK end_time > start_time — no midnight crossing. |
| source_type | text | NO | — | 'booking' \| 'programme_session'. |
| source_id | uuid | NO | — | Polymorphic pointer to bookings.id or group_programme_sessions.id. **Deliberately no FK** — programme PATCH hard-deletes session rows and a released claim must survive as audit history. |
| slot_index | integer | NO | 0 | Camp-mode block ordinal within the source session's `slots` array; 0 otherwise. |
| state | text | NO | 'active' | 'active' (holds time, participates in the exclusion constraint) \| 'released' (audit history — never blocks). |
| released_at | timestamptz | YES | null | Set exactly when state = 'released' (CHECK release_consistent). |
| release_reason | text | YES | null | Why the claim stopped holding: source lifecycle reason (e.g. `expired_pending_payment`, `payment_intent_cancelled`, `session_deleted`, `programme_cancelled`, `slot_removed`), `legacy_overlap_backfill` (migration 037 sweep), or `sweep_reconciled` (cron drift reconciler). |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | Bump trigger (update_updated_at_column). |

**Custom type:** `timerange` — `CREATE TYPE timerange AS RANGE (subtype = time)` (migration 036). Chosen over tstzrange because every source stores wall-clock date + time, no session crosses midnight, and a Europe/London conversion is not IMMUTABLE. Do not redefine `timerange` in future migrations.

**Constraints:**
- `uniq_claim_source` UNIQUE (source_type, source_id, slot_index) — the triggers' upsert anchor.
- `no_overlapping_active_claims` EXCLUDE USING gist (coach_profile_id WITH =, claim_date WITH =, timerange(start_time, end_time) WITH &&) WHERE (state = 'active') — migration 038, requires btree_gist. **Partial**: released claims never block re-claiming freed time (the BUG-13/034 lesson at claim level).
- CHECKs: valid_source_type, valid_state, valid_time_range, valid_slot_index, release_consistent.

**Sync model (triggers, migration 038 — all SECURITY DEFINER, `SET search_path = ''`):**
- `sync_booking_claim()` on bookings AFTER INSERT/UPDATE — holding predicate mirrors the migration-034 partial index (`deleted_at IS NULL AND status IN ('pending_payment','confirmed','completed')`). The BUG-13b release write (soft delete) releases the claim in the same transaction; new claims are only created for `session_date >= CURRENT_DATE` so legacy past overlaps can never resurface.
- `sync_programme_session_claims()` on group_programme_sessions AFTER INSERT/UPDATE/DELETE + shared `reconcile_session_claims(uuid)` — holding predicate mirrors commitments.ts (session 'scheduled', programme in draft/active/full, not soft-deleted); expands camp `slots[]` one claim per block.
- `sync_programme_claims()` on group_programmes AFTER UPDATE (status / deleted_at changes) — cascades activate/release across the programme's session claims.
- An overlapping write fails with SQLSTATE **23P01** and rolls back the source write. Handled as 409 in `/api/guest/bookings` (slot_taken) and programmes POST/PATCH ("Conflict detected"); the Stripe webhook's restore-after-release path routes it to the MANUAL REFUND NEEDED log.
- `reconcile_coach_time_claims() RETURNS integer` — drift reconciler called by GET `/api/cron/release-expired-bookings` each run; releases active claims whose source no longer holds (`sweep_reconciled`). Expected result 0; EXECUTE granted to `service_role` only.

**RLS Policies:**
- SELECT: owning coach only (join coach_profiles → user_profiles → auth.uid()).
- INSERT / UPDATE / DELETE: **no policies for any role** — writes happen only via the SECURITY DEFINER triggers and the service-role client (both bypass RLS). Documented-exception per migration 036.

**Indexes:**
- (coach_profile_id, claim_date) WHERE state = 'active' — coach schedule + reconciler scans.
- GiST index implicit from the exclusion constraint; BTREE implicit from uniq_claim_source.

---

## 7. Module 6 — Payments & Payouts

### 7.1 payment_intents

Tracks Stripe payment intents for every booking **or programme enrolment**.

**Purpose:** Audit trail and reconciliation for all payment activity.
**Migration:** 006_create_payments.sql; 033_programme_enrolment_payment.sql (booking_id → nullable, enrolment_id added — P-00c-ENROL)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_id | uuid | YES | null | FK → bookings(id) ON DELETE RESTRICT. Null for programme-enrolment intents (migration 033). |
| enrolment_id | uuid | YES | null | FK → group_programme_enrolments(id) ON DELETE RESTRICT (migration 033). Null for 1-to-1 booking intents. |
| stripe_payment_intent_id | text | NO | — | Stripe PI id e.g. 'pi_...' |
| amount_pence | integer | NO | — | Total charged to parent |
| currency | text | NO | 'GBP' | |
| status | text | NO | 'pending' | 'pending', 'succeeded', 'failed', 'refunded', 'partially_refunded' |
| stripe_status | text | YES | null | Raw Stripe status |
| application_fee_pence | integer | NO | — | Platform's commission pence |
| coach_transfer_amount_pence | integer | NO | — | Amount to transfer to coach |
| idempotency_key | text | NO | — | Prevents duplicate charges |
| stripe_error_code | text | YES | null | If payment failed |
| stripe_error_message | text | YES | null | If payment failed |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(stripe_payment_intent_id)
- UNIQUE(idempotency_key)
- CHECK payment_intents_booking_xor_enrolment — exactly one of booking_id / enrolment_id is non-null (migration 033)

**RLS Policies:**
- SELECT: Parent who made payment, or coach receiving payment, or admin
- INSERT/UPDATE: Service role only (via API routes)

---

### 7.2 payouts

Tracks payouts to coaches — one row per paid **booking** (after session completion + the BR-03 hold) or per paid **programme enrolment** (no hold, BR-03 / T-16; TECH-06, flag-gated by `PAYOUTS_ENROLMENTS_ENABLED`).

**Purpose:** Full audit trail of every coach payout.
**Migration:** 006_create_payments.sql, 043_add_held_payout_status.sql, 045_payouts_booking_id_unique.sql, 056_payouts_enrolment_id.sql (TECH-06)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_id | uuid | YES | null | FK → bookings(id). UNIQUE (migration 045) — one payout row per booking, ever. The Stripe transfer idempotency key is derived from the row UUID per attempt (uuid, then uuid:retry_count — TECH-06); the UNIQUE constraint is what keeps it one row per payable. Nullable since migration 056: NULL for programme-enrolment payouts |
| enrolment_id | uuid | YES | null | FK → group_programme_enrolments(id) ON DELETE RESTRICT (migration 056, TECH-06). UNIQUE (payouts_enrolment_id_key) — one payout row per enrolment, ever (the per-attempt idempotency key derives from the row UUID, as for bookings). NULL for booking payouts. CHECK payouts_booking_xor_enrolment: exactly one of booking_id / enrolment_id is set |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| stripe_transfer_id | text | YES | null | Stripe Transfer id 'tr_...' |
| amount_pence | integer | NO | — | Amount paid to coach in pence |
| currency | text | NO | 'GBP' | |
| status | text | NO | 'pending' | 'pending', 'processing', 'held', 'paid', 'failed'. **'paid'** = Crikly's Stripe transfer to the coach's connected account succeeded (BUG-50 / T-20) — the coach's onward Stripe → bank payout is on their own Stripe schedule and is not tracked. **'processing'** is LEGACY (pre-BUG-50 rows only; nothing writes it) |
| scheduled_at | timestamptz | NO | — | When payout is due: booking.payout_eligible_at for bookings; the enrolment's payment-confirmation time (updated_at) for enrolments (no hold) |
| processed_at | timestamptz | YES | null | When the Stripe transfer succeeded — the paid timestamp (stamped in the same UPDATE that sets 'paid'; drives the Earnings "This month" box) |
| failure_reason | text | YES | null | If payout failed. `enrolment_not_payable: <reason>` with retry_count=5 marks an enrolment row parked by the pre-transfer re-read (TECH-06) |
| held_reason | text | YES | null | Why status='held': 'no_stripe_account' or 'stripe_onboarding_incomplete'. Non-null iff status='held' (CHECK held_reason_iff_held) |
| retry_count | integer | NO | 0 | Number of retry attempts |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Held-payout contract (C-PAY-03, consumed by the C-PAY-02 transfer job):**
- The job's work queue selects due rows `WHERE status IN ('pending', 'held') OR (status = 'failed' AND retry_count < 5), scheduled_at <= now()` (plus a discovery query for eligible completed bookings with no payout row yet — anti-join; and, with `PAYOUTS_ENROLMENTS_ENABLED` on, the same two shapes over paid, non-cancelled, platform-paid enrolments with no open needs_refund alert — TECH-06). Held rows are re-evaluated every run, so release is automatic with no webhook involvement. Settled rows ('paid', and legacy 'processing') and retry-exhausted rows are excluded by the WHERE itself, so they can never crowd out new payouts; retry-exhausted rows are surfaced as a loud `parked` count every run.
- At transfer time, a coach with no `stripe_account_id` → `status='held'`, `held_reason='no_stripe_account'`; an account with `stripe_onboarding_complete=false` → `status='held'`, `held_reason='stripe_onboarding_incomplete'`.
- A hold is not a failure: `retry_count` is not incremented and `failure_reason` stays null. The job continues with remaining rows.
- A platform-balance shortfall (Stripe `balance_insufficient`) is a deferral, not a failure (TECH-06): the row stays `pending` with `failure_reason` `balance_insufficient: …` and `retry_count` + 1, is retried every hour, and never parks. `failure_reason` `enrolment_not_payable: <reason>` with `retry_count` = 5 marks an enrolment row parked by the pre-transfer re-read. The migration-056 column comment on `enrolment_id` still describes the original "row UUID as idempotency key" design; migration files are immutable, so this table is the current description.
- Release clears `held_reason` in the same UPDATE that leaves 'held' (DB-enforced) and proceeds like a pending row ('held' → 'pending' → 'paid').
- **Terminal state (BUG-50, Decision T-20):** `stripe.transfers.create` is synchronous — it returns a Transfer (money is in the coach's Stripe balance) or throws; there is no pending state and no later success event. The job therefore writes `status='paid'`, `stripe_transfer_id`, `processed_at` in one UPDATE on success, and the same when it adopts a pre-existing transfer (ghost guard). Lifecycle: 'pending' → 'paid' (or 'held' / 'failed' on the way). `payout.*` Connect webhook events are the coach's own Stripe → bank payouts and never drive this column.
- **Legacy 'processing':** rows transferred before BUG-50 were left at 'processing' (the job used to stop there). Nothing writes it any more; it remains in the CHECK constraint, `PAYOUT_STATUSES` and `PAYOUT_OWED_STATUSES` so uncorrected rows stay readable (Earnings shows "Transferring") and conservative (they still block account deletion) until a one-time `UPDATE … SET status='paid' WHERE status='processing' AND stripe_transfer_id LIKE 'tr_%'` is run by Lasith per environment.
- Account deletion is blocked while any payout is in 'pending', 'processing', or 'held' (`PAYOUT_OWED_STATUSES`, `src/types/domain.ts`). 'paid' is NOT owed, so a coach whose transfers have all succeeded can delete (BUG-50). The deletion route never writes `payouts`; `payouts.coach_profile_id` is ON DELETE RESTRICT, so the rows survive as the audit trail.

**RLS Policies:**
- SELECT: Coach who receives payout, or admin
- INSERT/UPDATE: Service role only

**Indexes:**
- booking_id — unique (payouts_booking_id_key, migration 045; replaced the non-unique booking_id_idx from 006)
- enrolment_id — unique (payouts_enrolment_id_key, migration 056)
- status_idx (partial — where status = 'pending')
- status_held_idx (partial — where status = 'held')
- scheduled_at_idx (for payout cron job)
- coach_profile_id_idx

---

### 7.3 refunds

Tracks refunds issued for cancelled bookings.

**Purpose:** Audit trail for all refunds — parent-initiated or coach-initiated.
**Migration:** 006_create_payments.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_id | uuid | NO | — | FK → bookings(id) |
| payment_intent_id | uuid | NO | — | FK → payment_intents(id) |
| stripe_refund_id | text | YES | null | Stripe Refund id 'rfu_...' |
| amount_pence | integer | NO | — | Amount refunded in pence |
| currency | text | NO | 'GBP' | |
| reason | text | NO | — | 'coach_cancelled', 'parent_cancelled_before_window', 'admin_manual' |
| status | text | NO | 'pending' | 'pending', 'succeeded', 'failed' |
| initiated_by | text | NO | — | 'parent', 'coach', 'admin', 'system' |
| processed_at | timestamptz | YES | null | |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Parent who received refund, or admin
- INSERT/UPDATE: Service role only

---

### 7.4 stripe_webhook_events

Event-level idempotency ledger for `POST /api/webhooks/stripe` (BUG-15). One row per Stripe event that passed signature verification; replays terminate at the ledger before any handler runs.

**Purpose:** Never lose an event silently (transient DB failures return 5xx → Stripe redelivers within its ~72h window), never double-process a replay, and bound poisoned events.
**Migration:** 041_webhook_hardening.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| event_id | text | NO | — | PK — Stripe's globally unique `evt_…` id (no uuid). |
| event_type | text | NO | — | e.g. payment_intent.succeeded |
| status | text | NO | 'processing' | 'processing' (in flight; stale > 10 min = retry allowed) · 'processed' (terminal — replays 200 immediately) · 'failed' (awaiting Stripe redelivery). |
| attempts | integer | NO | 1 | Delivery attempts seen. At ≥ 8 the event is poison-bounded: marked processed + a `payment_alerts` (webhook_poisoned) row. |
| last_error | text | YES | null | Most recent handler error (retryable failures). |
| first_seen_at | timestamptz | NO | now() | Prune anchor — the reaper cron deletes rows older than 30 days. |
| updated_at | timestamptz | NO | now() | Bump trigger. |

**RLS:** enabled, no policies — service-role only (webhook + reaper).
**Indexes:** (first_seen_at) for the prune scan.

---

### 7.5 payment_alerts

Durable, queryable record of every situation where money needs human attention (BUG-15, refund policy B — manual refund via the Stripe Dashboard; ops email fired on insert when `OPS_ALERT_EMAIL` is set).

**Migration:** 041_webhook_hardening.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| kind | text | NO | — | 'needs_refund' (paid-but-no-spot) · 'restore_conflict' (succeeded-after-release, slot re-taken — BUG-13b/19-P2 path) · 'webhook_poisoned' (attempts cap hit). |
| booking_id | uuid | YES | null | FK → bookings(id) — restore_conflict alerts. |
| enrolment_id | uuid | YES | null | FK → group_programme_enrolments(id) — needs_refund alerts. |
| stripe_payment_intent_id | text | YES | null | The intent holding the parent's money. |
| amount_pence | integer | YES | null | Charged amount snapshot (integer pence, BR-10). |
| currency | text | NO | 'GBP' | ISO code. |
| detail | text | NO | — | Human-readable description incl. what to do. |
| status | text | NO | 'open' | 'open' \| 'resolved'. CHECK ties resolved_at to status. |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | Bump trigger. |
| resolved_at | timestamptz | YES | null | |

**RLS:** enabled, no policies — service-role only until the admin module defines admin reads. **Never auto-pruned.**
**Indexes:** partial (created_at) WHERE status='open'; partial FK indexes on booking_id / enrolment_id.

**Function:** `confirm_programme_enrolment(p_enrolment_id uuid, p_intent_id text, p_amount_pence integer, p_currency text) RETURNS jsonb` (migration 041; SECURITY DEFINER, `search_path=''`, service_role only). Atomic confirm-and-claim for the webhook's enrolment path: status-scoped flip (pending→succeeded) + spot claim (camps → `confirm_camp_slot_spots`, regular → `increment_programme_spots`) + on claim failure a `needs_refund` alert row — all one transaction, so a crash rolls back everything and a Stripe redelivery re-runs cleanly (spot claimed exactly once). Returns `{confirmed, spot_claimed}`; `spot_claimed=false` ⇒ the caller suppresses the confirmation email (approved ruling).

**Function:** `link_provisional_bookings(p_target_profile_id uuid, p_provisional_profile_ids uuid[]) RETURNS jsonb` (migration 052; SECURITY DEFINER, `search_path=public`, service_role only — EXECUTE revoked from PUBLIC/anon/authenticated). P-04-B guest→account linking: atomically re-points `bookings.booked_by_user_id` and `group_programme_enrolments.booked_by_user_id` from live provisional guest profiles (is_provisional, auth_user_id NULL, not deleted — row-locked FOR UPDATE against concurrent double-link) to the caller-supplied real profile, then soft-deletes the emptied provisional rows. Money columns never touched. Arguments are derived server-side by `POST /api/auth/link-guest-bookings` from the verified session email (matched via Stripe PI metadata `guest_email`, cross-checked against `payment_intents`) — nothing client-supplied reaches the function. Returns `{bookings, enrolments, profiles}` counts.

---

## 8. Module 7 — Training Passport & Reviews

### 8.1 passport_entries

Auto-created for every completed session. The core of the Training Passport.

**Purpose:** Portable coaching history that follows a child or player across coaches.
**Migration:** 007_create_passport.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_id | uuid | NO | — | FK → bookings(id) |
| child_profile_id | uuid | YES | null | FK → child_profiles(id) — null if player |
| player_profile_id | uuid | YES | null | FK → player_profiles(id) — null if child |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| sport_id | uuid | NO | — | FK → sports(id) |
| session_date | date | NO | — | |
| session_duration_minutes | integer | NO | — | |
| coach_basic_notes | text | YES | null | Available on Free tier |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Parent/player who owns the passport
- SELECT (coach): Only coaches with confirmed booking OR if passport is 'open'
- INSERT: Service role only (auto-created on session completion)
- UPDATE: Not permitted after creation

---

### 8.2 performance_reports

Premium coach feature. Structured reports attached to passport entries.

**Purpose:** Coaches write detailed performance assessments (Premium only).
**Migration:** 007_create_passport.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| passport_entry_id | uuid | NO | — | FK → passport_entries(id) |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| overall_rating | integer | YES | null | 1-5 rating of session performance |
| strengths | text | YES | null | What went well |
| areas_to_improve | text | YES | null | What to work on |
| drills_homework | text | YES | null | Practice tasks before next session |
| coach_notes | text | YES | null | Private coach notes (not shown to parent) |
| is_shared_with_parent | boolean | NO | true | Coach can keep some notes private |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Business Rules:**
- Only coaches on Premium tier can create performance reports
- Check feature flag: 'performance_reports' before allowing creation

**RLS Policies:**
- SELECT: Parent/player who owns the passport (if is_shared_with_parent = true)
- SELECT: Coach who wrote the report
- INSERT: Premium coach only, for their confirmed bookings
- UPDATE: Coach only, within 7 days of session

---

### 8.3 reviews

Reviews left by parents/players after a session.

**Purpose:** Trust building — visible on coach profile and search results.
**Migration:** 007_passport.sql (original), 029_reviews_coach_replies.sql (DB-REVIEWS-SCHEMA — column additions, FK loosening, coach SELECT policy), 051_reviews_24h_edit_window.sql (REQ-P-067 — updated_at, 24h reviewer edit window, guard trigger)

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_id | uuid | YES | — | FK → bookings(id) ON DELETE SET NULL. Nullable so seeded reviews can omit it (migration 029). |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) ON DELETE CASCADE (migration 029 — was RESTRICT) |
| reviewer_user_id | uuid | YES | — | FK → user_profiles(id) ON DELETE SET NULL (migration 029). Nullable for seeded reviews. |
| reviewer_name | text | NO | 'Anonymous' | Display name on coach reviews page. Independent of reviewer_user_id so seeded data and user-deleted reviews still render. Added in migration 029. |
| rating | integer | NO | — | 1-5 stars |
| comment | text | YES | null | Optional written review |
| sport_name | text | NO | 'Unknown' | Snapshot of sport at review time (text not FK). Added in migration 029. |
| is_visible | boolean | NO | true | Admin can hide inappropriate reviews |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | Added migration 051 — auto-updated; edits are now possible within the 24h window |

**Constraints:**
- UNIQUE(booking_id) — one review per booking (NULL booking_ids are treated as distinct by Postgres, so seeded rows are unconstrained)
- rating CHECK (rating >= 1 AND rating <= 5)

**Indexes:**
- coach_profile_id, reviewer_user_id, is_visible WHERE is_visible = true (migration 007)
- created_at DESC (migration 029 — for newest-first sort on coach reviews page)

**RLS Policies:**
- SELECT (public): all visible reviews — `is_visible = true`
- SELECT (coach): coach can see own reviews including hidden ones (migration 029)
- INSERT: authenticated parent/player who made the booking
- UPDATE: reviewer only, within 24 hours of `created_at` (migration 051, REQ-P-067) — then
  locked again (no policy match). NULL-reviewer (seeded) rows never match and stay locked.

**Guard trigger `guard_review_update()` (migration 051):** RLS cannot restrict which columns
change, so a BEFORE UPDATE trigger blocks authenticated users from changing `booking_id`,
`coach_profile_id`, `reviewer_user_id`, `created_at` (window reset / re-pointing) or
`is_visible` (self-unhiding a moderated review). Gated on `auth.uid() IS NOT NULL`: service-role
writes — FK ON DELETE SET NULL cascades and admin moderation — pass untouched.

**Lifecycle notes (migration 029):**
- ON DELETE CASCADE on `coach_profile_id` means coach profile deletion vaporises all their reviews + replies. Acceptable for Phase 1; revisit with soft-delete (`BUG-REVIEWS-FK-LIFECYCLE`).
- ON DELETE SET NULL on `booking_id` and `reviewer_user_id` means application code cannot assume those are non-null.

---

### 8.4 coach_replies

Coach replies to reviews. One reply per review.

**Purpose:** Allow coaches to publicly respond to feedback on their profile.
**Migration:** 029_reviews_coach_replies.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| review_id | uuid | NO | — | FK → reviews(id) ON DELETE CASCADE, UNIQUE — enforces 1 reply per review |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) ON DELETE CASCADE |
| reply_text | text | NO | — | The reply body (no length cap at schema level; app enforces) |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | Auto-updated via trigger `update_coach_replies_updated_at` |

**Constraints:**
- UNIQUE(review_id) — one reply per review

**Indexes:**
- review_id, coach_profile_id

**RLS Policies:**
- SELECT (public): visible whenever the parent review is visible (`reviews.is_visible = true`)
- SELECT (coach): coach can read own replies regardless of review visibility
- INSERT (coach): coach can reply to reviews targeting their own profile (double-EXISTS check prevents replying as another coach)
- UPDATE (coach): coach can edit own reply text
- DELETE: not permitted — coaches blank text via UPDATE if needed

---

## 9. Module 8 — Subscriptions & Tiers

### 9.1 subscription_tiers

Admin-configurable subscription plans for coaches.

**Purpose:** Fully configurable tier engine — new tiers without code changes.
**Migration:** 008_create_subscriptions.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| name | text | NO | — | 'Free', 'Premium', 'Elite' |
| slug | text | NO | — | 'free', 'premium', 'elite' |
| description | text | YES | null | What this tier includes |
| price_monthly_pence | integer | NO | 0 | Monthly price in pence (0 = free) |
| price_annual_pence | integer | NO | 0 | Annual price in pence (0 = free) |
| currency | text | NO | 'GBP' | |
| stripe_monthly_price_id | text | YES | null | Stripe Price ID for monthly billing |
| stripe_annual_price_id | text | YES | null | Stripe Price ID for annual billing |
| is_active | boolean | NO | true | Admin can deactivate a tier |
| is_default | boolean | NO | false | Assigned to new coaches by default |
| sort_order | integer | NO | 0 | Display order |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Seed Data:**
```sql
INSERT INTO subscription_tiers (name, slug, price_monthly_pence, is_default)
VALUES
  ('Free', 'free', 0, true),
  ('Premium', 'premium', 999, false);
```

**RLS Policies:**
- SELECT: Public
- INSERT/UPDATE/DELETE: Admin only

---

### 9.2 tier_features

Feature toggles and limits per subscription tier. Admin-configurable.

**Purpose:** Define what each tier includes without code changes.
**Migration:** 008_create_subscriptions.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| tier_id | uuid | NO | — | FK → subscription_tiers(id) |
| feature_key | text | NO | — | e.g. 'group_sessions', 'training_passport' |
| is_enabled | boolean | NO | false | Is this feature available on this tier |
| usage_limit | integer | YES | null | null = unlimited, integer = cap per month |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(tier_id, feature_key)

**Feature Keys:**
```
group_sessions          → Group session creation (limit = per month)
training_passport       → Training Passport access
performance_reports     → Writing performance reports
featured_search         → Featured placement in search
advanced_analytics      → Earnings analytics dashboard
tax_dashboard           → HMRC tax filing dashboard
sports_listed           → Number of sports (limit = count)
profile_photos          → Number of profile photos (limit = count)
```

**RLS Policies:**
- SELECT: Public
- INSERT/UPDATE/DELETE: Admin only

---

### 9.3 coach_subscriptions

Tracks a coach's active subscription.

**Purpose:** Which tier is a coach on, and when does it renew.
**Migration:** 008_create_subscriptions.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| tier_id | uuid | NO | — | FK → subscription_tiers(id) |
| billing_period | text | YES | null | 'monthly', 'annual' — null for free |
| stripe_subscription_id | text | YES | null | Stripe Subscription ID |
| stripe_customer_id | text | YES | null | Stripe Customer ID |
| status | text | NO | 'active' | 'active', 'cancelled', 'past_due', 'trialing' |
| current_period_start | timestamptz | YES | null | |
| current_period_end | timestamptz | YES | null | |
| cancelled_at | timestamptz | YES | null | |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Coach who owns the subscription, or admin
- INSERT/UPDATE: Service role only

---

### 9.4 tier_usage

Tracks monthly feature usage against limits for free tier coaches.

**Purpose:** Enforce usage limits (e.g. max 2 group sessions/month on Free).
**Migration:** 008_create_subscriptions.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| feature_key | text | NO | — | e.g. 'group_sessions' |
| usage_month | date | NO | — | First day of the month e.g. '2026-03-01' |
| usage_count | integer | NO | 0 | Current usage this month |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(coach_profile_id, feature_key, usage_month)

**RLS Policies:**
- SELECT: Coach only
- INSERT/UPDATE: Service role only

---

## 10. Module 9 — Notifications & Messaging

### 10.1 notification_preferences

User-controlled notification settings.

**Purpose:** Let users manage how and when they receive notifications.
**Migration:** 009_create_notifications.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| user_profile_id | uuid | NO | — | FK → user_profiles(id) |
| email_booking_confirmed | boolean | NO | true | |
| email_booking_cancelled | boolean | NO | true | |
| email_session_reminder | boolean | NO | true | |
| email_payout_processed | boolean | NO | true | |
| email_review_reminder | boolean | NO | true | |
| email_marketing | boolean | NO | false | |
| push_booking_confirmed | boolean | NO | true | |
| push_booking_cancelled | boolean | NO | true | |
| push_session_reminder | boolean | NO | true | |
| push_new_message | boolean | NO | true | |
| push_marketing | boolean | NO | false | |
| sms_enabled | boolean | NO | false | Phase 2 — SMS via Twilio |
| whatsapp_enabled | boolean | NO | false | Phase 3 — WhatsApp via Twilio |
| onesignal_subscription_id | text | YES | null | OneSignal player ID for push notifications |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(user_profile_id)

**RLS Policies:**
- SELECT/UPDATE: Own record only

---

### 10.2 notifications

In-app notification history.

**Purpose:** Activity feed and notification inbox within the app.
**Migration:** 009_create_notifications.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| user_profile_id | uuid | NO | — | FK → user_profiles(id) — recipient |
| type | text | NO | — | 'booking_confirmed', 'booking_cancelled', etc. |
| title | text | NO | — | Short notification title |
| body | text | NO | — | Full notification message |
| data | jsonb | YES | null | Related IDs (booking_id, coach_id, etc.) |
| is_read | boolean | NO | false | |
| read_at | timestamptz | YES | null | |
| created_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Own notifications only
- UPDATE (is_read only): Own notifications only

**Indexes:**
- user_profile_id_idx
- (user_profile_id, is_read) composite index

---


### 10.0 admin_roles

Admin users and their permission levels within the platform.

**Purpose:** Role-based access control for the Super Admin panel.
**Migration:** 010_create_admin.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| user_profile_id | uuid | NO | — | FK → user_profiles(id) |
| permission_level | text | NO | — | 'full', 'user_management', 'finance', 'content' |
| granted_by_user_id | uuid | YES | null | FK → user_profiles(id) — who granted access |
| is_active | boolean | NO | true | Can deactivate admin access |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(user_profile_id, permission_level)

**RLS Policies:**
- SELECT: Admin only
- INSERT/UPDATE/DELETE: Full access admin only

---

### 10.0b content_pages

Admin-managed static content pages and email templates.

**Purpose:** T&Cs, Privacy Policy, FAQs, email templates — all admin editable.
**Migration:** 010_create_admin.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| key | text | NO | — | 'terms', 'privacy', 'faq', 'email_booking_confirmed' |
| type | text | NO | — | 'page', 'email_template', 'announcement' |
| title | text | NO | — | Display title |
| content | text | NO | — | HTML or markdown content |
| is_published | boolean | NO | false | |
| published_at | timestamptz | YES | null | |
| published_by_user_id | uuid | YES | null | FK → user_profiles(id) |
| version | integer | NO | 1 | Increments on each update |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(key)

**RLS Policies:**
- SELECT: Public for published pages, Admin for all
- INSERT/UPDATE/DELETE: Admin only

---

### 10.0c session_notes

Basic session notes written by coaches after each session. Available on Free tier.

**Purpose:** Free tier equivalent of performance reports — simple text notes.
**Migration:** 010_create_admin.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_id | uuid | NO | — | FK → bookings(id) |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| notes | text | NO | — | Plain text session notes |
| is_shared_with_parent | boolean | NO | true | |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(booking_id) — one note per booking

**Business Rules:**
- Available on Free tier (unlike performance_reports which is Premium)
- Cannot be edited after 48 hours

**RLS Policies:**
- SELECT: Coach who wrote it + parent/player if is_shared_with_parent = true
- INSERT: Authenticated coach for their confirmed bookings
- UPDATE: Coach only, within 48 hours of session

---

## 11. Module 10 — Admin & Governance

### 11.1 dbs_verifications

Tracks DBS certificate submissions and verification status.

**Purpose:** Coach trust badge verification workflow.
**Migration:** 010_create_admin.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| coach_profile_id | uuid | NO | — | FK → coach_profiles(id) |
| payment_intent_id | uuid | YES | null | FK → payment_intents(id) — £29.99 fee |
| certificate_number | text | YES | null | DBS certificate number submitted |
| certificate_url | text | YES | null | Supabase Storage URL of uploaded doc |
| submitted_at | timestamptz | YES | null | When coach submitted |
| reviewed_at | timestamptz | YES | null | When admin reviewed |
| reviewed_by_admin_id | uuid | YES | null | FK → user_profiles(id) |
| status | text | NO | 'pending_payment' | 'pending_payment', 'pending_review', 'approved', 'rejected' |
| rejection_reason | text | YES | null | If rejected |
| expires_at | timestamptz | YES | null | Annual renewal date |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: Coach who submitted, or admin
- INSERT: Authenticated coach only
- UPDATE: Admin only

---

### 11.2 disputes

Tracks disputes between parents and coaches.

**Purpose:** Admin resolution workflow for booking conflicts.
**Migration:** 010_create_admin.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| booking_id | uuid | NO | — | FK → bookings(id) |
| raised_by_user_id | uuid | NO | — | FK → user_profiles(id) |
| dispute_type | text | NO | — | 'no_show_coach', 'no_show_parent', 'quality', 'payment', 'other' |
| description | text | NO | — | What happened |
| status | text | NO | 'open' | 'open', 'under_review', 'resolved', 'closed' |
| resolution | text | YES | null | How it was resolved |
| resolved_by_admin_id | uuid | YES | null | FK → user_profiles(id) |
| resolved_at | timestamptz | YES | null | |
| refund_issued | boolean | NO | false | Was a manual refund issued |
| refund_amount_pence | integer | YES | null | If refund was issued |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**RLS Policies:**
- SELECT: User who raised it, or admin
- INSERT: Authenticated users only
- UPDATE: Admin only

---

### 11.3 promo_codes

Admin-created promotional discount codes.

**Purpose:** Marketing campaigns, early adopter incentives.
**Migration:** 010_create_admin.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| code | text | NO | — | e.g. 'LAUNCH50' — uppercase |
| discount_type | text | NO | — | 'percentage', 'fixed_amount' |
| discount_value | integer | NO | — | % (e.g. 50 = 50%) or pence (e.g. 500 = £5) |
| currency | text | YES | 'GBP' | For fixed_amount discounts |
| max_uses | integer | YES | null | null = unlimited |
| current_uses | integer | NO | 0 | Current redemption count |
| min_booking_value_pence | integer | YES | null | Minimum booking value to apply |
| sport_id | uuid | YES | null | FK → sports(id) — null = all sports |
| valid_from | timestamptz | NO | — | |
| valid_until | timestamptz | YES | null | null = no expiry |
| is_active | boolean | NO | true | Admin can disable |
| created_at | timestamptz | NO | now() | |
| updated_at | timestamptz | NO | now() | |

**Constraints:**
- UNIQUE(code)

**RLS Policies:**
- SELECT: Admin only (full details)
- SELECT (limited): Authenticated users can validate a code they enter
- INSERT/UPDATE/DELETE: Admin only

---

### 11.4 audit_logs

Immutable log of all admin actions.

**Purpose:** Compliance, accountability, debugging.
**Migration:** 010_create_admin.sql

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| id | uuid | NO | gen_random_uuid() | Primary key |
| admin_user_id | uuid | NO | — | FK → user_profiles(id) |
| action | text | NO | — | e.g. 'approve_dbs', 'issue_refund', 'suspend_account' |
| entity_type | text | NO | — | e.g. 'coach_profile', 'booking', 'user' |
| entity_id | uuid | NO | — | ID of the affected record |
| before_state | jsonb | YES | null | Snapshot before change |
| after_state | jsonb | YES | null | Snapshot after change |
| notes | text | YES | null | Optional admin notes |
| ip_address | text | YES | null | Admin's IP address |
| created_at | timestamptz | NO | now() | Immutable — never updated |

**RLS Policies:**
- SELECT: Admin only
- INSERT: Service role only (via API routes)
- UPDATE/DELETE: Not permitted — immutable log

---

## 12. Entity Relationships

```
auth.users (Supabase)
  └── user_profiles (1:1)
        ├── user_roles (1:many)
        ├── parent_profiles (1:1 if parent role)
        │     └── child_profiles (1:many)
        │           ├── passport_entries (1:many)
        │           └── bookings (1:many via child_profile_id)
        ├── player_profiles (1:1 if player role)
        │     ├── passport_entries (1:many)
        │     └── bookings (1:many via player_profile_id)
        ├── coach_profiles (1:1 if coach role)
        │     ├── coach_sports (1:many)
        │     ├── coach_qualifications (1:many)
        │     ├── availability_templates (1:many)
        │     ├── blocked_dates (1:many)
        │     ├── coach_subscriptions (1:1)
        │     ├── dbs_verifications (1:many)
        │     └── bookings (1:many via coach_profile_id)
        └── notification_preferences (1:1)

bookings
  ├── payment_intents (1:1)
  ├── payouts (1:1)
  ├── refunds (1:many — full + partial)
  ├── passport_entries (1:1)
  ├── reviews (1:1)
  └── promo_codes (many:1 — optional, via promo_code_id)

passport_entries
  └── performance_reports (1:1 — Premium coaches only)

subscription_tiers
  ├── tier_features (1:many)
  └── coach_subscriptions (1:many)

sports
  ├── coach_sports (1:many)
  ├── bookings (1:many)
  └── group_bookings (1:many)

countries
  └── (referenced by user_profiles.country_code)

platform_config (singleton)
feature_flags (one row per flag)
```

---

## Migration Order

Migrations must run in this exact order:

```
001_create_user_profiles.sql          → user_profiles, user_roles
002_create_profiles.sql               → parent_profiles, child_profiles,
                                        player_profiles, coach_profiles,
                                        coach_sports, coach_qualifications,
                                        coach_photos
003_create_platform_config.sql        → sports, qualification_types,
                                        countries, platform_config,
                                        feature_flags
004_create_availability.sql           → availability_templates, blocked_dates
005_create_bookings.sql               → bookings, group_bookings
006_create_payments.sql               → payment_intents, payouts, refunds
007_create_passport.sql               → passport_entries, performance_reports,
                                        reviews
008_create_subscriptions.sql          → subscription_tiers, tier_features,
                                        coach_subscriptions, tier_usage
009_create_notifications.sql          → notification_preferences, notifications
010_create_admin.sql                  → dbs_verifications, disputes,
                                        promo_codes, audit_logs
...
036_coach_time_claims.sql             → coach_time_claims, timerange type,
                                        btree_gist extension (BUG-19 Phase 2)
037_coach_time_claims_backfill.sql    → backfill + legacy-overlap sweep
                                        (must run BEFORE 038's constraint)
038_coach_time_claims_constraint_triggers.sql
                                      → no_overlapping_active_claims exclusion
                                        constraint, sync triggers on bookings /
                                        group_programme_sessions /
                                        group_programmes, cron reconciler
039_add_participant_age_to_enrolments.sql
                                      → participant_age on enrolments (BUG-20)
040_camp_slot_granularity.sql         → slot_index on the enrolment junction,
                                        widened UNIQUE, camp_slot_occupancy /
                                        reserve_camp_slot_sessions /
                                        confirm_camp_slot_spots (BUG-23)
041_webhook_hardening.sql             → stripe_webhook_events ledger,
                                        payment_alerts,
                                        confirm_programme_enrolment (BUG-15)
```

---

*Crikly Database Schema v1.1 — March 2026*
*Update this file in the same commit as every migration.*
*Never edit existing migration files — always create new ones.*

---

## 13. PRD Traceability Matrix

Every feature in the PRD must map to a table or column here.
If a PRD requirement has no database entry — it is a gap.
This matrix is reviewed before any migration is written.

### Section 4.1 — Child Profile

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Full name | child_profiles | full_name |
| Date of birth | child_profiles | date_of_birth |
| Sport / Activity (multi-select) | child_profiles | sport_ids |
| Skill level | child_profiles | skill_level |
| Medical notes | child_profiles | medical_notes |
| Notes for coach | child_profiles | notes_for_coach |
| Child photo | child_profiles | photo_url |
| Unlimited profiles per parent | child_profiles | parent_profile_id (1:many) |
| Child → Player transition | child_profiles | transition_status, transitioned_player_id, transition_initiated_at |

### Section 4.2 — Training Passport

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Basic session history | passport_entries | booking_id, session_date, sport_id |
| Structured performance reports (Premium) | performance_reports | all columns |
| Skills progression tracking (Premium) | performance_reports | overall_rating, strengths, areas_to_improve |
| Coach adds notes to passport (Premium) | performance_reports | coach_notes |
| Full coaching history across all coaches | passport_entries | coach_profile_id (multiple rows) |
| Privacy: Open | child_profiles / player_profiles | passport_privacy = 'open' |
| Privacy: Booking only | child_profiles / player_profiles | passport_privacy = 'booking_only' |
| Privacy: Private | child_profiles / player_profiles | passport_privacy = 'private' |

### Section 4.3 — Search & Discovery

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Filter: Sport / Activity | sports | id, name, slug |
| Filter: Location + radius | coach_profiles | location_lat, location_lng |
| Filter: Date & Time | availability_templates | day_of_week, start_time, end_time |
| Filter: Session type | coach_sports | session_types |
| Filter: Skill level | coach_sports | skill_levels |
| Filter: Price range | coach_sports | price_individual_pence, price_group_pence |
| Filter: Coach gender | coach_profiles | gender |
| Filter: Minimum rating | coach_profiles | rating_avg |
| Filter: DBS verified only | coach_profiles | dbs_status |
| Featured coaches above organic | coach_profiles | is_featured |
| Sort: Nearest first | coach_profiles | location_lat, location_lng |
| Sort: Highest rated | coach_profiles | rating_avg |
| Sort: Price low to high | coach_sports | price_individual_pence |
| Sort: Most available | availability_templates | (calculated from template) |

### Section 4.4 — Parent Features

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Sign up / Log in | user_profiles | auth_user_id, auth_provider |
| Terms acceptance | user_profiles | terms_accepted_at |
| Create & manage child profiles | child_profiles | all columns |
| Search coaches | coach_profiles, coach_sports, availability_templates | — |
| Instant booking | bookings | status = 'confirmed' (default) |
| Secure payment via Stripe | payment_intents | stripe_payment_intent_id |
| Booking confirmation | bookings | status, created_at |
| Booking history | bookings | booked_by_user_id |
| Cancel booking | bookings | cancelled_at, cancelled_by |
| Refund processing | refunds | all columns |
| Message coach (post-booking) | bookings | messaging_unlocked |
| Leave review & rating | reviews | all columns |
| Apply promo codes | promo_codes, bookings | promo_code_id, discount_applied_pence |
| Child Training Passport — view | passport_entries | child_profile_id |
| Training Passport privacy controls | child_profiles | passport_privacy |
| Child to Player transition | child_profiles | transition_status, transitioned_player_id |
| Notification preferences | notification_preferences | all email/push columns |
| Parent profile photo | user_profiles | avatar_url |

### Section 4.5 — Player Features

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Sign up / Log in (16+ age gate) | player_profiles | date_of_birth (enforced in API) |
| Create & manage own profile | player_profiles | all columns |
| Player profile photo | user_profiles | avatar_url |
| Own Training Passport — view | passport_entries | player_profile_id |
| Training Passport privacy controls | player_profiles | passport_privacy |
| Search & filter coaches | coach_profiles, coach_sports | — |
| Instant booking | bookings | player_profile_id |
| Secure payment | payment_intents | — |
| Booking history | bookings | booked_by_user_id |
| Cancel booking | bookings | cancelled_at, cancelled_by |
| Message coach | bookings | messaging_unlocked |
| Leave review | reviews | reviewer_user_id |
| Apply promo codes | promo_codes, bookings | promo_code_id |
| Notification preferences | notification_preferences | — |

### Section 4.6 — Coach Features (Free)

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Sign up / Log in | user_profiles | auth_user_id |
| Create & manage profile | coach_profiles | bio, years_experience, etc. |
| Coach photos | coach_photos | photo_url, is_primary |
| List multiple sports | coach_sports | sport_id (multiple rows) |
| Set pricing per sport & session type | coach_sports | price_individual_pence, price_group_pence |
| Weekly availability template | availability_templates | day_of_week, start_time, end_time |
| Multiple time blocks per day | availability_templates | multiple rows per day_of_week |
| Block out specific dates | blocked_dates | blocked_date |
| Define cancellation policy window | coach_profiles | cancellation_window_hours |
| Min / Max advance booking window | coach_profiles | min_advance_hours, max_advance_days |
| Auto-confirmed bookings | bookings | status = 'confirmed' |
| View booking details | bookings | all columns |
| View child medical notes | child_profiles | medical_notes (via RLS) |
| Cancel booking → refund | bookings + refunds | cancelled_by = 'coach' |
| Message parent/player | bookings | messaging_unlocked |
| Basic session notes | session_notes | notes, is_shared_with_parent |
| Receive reviews | reviews | coach_profile_id |
| Rating visible to parents | coach_profiles | rating_avg, rating_count |
| Stripe Connect payouts | coach_profiles | stripe_account_id, stripe_onboarding_complete |
| Payout 48hrs after session | payouts | scheduled_at, bookings.payout_eligible_at |
| DBS verified badge | dbs_verifications | status, coach_profiles.dbs_status |
| Notification preferences | notification_preferences | — |

### Section 4.7 — Coach Features (Premium)

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Featured placement in search | coach_profiles | is_featured |
| Structured performance reports | performance_reports | all columns |
| Training Passport — view & contribute | passport_entries + performance_reports | — |
| Skills progression tracking | performance_reports | overall_rating, strengths, areas_to_improve |
| Advanced analytics & earnings | payouts + bookings | (calculated) |
| Financial dashboard for tax filing | payouts + payment_intents | (calculated by financial year) |
| Payout history & commission breakdown | payouts + payment_intents | commission_pence |

### Section 4.8 — Super Admin Features

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Create admins + permission levels | admin_roles | permission_level |
| Sports config | sports | name, slug, is_active, sort_order |
| Qualification types | qualification_types | sport_id, name, issuing_body |
| Regions & currency | countries | currency_code, default_commission_rate |
| Business rules | platform_config | all columns |
| Subscription engine | subscription_tiers + tier_features | all columns |
| Special tiers (trial, partner, etc.) | subscription_tiers | is_default, sort_order |
| User management | user_profiles + user_roles | — |
| Suspend / ban accounts | coach_profiles | is_suspended, is_flagged |
| GDPR right to deletion | user_profiles | deletion_requested_at |
| Approve / reject DBS | dbs_verifications | status, reviewed_by_admin_id |
| Dispute management | disputes | all columns |
| Promo codes | promo_codes | all columns |
| Featured coaches manually | coach_profiles | is_featured |
| Feature flags | feature_flags | key, enabled |
| Content management (pages/templates) | content_pages | key, type, content |
| Audit log | audit_logs | all columns |

### Section 5 — Business Model

| PRD Requirement | Table | Column(s) |
|---|---|---|
| 10% booking commission | bookings | commission_rate, commission_pence |
| Commission added ON TOP | bookings | parent_total_pence = coach_price + commission |
| Premium subscription monthly | subscription_tiers | price_monthly_pence |
| Premium subscription annual | subscription_tiers | price_annual_pence |
| DBS verification fee £29.99 | platform_config | dbs_verification_fee_pence |
| Payout 48hrs after session | platform_config | default_payout_delay_hours |
| Parent cancels before window → refund | refunds | reason = 'parent_cancelled_before_window' |
| Parent cancels within window → no refund | bookings | cancellation_window_hours |
| Coach cancels → full refund | refunds | reason = 'coach_cancelled' |
| Coach cancels repeatedly → flagged | coach_profiles | is_flagged |
| Cancellation window 24hrs default | coach_profiles | cancellation_window_hours |
| Configurable payout timing | platform_config | default_payout_delay_hours |
| Multi-currency from day 1 | countries | currency_code |
| Currency on every price | bookings, coach_sports, etc. | currency column |

### Section 6 — Notifications

| PRD Requirement | Table | Column(s) |
|---|---|---|
| Booking confirmed (email+push+in-app) | notifications | type = 'booking_confirmed' |
| Session reminder (email+push+in-app) | notifications | type = 'session_reminder' |
| Refund processed | notifications | type = 'refund_processed' |
| Performance report available | notifications | type = 'performance_report' |
| Review reminder | notifications + bookings | review_requested_at |
| Child transition notification | notifications | type = 'child_transition' |
| Payout processed | notifications | type = 'payout_processed' |
| Payout failed | notifications | type = 'payout_failed' |
| DBS verification approved | notifications | type = 'dbs_approved' |
| Usage limit approaching | notifications | type = 'usage_limit' |
| OneSignal push token | notification_preferences | onesignal_subscription_id |
| Email preferences | notification_preferences | email_* columns |
| Push preferences | notification_preferences | push_* columns |
| SMS (Phase 2) | user_profiles | phone |
| WhatsApp (Phase 3) | user_profiles | whatsapp_number |

### Section 8.4 — Compliance

| PRD Requirement | Table | Column(s) |
|---|---|---|
| GDPR right to deletion | user_profiles | deletion_requested_at |
| Terms & Conditions acceptance | user_profiles | terms_accepted_at |
| Privacy Policy (content) | content_pages | key = 'privacy' |
| Cookie consent (content) | content_pages | key = 'cookie_policy' |
| Child data protection (COPPA) | child_profiles | RLS policies + parent_profile_id |
| PCI DSS | payment_intents | No card data stored (Stripe handles) |
| Audit log | audit_logs | all admin actions |

---

*This matrix must be reviewed and signed off before any migration file is written.*
*Last reviewed: March 2026*
*Reviewed by: Lasith Jayarathne*

