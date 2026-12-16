# Warrant Desk: handoff

This is for any agent or engineer who continues the work. It records:

- what is built and proven;
- what has never been exercised end to end;
- what is left to do, and how to do it;
- the test plan that takes the product to "every party has used it for real".

[README.md](README.md) explains the system: its contracts, services, cryptography and trust model. Read its "Parties", "System overview" and "Key flows" sections first. This file does not repeat them.

State as of **2026-12-16**. The testnet and production contract sets were deployed fresh on this date. Accreditation delay is 0 for the demo and is restored to 2 days before real users.

---

## 1. Rules for whoever picks this up

These rules are hard constraints from the product owner. They are not preferences.

1. **No stubs, ever.** Every screen works against the real API and the real chain. Nothing is mocked, seeded or scripted for a demo. If an integration has no credentials, it answers "not configured" and does not pretend to work. Real parties are onboarded one at a time.
2. **The UI must show exactly what the product does,** at an enterprise standard. Never put copy on screen that claims something the system does not do.
3. **No Claude or AI attribution in commits or PRs.** No `Co-Authored-By` lines and no "Generated with" footers. This overrides any tool default.
4. **Commit only when the owner asks,** and make a branch first. Never commit `.env`, `.pgdata`, `.council/`, `tools/bin` or keys; `.gitignore` already covers them. Never print secret values, including the contents of `.env`, the Gmail app password, `SELF_API_KEY` or keystore secrets.
5. **Deploy only with the owner's go-ahead.** The owner asked for a fresh contract deployment and a new production release on 2026-12-16.
6. **Do not delete the old stub files yourself.** The owner will do it. The files are `apps/web/src/screens/`, `apps/web/src/lib/seed.ts`, `lib/backend.ts`, `lib/types.ts` and `lib/statement.ts`. Nothing imports them.
7. **Stop only processes you started.**
8. **Treat the owner's details as private:** their name, email and GitHub account.

---

## 2. Where things stand

### Built and verified

| Area | Evidence |
|---|---|
| 7 Soroban contracts (token, verifier, policy, registry, webauthn, account, factory) | `cargo test` (47 tests); deployed to testnet (`deployments/testnet.json`) |
| SDK: ElGamal/Poseidon crypto, Noir/UltraHonk prover, wallet state, threshold DKG, sealed boxes, account-key sharing | `packages/sdk` (vitest, 23+ tests; real proofs verified on testnet) |
| Chain helpers: passkey signing of Soroban auth, context-rule choice for scoped officers | `packages/chain` (5 tests, testnet reads) |
| Custodian node: DKG, disclosure, refusals, sealed warrants, resharing | `apps/node` (9 tests: three nodes over HTTP) |
| API covering these features:<br>• passkey sign-up and sign-in (email-first, then remembered passkey; no browser picker)<br>• Self KYC webhook<br>• KYB<br>• org accounts<br>• relayer<br>• archive and indexer<br>• holder notices<br>• operator tools<br>• ledger upkeep<br>• officer access | `apps/api`: 9 files, 41 tests green. The suite includes `access.test.ts`, which on testnet:<br>• grants a scoped officer;<br>• has that officer register a confidential balance with a real proof;<br>• refuses the officer's attempt to touch rule 0;<br>• revokes the officer. |
| Confidential wallet on testnet: register, deposit, merge, pay, withdraw, rebuild from events | `apps/api/src/wallet.test.ts` against the live council |
| Council on testnet: phase 1 (active), epoch 1, 3 seats, auditor key generated, live key-share pairs open real token events | `scripts/council-local.sh status`; node tests |
| Ledger rent: every instance and code entry of the dev deployment extended to 90 days (19 entries, 467.7 XLM), plus the 6 production instances | `ttl_watch` table; Operator → Overview → "Ledger upkeep" |
| Web app: every party's screens, built and type-checked (`tsc` + `vite build`) | Pages listed in §4 |

### Live testnet state (dev deployment)

- **1 user:** the owner. That user owns all 5 orgs:
  - Warrant Desk Ltd (operator);
  - Warrant Desk Custody Services Ltd: seat 1, **not** independent;
  - Meridian: seat 2, independent;
  - Open Ledger: seat 3, independent;
  - Thameside (authority).
- All 5 orgs have deployed accounts. The 3 nodes are controlled by the owner's passkey and run locally.
- **Proposals:** #1 and #2 cancelled. **#3 executed: Thameside is accredited** (FinancialRegulator, kind 1, GB, status active).
  - GB has no profile of its own, so it falls back to `baseline`, which allows every kind.
  - **No `AssignCountry` step is needed.** An earlier note said one was; that note was wrong.
- **Baseline rules:**

  | Kind | Expiry | Notice embargo | Look-back window |
  |---|---|---|---|
  | TaxAuthority (0) | 30 d | none | 366 d |
  | FinancialRegulator (1) | 30 d | 90 d | 366 d |
  | Court (2) | 60 d | 180 d | 1830 d |

- **Registry delays:** accreditation **0** on the next deployment (demo). Restore to 2 days before real users. Custodian change and scope change stay 7 days. The authority checklist reads the value from the chain.
- **Persona mailboxes:** this deployment uses the owner's mailbox for the operator only. Before a public demo, give each other role its own inbox and do not reuse the operator mailbox: a holder, a business payroll admin, an authority officer, a tax officer, and one person for each custodian seat. Those inboxes are not created yet.
- **Activity so far:** 0 KYC verifications. 0 warrants ever filed. 98 indexed events, all token events from the wallet tests.
- **Integrations:** Self is only partly configured.
  - `SELF_FLOW_ID` is blank and `SELF_WEBHOOK_SECRET` is missing.
  - `SELF_API_KEY` and SMTP are set.
  - The Overview shows 6 of 8 services configured.

### Never exercised end to end by real people through the UI

This is the gap between "built" and "fully working":

- a person completing Self KYC and getting `verified` on-chain;
- two different people sending each other confidential USDC from the web app;
- a business going through KYB and then running payroll;
- an officer of a business paying from the org wallet in the browser (only the API test has done this);
- **a warrant's full life:**
  1. filed by Thameside;
  2. reviewed and approved 2-of-3 by custodians;
  3. disclosed by the nodes;
  4. statement opened by the authority;
  5. shown in the public log;
  6. holder notified;
- a sealed warrant and its later subject reveal;
- `ReplaceCustodian` and `RefreshShares` on-chain;
- deny-list enforcement against a live holder;
- wallet recovery on a fresh device.

---

## 3. Running it locally

**Prerequisites** (once):

- `pnpm install`
- Postgres data lives in `.pgdata` (port 54329); databases `warrant_desk` and `warrant_desk_test`.
- These stellar CLI keystore identities must exist:
  - `wd-admin`, `wd-kyc`, `wd-desk`, `wd-operator`;
  - `wd-relay-1..3`;
  - `wd-node-1..3`.

  They already exist on the owner's machine.
- `apps/api/.env` holds the Self and SMTP secrets. It is gitignored; the template is `apps/api/.env.example`.

**Start**, one terminal each:

```sh
pg_ctl -D .pgdata -o "-p 54329" -l .pgdata/server.log start
scripts/dev-api.sh                                  # API on :8080. Not watch mode: restart after every API change
cd apps/web && pnpm exec vite --port 5179 --strictPort   # web on http://localhost:5179, proxies /api
scripts/council-local.sh start                     # custodian nodes on :8091-8093
```

**Check it's ready** (read-only; exit code 1 if something blocks a run):

```sh
node scripts/preflight.mjs        # API, archive lag, integrations, web, council, each node's share and index, authorities, relayer XLM
```

On 2026-12-14 everything passed except Self, which was not configured.

**Stop:**

```sh
scripts/council-local.sh stop
# Ctrl-C the API and vite terminals
pg_ctl -D .pgdata stop -m fast
```

**Gotchas:**

- **Use `http://localhost:5179`, never `127.0.0.1`.** WebAuthn's rpId is `localhost`, and an IP address is not a valid RP ID.
- **Every project on this machine shares the `localhost` passkeys.** Sign-in therefore asks for the email first, or uses the remembered passkey, so the browser never shows its list.
- **Migrations run when the API starts.** The owner's running API must be restarted to pick up migrations 005–007 and the officer-access and upkeep code.
- **Run side servers for tests on other ports** (API :8085, web :5185) with `INDEXER_ENABLED=false`, so they don't fight the main indexer. A second vite instance needs `--bypass-lock`.
- **Headless browser tests:** use a fresh Chrome profile and a CDP virtual authenticator (`hasPrf: true`, `hasUserVerification: true`, `isUserVerified: true`). A stale profile gives `NotAllowedError`.
- **Tests:**
  - `cd apps/api && npx vitest run`: drops and recreates `warrant_desk_test`, and some suites use testnet.
  - Also run `packages/sdk`, `packages/chain`, `apps/node`, and `cd contracts && cargo test`.
- **`@stellar/stellar-sdk` 17.5 uses the property-style XDR API.** Write `x.type` / `x.value` and `inv.function.contractFn.contractAddress`, not `.switch()` or `.contractFn()`.

---

## 4. Map of the product, by party

| Party | Web routes | API | On-chain |
|---|---|---|---|
| Holder | `/signup`, `/signin`, `/home`, `/verify` (Self KYC), `/wallet`, `/access` ("who looked": notices and warrants about me), `/security` (passkeys) | `/auth/*`, `/kyc/*`, `/me*`, `/relay/*`, `/archive/*` | policy (verification), token (confidential balance), account (passkey smart account) |
| Business | `/org/:id` (KYB, account, members, **who can sign**), `/org/:id/wallet`, `/org/:id/payroll` | `/orgs/:id*`, `/orgs/:id/kyb`, `/orgs/:id/access*` | org smart account; officers get scoped context rules |
| Authority | `/org/:id/warrants`, `/warrants/new`, `/warrants/:id` | via relay (filing is a registry call signed by the org account) | registry `file_warrant`, statement opened in the browser with the disclosed shares |
| Custodian | `/org/:id/review`, `/review/:id`, `/council`, `/node` | `PUT /orgs/:id/node` | registry votes and seat acceptance; node `/warrants/:id/disclosure`, DKG |
| Operator | `/operator/:id` (Overview: services, relayer, upkeep), `/organizations` (invite, KYB queue), `/council` (seat, proposals), `/enforcement` (deny list, suspend requester), `/audit` | `/operator/*` | registry proposals (`AccreditRequester`, `SetProfile`, `AssignCountry`, `ReplaceCustodian`, `RefreshShares`), policy deny list |
| Public | `/public/log`, `/warrants/:id`, `/council`, `/authorities`, `/refusals`, `/deny-list`, `/rules` | `/public/*` | read-only |

---

## 5. End-to-end test plan

Run the phases in order. Each step says **how** to run it and **what passing means**. Record results in a table at the bottom of this file, with date, pass or fail, and tx hashes, so the next agent knows what has been proven.

You need **several real passkey holders**. Each holder needs a separate PRF-capable authenticator. Options:

- the owner's laptop (Touch ID);
- their phone, through the hybrid (QR) flow;
- a second Chrome profile with a different iCloud or Google password manager;
- for automated runs, CDP virtual authenticators.

Every holder also needs **their own identity document** for Self, because the API enforces one document per account. With an `sk_test_` key, Self accepts mock passports created in the Self app. Make one mock document per test person.

### Phase 0: prerequisites (owner actions)

0. Run `node scripts/preflight.mjs` before and after this phase.
1. **Restart the API.** Expect `migrations applied` in the log, or nothing if they were already applied. Operator → Overview loads with the "Ledger upkeep" card.
2. **Self:**
   - Create a verification flow in the Self dashboard, and put its UUID in `SELF_FLOW_ID`.
   - Create a webhook and put its signing secret in `SELF_WEBHOOK_SECRET`.
   - The webhook needs a public URL. Locally, run a tunnel to the vite port:

     ```sh
     cloudflared tunnel --url http://localhost:5179
     ```

     Then register `https://<tunnel>/api/webhooks/self`. Vite proxies `/api` to :8080.
   - `PUBLIC_ORIGIN` stays `http://localhost:5179`, because passkeys are bound to it. Only the webhook goes through the tunnel.
   - Pass: `pnpm --filter api check` reports Self OK, and Overview shows 8 of 8 services.
3. **SMTP:** `pnpm --filter api check --to <owner email>` delivers a test email. Rotate the Gmail app password; it was shared during development.
4. **Relayer channels funded:**
   - Overview → relayer shows balances. Each channel needs XLM for fees and rent; upkeep spends about 470 XLM per 90 days.
   - On testnet, top up with `stellar keys fund wd-relay-N --network testnet` (friendbot).

### Phase 1: operator

1. **Sign in** as the operator admin. Use email first, then Touch ID: one prompt only, with no passkey list. Pass: you land on `/home`, then reach `/operator/<id>`.
2. **Overview:**
   - Every service shows configured.
   - Relayer shows activity for the last 24 hours.
   - The upkeep card says Healthy, and the "nearest to expiring" entries are about 90 days out.
3. **Invite organizations:** Organizations → invite. Create:
   - a business, e.g. a real test company the owner controls;
   - optionally, a second authority.

   Pass: the invitation email arrives; the link `/join/<token>` works.
4. **KYB queue:** after a business submits KYB (Phase 3), approve it here. Pass:
   - the org's status flips;
   - the verification is written to the policy on-chain (check the tx in Audit);
   - the business account can now hold a confidential balance.
5. **Deny list:** see Phase 7.

### Phase 2: holders, private sending and receiving (the core of the product)

Use two people, **Ada** and **Ben**, each on their own authenticator and with their own mock document.

1. **Sign-up:** `/signup` → email code → passkey. Pass: `/home`, and the account is deployed. Account rows in `/me` move from pending to deployed through the relayer.
2. **KYC:** `/verify` → start Self → scan with the Self app. Self calls the webhook, and the API writes `verified` with the holder's country to the policy contract using the KYC key. Pass:
   - `/verify` shows Verified;
   - the policy reads verified for the account;
   - Overview shows 1 verification.

   If it hangs, check the tunnel and the webhook secret. A webhook signed with the wrong secret is rejected with 401, which is correct behaviour.
3. **Unlock and register the confidential balance:** `/wallet` → register. The browser derives the keys from passkey PRF, generates a Noir proof and relays `register`. Pass: the wallet shows a confidential balance of 0.00, and the indexer sees the `register` event.
4. **Fund with public USDC (classic → intake G → C):**
   - Copy the **Deposit address** (`G…`) from Receive — not the confidential C-address.
   - Pay that G with classic USDC (Circle faucet, LOBSTR, DEX path-payment + Payment, employer payroll).
   - The API watcher SAC-forwards G → C within ~20–40s. Pass: "Public USDC" rises and the intake G balance returns to 0.
   - Optional: a Soroban wallet can still SAC-transfer straight to the C-address.
5. **Wrap into confidential (deposit + merge):**
   - With an unlocked session and public USDC > 0, the wallet **auto-wraps** (passkey for the money txs). Pass: Public USDC → 0, spendable rises; toast confirms the move.
   - Manual path still works: Add funds → amount (deposit then merge in one action).
   - After a Withdraw in the same session, auto-wrap is skipped so withdrawn public USDC is not pulled back.
6. **Private send, Ada → Ben:**
   - Ben shares his address from the Receive tab.
   - Ada: Send → Ben's C-address → amount. The browser proves the transfer and the relayer submits it.
   - Pass:
     - on-chain, the explorer shows the transfer **without an amount**;
     - Ada's balance drops;
     - Ben sees it as incoming;
     - Ben merges, and his spendable balance rises.
7. **Ben pays Ada back,** the same flow in reverse. Do it to prove both directions with real wallets.
8. **Limits:** check that the monthly-limit figures on the wallet card match the policy's `monthly_limit` and `month_usage`.
9. **Withdraw:** Withdraw → to own address or a G-address. Pass: the public USDC balance rises; the confidential balance falls.
10. **Recovery:** Ada signs in on a fresh browser profile or another device using the same passkey (synced through iCloud or Google). Pass: the wallet rebuilds from archive events, and its balance equals the on-chain commitment. `wallet.test.ts` proves this in code; this step proves it in the UI.
11. **Negative tests:**
    - Sending to an unverified address fails with a clear message, not a raw error.
    - Sending more than the spendable balance is refused before any proof is generated.
    - A device without PRF can sign in but sees the "this device can't hold a confidential balance" message.

### Phase 3: business, officer access and payroll

1. The business owner accepts the invitation (`/join/<token>`), signing in by email.
2. **KYB:** `/org/:id` → submit company details. The operator approves (Phase 1 step 4).
3. **Org account:** `/org/:id` → deploy account. Pass: deployed, with the creator's passkey on rule 0.
4. **Give an officer access:**
   1. Invite a second person as officer. They sign up with their own passkey.
   2. The officer sets up receiving: this registers a sealing key from their passkey PRF.
   3. The creator opens "Who can sign for the account" → Give access.

   This adds `CallContract` rules for token and USDC only, and seals the account's spending key to the officer. Pass: the officer opens `/org/:id/wallet` and sees the balance. This is officer access as tested in `access.test.ts`, now done through the UI.
5. **The officer pays from the org wallet.** Pass: a relayed tx signed by the officer's passkey, under the officer's rule ids.
6. **The officer tries anything outside scope,** for example a registry call. Pass: the UI shows "your access to this account does not cover calls to …".
7. **Payroll:** `/org/:id/payroll` → add Ada and Ben with amounts → run. Pass: one confidential transfer per payee, and both see them as incoming.
8. **Remove the officer:**
   1. Remove access in the UI; the rules come off on-chain.
   2. The API refuses the deletion with 409 until no rule holds the officer's passkey.

   Pass: the officer can no longer sign. Known limitation: they can still *read* the balance, because the token has no key rotation; the UI warns about this.

### Phase 4: authority files a warrant

Thameside is accredited and active, and GB uses `baseline`.

1. Sign in, then open `/org/<thameside>/warrants/new`.
2. File a **named warrant** against Ada's account. Use kind FinancialRegulator, a period inside the 366-day window, and a legal basis and reference.

   Pass:
   - `warrant_filed` appears on-chain;
   - it is listed in `/public/log`;
   - the warrant page shows "awaiting custodians".
   **A ready-made first subject, so you don't need Phase 2 done first.** The API wallet test left a GB-verified holder with real confidential activity on 2026-12-12, after the council activated:

   - Subject: `CCEV5O6M24KY6HAI2FKZPU2AFJQGHEKVIHW5LHUXV546ESCUDTD4K2VB` (`country_of` = GB, checked 2026-12-14).
   - Period: from 2026-12-12 to 2026-12-12. Attach any PDF as the instrument.
   - **The correct statement has exactly 2 lines:**
     - *sent* 1.2500000 USDC to `CADQGGXPP7DLXFD6MGZETIHAJJVIOHGAUDY5FCOZBX52IGE5HMRSVBYH`, balance after 1.7500000 (tx `d25ec1c5…`);
     - *withdrawn* 0.5000000, balance after 1.2500000 (tx `629a17dd…`).
   - The deposit and merge are not in a statement by design, because only transfers and withdrawals are disclosed.
   - No holder notice is expected: this account has no user in the dev database.

   Re-checked 2026-12-15: still `country_of` = GB and authorized on policy `CC7V52N6…3DD4`; archive still has the transfer and withdraw above. Thameside account `CAGXK725…T43Z` is active. GB has no country assignment, so filing uses **baseline** (FinancialRegulator: 366-day window, 90-day seal, 30-day expiry).

   The registry also has 6 more such test pairs; see the `event_accounts` table.
3. File a **sealed warrant**, where the subject is hidden until reveal, against Ben.
4. Negative tests:
   - A period outside the window is refused.
   - An unaccredited org cannot reach the page, or the contract refuses it.

### Phase 5: custodians review and disclose

All 3 seats are held by the owner's passkey for now, so one person can play every seat. Switch orgs in the shell.

1. Open `/org/<seat org>/review` → the warrant → **approve** from seat 2, then seat 3, so that 2 of 3 approve.
2. **Refusal path:** on a second test warrant, refuse from two seats. Pass: it appears in `/public/refusals` with the reasons.
3. **Disclosure:** once approved, each node sees the approval through its indexer.
   - Each node computes its partial decryption of the subject's transfer events inside the period and posts it, through `/warrants/:id/disclosure` on each node.
   - Pass: the node pages show the disclosure delivered.
4. **The authority opens the statement (report):** `/org/<thameside>/warrants/:id` → Collect the disclosure. The browser combines 2 of 3 shares and decrypts.

   Pass: the statement lists Ada's real transfers from Phase 2, with amounts and counterparties, inside the period only. Amounts must match what Phase 2 sent.
   **Export:** **Export CSV** downloads a report with metadata (`warrant`, `subject`, period, custodian seats, `scope_hash`) plus one row per line. Strengthened 2026-12-15. Signed PDF / on-chain export hash is still P1 #11.
5. **Holder notice:**
   - Named filings notify the holder on `warrant_filed` (and later on approve/disclose). Sealed filings stay silent until `subject_revealed`.
   - FinancialRegulator may seal up to **90 days** (baseline); TaxAuthority may **not** seal (`max_embargo_days: 0`), so a named tax warrant is the fast path for a live notice in the hackathon.
   - **Demo path (now): use Thameside** (`CAGXK725…T43Z`, FinancialRegulator, already accredited). File a **named** warrant (notify now — do not seal) against the ready-made subject below so Phase 4–5 (approve → disclose → open statement → CSV) can run without waiting on tax accreditation. Sealed/90-day-embargo demos can wait.
   - **Tax authority (hackathon notices without seal option):** `HM Revenue & Customs (test)` account `CD2PXSLU…GAHI`, org `4af5615d…df84`. Proposal **#4** `AccreditRequester` is **queued** with seats 1+2 approved; `executableAt` **2026-12-17 21:18 UTC** (~2-day lock). After that: Operator → execute proposal #4, then file a named tax warrant for the no-seal notice path.

   Pass: Ada gets an in-app notice on `/access` and an email linking to `/access`. That link was fixed on 2026-12-14; it previously pointed to a dead route. (Ready-made subject `CCEV5O6M…` has no user row — use a personal account in the DB if you need the email.)
6. **Sealed subject reveal:** after the sealed warrant's reveal condition, the subject appears in the public log, and Ben gets a notice.
7. **Expiry:** an approved but undisclosed warrant past its expiry should show expired.

### Phase 6: council governance

Operator org: `71c39f4d-bb6f-4062-b512-a15082912216` → `/operator/71c39f4d-bb6f-4062-b512-a15082912216/council` → **Proposals** tab.

1. **`RefreshShares`:** **Propose a share refresh** (passkey). Custodian seats vote 2 of 3; after the timelock, **Execute**. Nodes on `:8091–8093` must be up (checked 2026-12-15: all 200). Preview against live registry would open as proposal **#5**.

   Pass:
   - the epoch increments (today **epoch 1**);
   - the auditor public key is **unchanged**;
   - warrant **#1**’s statement still opens after the refresh (same scope / amounts).

   Every custodian node must be online at execute/reshare.
2. **`ReplaceCustodian`:** nominate a new org for seat 1 (the operator-affiliated one, Warrant Desk Custody Services). This is the path to a fully independent council.
   - It has a 7-day delay, so **start it early** (see §8).
   - The nominee accepts from its Council page; the nodes reshare to the new seat.
3. **`SetProfile` / `AssignCountry`:** optionally add a GB-specific profile. This also has a 7-day delay. It is not needed for the demo (GB already uses **baseline**).
4. **Do not block on HMRC:** proposal **#4** `AccreditRequester` is already queued (executable **2026-12-17 21:18 UTC**). Execute it from the same Proposals table when due.

### Phase 7: enforcement

1. **Deny list:** Operator → Enforcement → deny Ben's account, with a reason.

   Pass:
   - Ben cannot send or receive; the token's policy hook refuses, and the UI shows why;
   - `/public/deny-list` lists him.

   Then lift the entry and check that Ben works again.
2. **Suspend a requester:** suspend Thameside. Pass: new filings are refused; existing warrants still show.

### Phase 8: public transparency

- Open every `/public/*` page while signed out. Pass:
  - real data only;
  - council seats show their independence flags;
  - the rules table matches the baseline above;
  - the authorities list shows Thameside;
  - the log shows every warrant filed in Phases 4–5.

### Automating it

After the manual pass, turn Phases 2–5 into one Playwright or Puppeteer script under `apps/web/e2e/`:

- use CDP virtual authenticators with PRF, one per person;
- point the API at testnet;
- KYC can't be automated with a real Self scan. Run the KYC step manually once per test identity, and reuse those verified accounts. Do **not** add a KYC bypass, because that would be a stub.

How to keep the KYC step real:

1. Run Chrome **headful** with a CDP virtual authenticator for each test person.
2. The script pauses on `/verify`, where the page shows Self's QR or link. A person scans it with the Self app, using a mock passport (`sk_test_` key).
3. The real webhook arrives through the tunnel, and the script continues once `/me` reports approved.
4. Store each virtual authenticator's private key and credential id in a gitignored file, so later runs reuse the verified accounts without scanning again. The passkey must be the same one, because the account and its PRF keys come from it.

Plumbing that already exists in earlier sign-in tests:

- CDP connection, console and network capture;
- `WebAuthn.addVirtualAuthenticator` with `hasPrf: true`, `hasUserVerification`, `isUserVerified` and `automaticPresenceSimulation`.

For sign-up, the email code is stored hashed. Read it from a real inbox, or point a side API's `SMTP_URL` at a small local SMTP listener inside the script. That uses real SMTP transport, not a stub.

Proof generation runs in the page, so expect tens of seconds per proof in headless Chrome, and set generous timeouts.

Judges reward "working product": a recorded run of this script is strong evidence.

---

## 6. Work remaining, prioritised

### P0: needed for a working product and a valid submission

| # | Item | How |
|---|---|---|
| 1 | **Complete Self configuration and the first real KYC** | §5 Phase 0, step 2. Without it, nobody new can hold confidential USDC |
| 2 | **Run §5 Phases 1–5 for real** and record results | As written above. Fix every rough edge found in the UI copy or errors as you go |
| 3 | **Git history and a public repo** | The repo has **no commits** and no remote. The owner decides when to make the first commit and push to a public GitHub repo. No AI attribution |
| 4 | **The "only work done during the hackathon counts" risk** | Most of the code was written 2026-12-11 to 12-14, before or at the opening. The owner must decide how to present this honestly. Options: disclose prior work in the submission, and/or make everything built from now on clearly dated commits. Do not backdate or fake history |
| 5 | **Start `ReplaceCustodian` for seat 1 now** if a real independent custodian is available | It has a 7-day delay. A council with seats held by real, separate organisations is the product's core trust claim. Today all 3 seats are the owner's passkey |
| 6 | **Deploy to production when the owner says go** | `fly deploy` per `deploy/`; migrations run on start. Then run `scripts/production.sh status`. Production's own upkeep then covers its accounts automatically, because it reads them from its own DB. No manual factory-event scan is needed. That scan was tried and was unreliable |
| 7 | **Submission materials** | README with the contract IDs (already present), a 3-minute video of Phases 2 → 5, the live URL, and a short architecture diagram. Confirm the DoraHacks rules on the page itself, because the dates and rubric above are unverified (judging: working product 30, innovation 25, market fit 25, code quality 20) |

### P1: makes it convincingly enterprise-grade

| # | Item | How |
|---|---|---|
| 8 | **Real independent custodians** | Recruit 2 organisations to run `apps/node` (Dockerfile in `deploy/node`), each with its own passkey and org. Seat them through `ReplaceCustodian`. The README "A council on one machine" section describes interim seating |
| 9 | **Real authority onboarding** | Invite a real (sandbox) regulator or tax contact, or keep Thameside clearly labelled as a test authority. Do not imply a real regulator endorses it |
| 10 | **E2E automation** | §5 "Automating it" |
| 11 | **Statement export** | The authority downloads the opened statement as signed PDF or CSV, with a hash posted on-chain or in the log. Check `pages/authority/WarrantDetail.tsx` for what exists |
| 12 | **Mainnet readiness doc** | Each role key behind a multisig, Circle mainnet USDC SAC, live Self keys, rent budget. Write it; don't do it |

### P2: known limitations to state or improve

- **Officer read access after removal:** documented. A real fix needs key rotation in the token, which is not in OpenZeppelin `stellar-confidential` 0.8.
- **Incoming transfers reveal the sender's balance to the auditor:** documented. This comes from the OpenZeppelin token's design.
- **Resharing needs all holders online:** documented.
- **PRF is required:** documented and handled in the UI.
- **Old stub files:** the owner deletes them (rule 6).

---

## 7. Known issues and traps

- **Ledger rent.**
  - Testnet archives instances and code after about 7 days unless extended.
  - The API's `Upkeep` runs every 6 hours, but only when the relayer is configured. It extends everything to 90 days once it falls under 30.
  - If the API was down for a week, entries may be archived. Upkeep restores them first; the relayer also restores archived accounts on use.
  - Watch the Overview card.
- **Production accounts' TTLs are unknown.** They are covered once production runs the new code (P0 #6).
- **Changing contracts means a redeploy.** `scripts/deploy-testnet.sh` (with `FRESH=1` to redeploy all) gives new addresses. You must then update the README tables, `deployments/*.json`, the web build, and re-seat the council. Avoid it unless necessary.
- **Context rules (OpenZeppelin smart account):**
  - names are at most 20 bytes;
  - at most 15 signers;
  - `get_context_rule` on a missing id gives error #3000;
  - `NextId` is read raw from instance storage.

  See `apps/api/src/access.ts`.
- **Email-code rate limit:** 5 codes per 10 minutes per address. Tests that sign up many users hit it.
- **Correction:** an earlier session told the owner to "execute proposal #3 and assign the UK profile". Proposal #3 is **already executed**, and no UK assignment is needed.
- **Fixed on 2026-12-14:** holder-notice links pointed to `/holder/notices`, a dead route; they now point to `/access`. Restart the API to pick this up.

---

## 8. Suggested plan to the deadline (2026-12-29, unverified)

| Day | Work |
|---|---|
| Dec 14–15 | Phase 0 (restart, Self, SMTP, funding). First commit and public repo (owner). If a real custodian is lined up, propose `ReplaceCustodian` now (7-day delay). Propose `AccreditRequester` for a TaxAuthority test requester (2-day delay) so notices can be shown without the embargo |
| Dec 15–17 | Phases 1–3 with real people: KYC, private send and receive both ways, business KYB, officer, payroll. Fix the UI issues found |
| Dec 17–19 | Phases 4–5: named and sealed warrants, 2-of-3 approval, disclosure, statement opened, public log, refusals |
| Dec 19–20 | Phases 6–8: RefreshShares, deny list, suspend, public pages. Holder notice with the TaxAuthority requester |
| Dec 20–22 | Production deploy (with the owner's OK), then rerun a short Phase 2 → 5 pass on warrant-desk.fly.dev |
| Dec 22–24 | Playwright E2E, statement export, polish, mainnet-readiness doc |
| Dec 24–27 | Seat the real custodian if `ReplaceCustodian` was started. Record the demo video. Write the submission |
| Dec 28–29 | Buffer. Submit early |

---

## 9. Owner-only actions

These need the owner's credentials, judgement or devices. An agent cannot do them.

- Restart the API.
- Set `SELF_FLOW_ID` and `SELF_WEBHOOK_SECRET`; run the tunnel; complete their own KYC.
- Rotate the Gmail app password.
- Delete the old stub files.
- Make the first commit and create the public remote.
- Approve deployment.
- Recruit real custodians and authority contacts.
- Record the demo video.
- Confirm the hackathon rules on DoraHacks.

---

## 10. Test results log

Add a row per step you run. Don't delete rows.

| Date | Phase.step | Result | Evidence (tx hash, screenshot, notes) |
|---|---|---|---|
| 2026-12-14 | API suite | pass | 41 tests, 9 files |
| 2026-12-14 | Officer access (API, testnet) | pass | `access.test.ts` 6/6 |
| 2026-12-14 | Upkeep: dev deployment | pass | 19 entries to 90 days, 8 txs, 467.7 XLM |
| 2026-12-14 | Upkeep: production instances | pass | tx `b14fee106d0b2677dc21530f87bae53154b535d61d69c7d3f867860c9795398a` |
| 2026-12-14 | Preflight (local) | 1 blocker | Self not configured; everything else ok: 3 node shares match on-chain, nodes 1–2 ledgers behind, relayers ~9.8k XLM each |
| 2026-12-14 | Code review of the warrant path (web → registry → node → statement) | no bugs found | Filing clamps `to` to the past; disclosure checks the delivery key, sealed openings, attestations and proofs |
| 2026-12-14 | `server.test.ts` after the notice-link fix | pass | 10/10 |
| 2026-12-14 | Preflight (local), rerun | 1 blocker | Self still unconfigured. Archive ledger 6246605, updated 2s ago. Council active, epoch 1. Seats 1–3 are 2, 2 and 3 ledgers behind. Relayers 9764.7 / 9944.7 / 9815.5 XLM. Thameside accredited. Web 200 |
| 2026-12-14 | Public deny list | pass, empty | `GET /public/deny-list` returns `{ accounts: [] }`. `/public/deny-list` is in the public header and footer, signed out. Wallet and payroll read the same list and say why a listed account cannot pay. No account is listed yet, so a live freeze is not proven |
| 2026-12-14 | Phase 0.2 Self | deferred | Owner asked to do Self later. `pnpm --filter api check` still reports `SELF_FLOW_ID` unset |
| 2026-12-14 | Phase 0.3 SMTP | login pass | Logged in to smtp.gmail.com:465. No test message sent |
| 2026-12-14 | Phase 0.4 Relayers | pass | Preflight: 9764.7 / 9944.7 / 9815.5 XLM |
| 2026-12-14 | Phase 1.2 Overview data | pass, except Self | Upkeep healthy: 20 entries, nearest 89.9 days, checked 2026-12-14 14:09, 467.7 XLM rent in 90 days. Archive ledger 6246699. 1 user, 6 deployed accounts, 0 verified, 0 relays in 24h. Services will show 6 of 8 until Self and its webhook are set. Operator org `71c39f4d-bb6f-4062-b512-a15082912216` |
| 2026-12-14 | Phase 8 public pages, signed out | pass | Council active, epoch 1, seats 2 and 3 independent, seat 1 operator-run, all accepted, key shares posted. Thameside active, Financial regulator, GB, 0 filed. Rules match baseline (tax 366/none/30, regulator 366/90/30, court 1830/180/60, law enforcement may not file). Baseline copy now says it is the default for every country without its own profile. Log: 0 warrants, 41 registry and policy events (98 indexed including token events). Refusals 0. Deny list empty. Node status URLs 8091–8093 return 200 |
| 2026-12-14 | Holder and authority flows | fixed, not clicked through | Filing ignored the baseline fallback, so a GB authority could not file. `scopeRule` now uses baseline; live rules give a tax authority 366 days, no seal, 30-day approval, and a financial regulator a 90-day seal. Law enforcement still may not file. Policy `is_authorized` is true for the test holder and false for Thameside. Send and withdraw refuse an amount over the spendable balance, and an unverified or denied counterparty, before the passkey prompt. Sign-up no longer says Self checks the name |
| 2026-12-14 | Confidential send and receive, testnet | pass | `apps/api` wallet test, 4 passed in 115s. Two new passkey accounts, verified with the KYC service key (Self still unset). Alice deposited 3.0000000 USDC (`d0c59570…`), merged, sent 1.2500000 to Bob (`9849095a…`), withdrew 0.5000000 (`109e3ed9…`). Bob merged and sent 0.5000000 back (`2d92cd2b…`). Rebuilt from the archive: Alice spendable 1.2500000 and incoming 0.5000000; Bob spendable 0.7500000. Accounts `CAW3CV2P…INHDV` and `CDZT26SD…M7LQR`. Not clicked in the browser: that still needs a passkey and Self |
| 2026-12-14 | Pause verification for the signed-in holder | done, then removed | Self still unset. The personal account was briefly recorded verified, then that row was deleted and the chain record revoked (`8575d4a0…`, reason "Not an identity check"). The registry still keeps GB as the former country |
| 2026-12-14 | Open tier, 500 USDC | pass | Policy `CC7V52N6…3DD4` deployed (`45e34a70…`). Unverified accounts are authorized with a monthly limit of 500 USDC each way. The token now uses that policy (`87f48dce…`). The signed-in account reads `is_authorized` true, `verification` null, `monthly_limit` 5000000000. Existing verifications were copied. The wallet shows Verify and does not block unlock |
| 2026-12-14 | Sign-in opens the balance | code in place, passkey not clicked | Sign-in and sign-up now derive the wallet keys in that same passkey check and keep them for the browser session. The wallet loads balances without a second prompt. Send, add, withdraw, and the first open of a confidential balance still ask for the passkey, because those sign a transaction. A session that signed in before this change still shows Open wallet until the next sign-in. The sign-up email no longer puts the code in the subject; it is a short message with a plain and HTML body and no links. No test message was sent. API restarted so the new message is what goes out |
| 2026-12-15 | Public USDC to C-address | funded | Circle faucet cannot pay a C-address; on-chain SAC balance was 0. Bought ~4698.99 test USDC on the DEX and SAC-transferred to `CAI62OYO…AEA4S` (`13af3177…`). Receive copy now says the faucet cannot fund a C-address directly |
| 2026-12-15 | Deposit intake G (hybrid) | pass | Per deployed C: operator intake G + USDC trustline; watcher SAC-forwards to C. Personal `deposit_g` `GDBIYUHB…IIY6`. Classic pays 117.24 (`e746cd25…`) and 93.79 (`9326b0f9…`) forwarded (`ffc7f67a…`, `6bd3080a…`). C public USDC 4930.0274313. G emptied. Provision race guard added |
| 2026-12-15 | Session auto-wrap public→confidential | code in place, passkey not clicked | With an unlocked session and public USDC > 0, WalletPanel registers if needed then deposit+merge (passkey for money moves). Skip after a withdraw in the same session. Receive copy and Public USDC helper updated. `pnpm --filter web exec tsc --noEmit` clean |
| 2026-12-15 | Hybrid intake retest (classic→G→C) | pass | Classic Payment `e43db8f7…` of 468.9246422 USDC to `GDBIYUHB…IIY6`; watcher forwarded `bddc0210…` (~30s). G emptied; C public USDC +4689246422 stroops (4430.0274313 → 4898.9520735). All 7 deployed accounts have `deposit_g`. Hybrid plan todos complete |
| 2026-12-15 | Phase 2 plan + wallet E2E | pass | §5 Phase 2 fund/wrap steps rewritten for intake G + auto-wrap. Add-funds copy notes auto-wrap. API tests parse the new sign-up email body (`/\b(\d{6})\b/`). `wallet.test.ts` 4/4 in 112s: Alice/Bob `CA666FWK…UUHP` / `CD7SLF6S…MML2`, deploy `b56c850a…` / `29ad728c…`. Self KYC and browser passkey still owner/manual |
| 2026-12-15 | Phase 3 officer access + KYB | pass (API) | `access.test.ts` 6/6 in 59s after email-body fix: org deploy `CD62DSQS…V7VS` (`6bfedcdc…`); sealing key; grant rules; officer registers confidential balance; out-of-scope manage refused; revoke 409 then 200. `kyc.test.ts` 8/8 includes business KYB approve → on-chain. Payroll UI = sequential `send()` (covered by wallet E2E + officer relay). Browser invite/KYB/payroll click-through still owner |
| 2026-12-15 | Phase 4 readiness (file warrant) | ready, not filed | Thameside `CAGXK725…T43Z` active FinancialRegulator GB. `/public/rules`: baseline only (countries {}); kind 1 = 366d / seal 90d / expiry 30d. `scopeRule` 2/2. Subject `CCEV5O6M…K2VB` still `country_of` GB + authorized; archive has transfer `d25ec1c5…` + withdraw `629a17dd…` on 2026-12-12. NewWarrant clamps `to` to now−60s. `operator.test`+`server.test` 12/12 (warrant fold + notices). Live `file_warrant` needs Thameside passkey in browser |
| 2026-12-15 | Phase 5 tax + statement report | partial | Demo warrants: **use Thameside** (already accredited). HMRC test `CD2PXSLU…GAHI` proposal **#4** queued (votes 1+2), executable **2026-12-17 21:18 UTC**. Statement CSV metadata header in place. |
| 2026-12-15 | Thameside filing recipe (Phase 4) | ready for passkey | Org `da04ae2d…bdff` → `/org/da04ae2d-d733-4dd8-9d76-85d368b6bdff/warrants/new`. Subject `CCEV5O6M24KY6HAI2FKZPU2AFJQGHEKVIHW5LHUXV546ESCUDTD4K2VB`. Period **2026-12-12 → 2026-12-12**. Kind FinancialRegulator / **Notify now** (no seal). Any PDF as instrument. Expected statement: sent 1.25 to `CADQGGXP…` (`d25ec1c5…`) + withdrawn 0.50 (`629a17dd…`) |
| 2026-12-15 | Phase 4–5 Thameside full flow | pass | Warrant **#1** named on `CCEV5O6M…K2VB`, ref `hmr`, filed `51eff8fe…`. Votes seat 1+3 approve. Attestations seats 1+2 (`ed4cc121…`, `c7b9ee54…`), status **disclosed**, `eventCount` 2, scope `8f8cfee2…`. Statement open + CSV path used by authority. Instrument is hash-only by design (not hosted); review UI copy clarified |
| 2026-12-15 | Phase 8 public pages (API) | pass | `/public/*` 200. Council active epoch 1. Requesters: Thameside active. Rules: baseline. Warrants: #1 disclosed. Log includes `warrant_filed`/`approved`/`disclosed` + 2 `disclosure_attested`. Deny empty. Refusals 0. HMRC proposal #4 still queued until 2026-12-17 21:18 UTC |
| 2026-12-15 | Phase 6 council status | ready | Council active epoch 1; seats 1–3 node+share OK. Nodes 8091–8093 HTTP 200. `RefreshShares` preview → next id **5**. Proposal **#4** HMRC still queued. CouncilAdmin: refresh copy + HMRC timelock note. Live propose/vote/execute needs passkey |
| 2026-12-15 | Phase 6 RefreshShares recipe | ready for passkey | Operator → Council → Proposals → **Propose a share refresh** → seats 2+3 (or any 2) approve → wait timelock → Execute. Pass: epoch 2, auditor key unchanged, warrant #1 statement still opens |
| 2026-12-15 | Phase 7 deny list | pass | Disposable account `CAEGHBU6…XDMZ`: deny `535eb1f8…` → `is_authorized` false + `/public/deny-list` lists it; undeny `927e817d…` → authorized again, list cleared. Earlier pair `85c88f36…` / `dc95dec9…` also indexed |
