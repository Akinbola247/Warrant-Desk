-- Officers' access through the account's team policy.
--
-- An officer given access this way is a delegated signer on the account's
-- owner rule: `member` is their own passkey account, which approves for
-- them. `valid_until` is the last ledger of their access, or null for none.
-- Such access has no rules of its own (`rules` is `{}`). Access given the
-- earlier way, with rules holding the officer's passkey, has no `member`.
alter table account_signers add column member text;
alter table account_signers add column valid_until bigint;
