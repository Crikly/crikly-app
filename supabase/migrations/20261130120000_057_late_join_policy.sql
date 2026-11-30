-- Migration 057: late_join_policy — coach-chosen late-join rule (LATE-JOIN-1)
-- ============================================
-- Until now a block programme that had already started was sold at the full
-- block price and the coach was paid in full (BUG-PAST-PROGRAMME "option D").
-- group_programmes.late_joining_allowed (migration 20260331233640) was meant
-- to control this but was never read, could not be edited after creation
-- (Fix-59), and the create form lost the coach's choice, so its stored value
-- is unreliable: it is false on practically every programme while the real
-- behaviour has always been "late joiners allowed at full price".
--
-- This migration adds a three-value rule the application actually enforces:
--   not_allowed — closed to new parents once the first session has started
--   full_price  — late joiners pay the whole block price (today's behaviour)
--   pro_rata    — late joiners pay for the remaining sessions only (BR-18)
--
-- Additive and safe on live rows:
--   * group_programmes.late_join_policy is NOT NULL DEFAULT 'full_price'. A
--     constant default needs no table rewrite; the inline CHECK is validated
--     with one brief read-only scan under the ALTER TABLE lock. It gives
--     EVERY existing programme today's behaviour. Nothing is derived from
--     late_joining_allowed, on purpose (see above).
--   * group_programme_enrolments.late_join_policy is a nullable snapshot of
--     the programme's rule at the moment of purchase. NULL on every existing
--     enrolment, on per-session enrolments and on coach-added (offline)
--     participants (by convention in the application, not enforced against
--     payment_model here). No data is written.
--   * late_joining_allowed is left in place, unchanged. The application no
--     longer writes or reads it.
--   * No existing column, constraint, function or policy is altered. RLS is
--     untouched: the existing row-level policies on both tables already
--     govern every column, and there are no column-level grants.
--
-- Deploy order: apply this migration to an environment BEFORE deploying the
-- LATE-JOIN-1 application code to it (the enrolment routes select and insert
-- the new columns).

ALTER TABLE group_programmes
    ADD COLUMN late_join_policy text NOT NULL DEFAULT 'full_price'
        CONSTRAINT group_programmes_late_join_policy_check
            CHECK (late_join_policy IN ('not_allowed', 'full_price', 'pro_rata'));

ALTER TABLE group_programme_enrolments
    ADD COLUMN late_join_policy text NULL
        CONSTRAINT group_programme_enrolments_late_join_policy_check
            CHECK (late_join_policy IS NULL
                   OR late_join_policy IN ('not_allowed', 'full_price', 'pro_rata'));

COMMENT ON COLUMN group_programmes.late_join_policy IS
    'LATE-JOIN-1: what a new parent may do once the first session of a block programme has started. not_allowed = closed; full_price = pays the whole block price (default, the behaviour before this column existed); pro_rata = pays block_price_pence x remaining / total sessions (BR-18). Read only on the block_upfront enrolment path. Supersedes late_joining_allowed.';

COMMENT ON COLUMN group_programmes.late_joining_allowed IS
    'DEPRECATED (LATE-JOIN-1, migration 057): never enforced and its stored values are unreliable. Use late_join_policy.';

COMMENT ON COLUMN group_programme_enrolments.late_join_policy IS
    'LATE-JOIN-1: snapshot of group_programmes.late_join_policy when this block enrolment was bought. Audit only: the amounts charged live in coach_amount_pence / parent_total_pence, so changing the programme rule later never affects an existing enrolment. NULL for enrolments made before migration 057, per-session enrolments and offline participants.';

-- PostgREST schema-cache reload so the new columns are visible to the API
-- without a restart (same pattern as migrations 033 and 056).
NOTIFY pgrst, 'reload schema';
