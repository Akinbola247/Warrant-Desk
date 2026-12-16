-- Identity verification moves to Self (self.xyz) for people: a zero-knowledge
-- proof from the chip of a passport or biometric ID card, screened against
-- OFAC. Businesses are verified by the operator's compliance desk from their
-- registration details, submitted by an owner who is verified themselves.

alter table verifications alter column provider set default 'self';
alter table verifications alter column level_name drop not null;

-- The Self session the person was last sent to.
alter table verifications add column session_id text;
-- Self's identifier for the person: stable per person for this operator,
-- unlinkable elsewhere. One person verifies one account.
alter table verifications add column nullifier text;
create unique index verifications_nullifier_key on verifications (nullifier) where nullifier is not null;
-- Why a verification did not succeed, in words the person can act on.
alter table verifications add column reason text;

-- A business's registration, as submitted for review.
alter table verifications add column business jsonb;
alter table verifications add column submitted_by uuid references users(id) on delete set null;
alter table verifications add column reviewed_by uuid references users(id) on delete set null;
alter table verifications add column reviewed_at timestamptz;
