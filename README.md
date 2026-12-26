# Warrant Desk

**Private USDC payments, with lawful access that is public, limited and shared.**

Warrant Desk is a compliance operator for confidential USDC on Stellar. People and businesses hold and pay in USDC whose balances and transfer amounts are encrypted on-chain, so the public cannot read the amount from the record. The proofs are not yet zero-knowledge, so a proof may still leak something about an amount. The money is testnet USDC. Other products can offer the same accounts to their own users through two SDKs. Lawful access still exists, but only under these conditions:

- **No single party can decrypt.** The auditor key is split 2-of-3 between custodians. Nobody holds it whole, the operator included. The registry requires at least two seats to be marked independent of the operator. On the live site the team runs all three nodes.
- **Access needs a warrant.** An accredited authority files a warrant for one account over one period. Two custodians must approve it before anything is disclosed.
- **Everything is on the record.** Warrants, votes, disclosures, refusals, rule changes and the deny list are public on-chain. Account holders are told who looked at their money, when and under what instrument. Sealed warrants are unsealed when their embargo ends.
- **Holders never depend on the operator.** Each holder's keys come from their passkey. Their balance can be rebuilt from the chain and the public event archive.

It is built on the OpenZeppelin confidential token (`stellar-confidential` v0.8.0) and OpenZeppelin smart accounts (`stellar-accounts` v0.8.0). It runs on Stellar testnet today.

**Try it:** the live site is [warrant-desk.fly.dev](https://warrant-desk.fly.dev), with three custodian nodes running. One confidential payment and one finished warrant are already on that site: the payment is [611dce15…](https://stellar.expert/explorer/testnet/tx/611dce15c1e99e8b84bb858e42598ddacb432e3ede195e3ff3fe86c9bb2e75a6), and [warrant #1](https://warrant-desk.fly.dev/public/warrants/1) shows the filing, both votes and the disclosure. The transaction hashes are in [Proof on Stellar](#proof-on-stellar). To play every role yourself (operator, custodians, an authority and account holders), run the whole system on your own machine with one script: see [Run it yourself](#run-it-yourself). A local copy starts with no filed warrant; those steps need a passkey. To build on it, start at [For developers](#for-developers-warrant-desk-in-your-product).

## How to run

Judges can check the live system without an account. This reads public endpoints and changes nothing:

```sh
API=https://warrant-desk.fly.dev/api WEB=https://warrant-desk.fly.dev DEPLOYMENT=production node scripts/preflight.mjs
curl https://warrant-desk-node-1.fly.dev/status
```

To run the whole system from a clone:

```sh
git clone https://github.com/Akinbola247/Warrant-Desk.git warrant-desk && cd warrant-desk
scripts/local.sh setup
scripts/local.sh start
```

Then open http://localhost:5179. The longer path, including the passkey steps, is in [Run it yourself](#run-it-yourself).

## Contents

1. [How to run](#how-to-run)
2. [The solutions at a glance](#the-solutions-at-a-glance)
3. [Proof on Stellar](#proof-on-stellar)
4. [Each solution in more detail](#each-solution-in-more-detail)
5. [Who it is for and who pays](#who-it-is-for-and-who-pays)
6. [For developers](#for-developers-warrant-desk-in-your-product)
7. [Run it yourself](#run-it-yourself)
8. [Parties](#parties)
9. [System overview](#system-overview)
10. [On-chain contracts](#on-chain-contracts)
11. [Off-chain services](#off-chain-services)
12. [Key flows](#key-flows)
13. [Cryptography](#cryptography)
14. [Trust model](#trust-model)
15. [Known limitations](#known-limitations)
16. [Repository layout](#repository-layout)
17. [Development](#development)
18. [Testnet deployment](#testnet-deployment)
19. [Live deployment](#live-deployment)
20. [Status](#status)
21. [License](#license)

## The solutions at a glance

Warrant Desk is ten pieces that work together. Each one is built and running on Stellar testnet today.

| | Solution | For | What it gives them | Where to find it |
|---|---|---|---|---|
| 1 | **Private account** | People | A USDC account whose balance and payment amounts the public cannot read, controlled by a passkey. No seed phrase, no XLM needed | Sign up, then **Home** |
| 2 | **Business account** | Businesses | The same private balance, plus payroll and, if the business chooses, two officers for every payment | **Add an organization → Set up a business** |
| 3 | **Bank transfers** | People and businesses | Money in from a bank and out to a bank, through a Stellar anchor | **Home → Add money** or **Withdraw** |
| 4 | **Identity and limits** | People and businesses | A passport-chip check with Self (or the compliance desk) that lifts the 500 USDC monthly limit | **Identity** |
| 5 | **Lawful access by warrant** | Tax offices, regulators, courts | One account's records for one period, only after two of three custodians approve | The authority's **Warrants** page |
| 6 | **Custodian council** | Custodians | One share of the key that opens records, a node that holds it, and a public vote on every warrant | The custodian's **Reviews**, **Council** and **Node** pages |
| 7 | **The public record** | Anyone | Every warrant, vote, disclosure, refusal, block and rule, read from Stellar. No account needed | **Public record** in the site header |
| 8 | **Sealed documents** | Everyone who handles papers | Court orders, registration papers and applications encrypted to the passkeys of the people who need them | Inside warrants, applications and verification |
| 9 | **Developer platform** | Other products | Private USDC accounts for their own users, through a browser SDK, a server SDK, signed webhooks and a console | **Developers** in the site header, or [`/developers/docs`](https://warrant-desk.fly.dev/developers/docs) |
| 10 | **Operator console** | Warrant Desk staff | Onboarding, identity and business checks, blocks, governance proposals, developer apps and a staff audit log | The operator's workspace |

**How they fit together.** A person's or a business's money is private (1 to 4). The only way to read it is a warrant from an accredited authority (5). The key that opens it is split between three custodians, and any two must agree (6). Every step is on the public record (7), and the papers behind each step are readable only by the people who need them (8). Other products put the same accounts inside their own apps (9). Warrant Desk runs the service and pays the network fees, but cannot read anyone's money (10).

What is proposed but not built, such as fees and live (mainnet) mode, is listed under [Who pays](#who-it-is-for-and-who-pays) and [Known limitations](#known-limitations).

## Proof on Stellar

Each step below happened on the live deployment and can be checked on stellar.expert. The contract addresses are in [Live deployment](#live-deployment).

| What happened | When (2026) | Transaction |
|---|---|---|
| Three custodians take their seats | 16 Dec | [cc303dbf…](https://stellar.expert/explorer/testnet/tx/cc303dbf2fbe3a1c09d67cf435334ffe27999aa0c7bba21b23050db774eee776) |
| Their nodes post key shares and the council's auditor key is registered: the council is active | 16 Dec | [c4de6575…](https://stellar.expert/explorer/testnet/tx/c4de6575689f7d6756ba82bbea36ec890817f2171e01afd8d8bb0e3d48eb9cdf) |
| A holder opens a confidential balance (register proof verified on-chain) | 16 Dec | [dbb36282…](https://stellar.expert/explorer/testnet/tx/dbb362824728f4af60d12881679fcfebee239165fbb006295392e6454254983f) |
| Public USDC moves into the confidential balance | 16 Dec | [3882f504…](https://stellar.expert/explorer/testnet/tx/3882f50451e6609ec77d8bf09fc97a254831f10490e06d23bb2621a06296bddf) |
| A confidential payment: the amount is a commitment, not a number | 17 Dec | [611dce15…](https://stellar.expert/explorer/testnet/tx/611dce15c1e99e8b84bb858e42598ddacb432e3ede195e3ff3fe86c9bb2e75a6) |
| The operator proposes an authority to the custodians | 17 Dec | [4b860242…](https://stellar.expert/explorer/testnet/tx/4b860242c257d0e331947afcb613b130ad602261dc65fdce1fedb991ffe239a1) |
| Two custodians approve and the authority is accredited | 17 Dec | [eab2d1fc…](https://stellar.expert/explorer/testnet/tx/eab2d1fc1eb895f208a31c141d3e88d23588523c0f656bdfee26f9952b590192) |
| The council, its key shares and the authority are carried over to a new registry | 18 Dec | [383863ed…](https://stellar.expert/explorer/testnet/tx/383863ed8445b3af361e5d16038ed38ad4fe9f3f57081fa074c069337ae4bf1f) |
| Warrant #1 is filed about one account and one period | 18 Dec | [fd1ed557…](https://stellar.expert/explorer/testnet/tx/fd1ed5574e1ecc1d55a97229045313918644f54326956ad65ee19b1c778baf7e) |
| The first custodian approves, with a public note | 18 Dec | [51c3267f…](https://stellar.expert/explorer/testnet/tx/51c3267f56d766f9dcaaa4549da463e8b55c874fabd2f68f4883784867169866) |
| The second custodian approves: the warrant is approved | 18 Dec | [c607695f…](https://stellar.expert/explorer/testnet/tx/c607695f4af9a672b6db52724c43eb46db7ab51744d4395034fdfbc9456a9bf6) |
| Two nodes attest their part of the disclosure, and the warrant is disclosed | 18 Dec | [45e7ab61…](https://stellar.expert/explorer/testnet/tx/45e7ab611b09086eb3ab368b585038a2176e5ef0b36f8f6f119d9240a6c67d64) |
| Seven more authorities are accredited by custodian vote | 18 Dec | [e148ad20…](https://stellar.expert/explorer/testnet/tx/e148ad205b1c1df1349051cbfb5b7cf487d08e763ac04a1d533c417adff73867) |

> **What the proofs do not guarantee yet.** The confidential token's proofs are UltraHonk proofs in the non-zero-knowledge flavour, because that is the only flavour Soroban's verifier accepts today. Stellar's documentation says: "The current verifier accepts only non-zero-knowledge UltraHonk proofs, so OpenZeppelin does not guarantee that proofs keep balances and amounts private" ([Stellar privacy docs](https://developers.stellar.org/docs/build/apps/privacy); [OpenZeppelin's notes](https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/confidential/README.md)). Amounts and balances are encrypted on-chain, but a proof may still leak something about them. Nethermind is building the zero-knowledge verifier; OpenZeppelin says adopting it changes the proving recipe and the verifier dependency, not the circuits or the verification keys. Until then, this is a testnet system and should not hold real money.

## Each solution in more detail

| | |
|---|---|
| **A confidential wallet** | People and businesses hold and pay USDC. The balance and the amount of a payment are encrypted on-chain. Public USDC sent to the account moves into that confidential balance. |
| **To and from a bank** | Through a Stellar anchor: on testnet, the Stellar Development Foundation's test anchor. The passkey signs in to the anchor with SEP-45 (sign-in for contract accounts), and the anchor's own page takes the amount and bank details in a window it opens (SEP-24). Money from a bank arrives as USDC and moves into the confidential balance. Money to a bank goes to the anchor as USDC. These amounts are public, like any money moved in or out. |
| **Two people for a payment** | A business can require two officers for every payment, payroll and bank withdrawal. Each officer signs with their own passkey account, and the founder can give that access until a set date. Whoever asks signs first; the request waits until another officer approves it with their own passkey. Before approving, the officer sees the recipient and the amount, read on their own device from the payment that was signed, not from a description. The account's policy contract refuses a payment signed by one person, so the rule does not depend on Warrant Desk's server. |
| **Try it** | On testnet, a signed-in account can take 10 USDC from the faucet once a day. It is not real money. Open the wallet afterward and it becomes confidential. |
| **A name that locks** | A person can correct their name, and an owner or admin can correct an organization's legal name, until verification is finished. After that the name stays fixed. |
| **Identity and business checks** | A person proves they are 18 or over and not sanctioned with Self, from the chip in a passport or ID card. On a server without Self, the operator's compliance desk checks people by hand instead. A business is checked by the compliance desk. An unverified account can add and withdraw 500 USDC each way a month; a verified one has no monthly limit. |
| **Warrants, not a back door** | An accredited authority files a warrant for one account and one period. Two of three custodians must approve it. The disclosed amounts are sealed to that authority. The holder is told. A verified account can be named only by authorities of its own country; an unverified account has no country on record, so any accredited authority may name it. |
| **Documents only their readers can open** | Signed orders, registration papers and authorities' papers are encrypted in the browser to the passkeys of the people who need them. The operator stores ciphertext. |
| **A public record** | Filings, votes, disclosures, refusals, rule changes and the deny list are on Stellar. Anyone can read them without an account. |
| **A council of custodians** | Three custodians each hold one share of the key that opens records, on a node they run. The key was made by the three nodes together and never exists in one place. A custodian reads each warrant's signed order and votes with a public note; any two decide. Custodians are seated by the operator, and at least two of three must be independent of it. |
| **Private USDC in other products** | A product creates an app in the developer console, adds two packages, and its users get Warrant Desk accounts made with passkeys on the product's own site, with the same privacy, limits and warrants. Warrant Desk pays their network fees. See [For developers](#for-developers-warrant-desk-in-your-product). |
| **An operator console** | Warrant Desk's staff add and check organizations, read applications, verify people and businesses, block accounts with a public reason, propose changes to the custodians, oversee developer apps (suspend or resume one), and read a log of what every member of staff did. Nobody approves their own request. |

A legal name locks at a different moment for each kind of organization: a business when the compliance desk verifies it, an authority once it is accredited, a custodian once it is seated. The operator can always rename itself, because it has no verification step. There is no on-chain rename: the name used in an accreditation or a seating is the name at that moment.

---

## Who it is for and who pays

**The problem.** A stablecoin with public balances shows every salary, supplier payment and savings balance to anyone. A confidential token fixes that, but a regulated issuer or operator also has to answer lawful orders. The US GENIUS Act says "A permitted payment stablecoin issuer may issue payment stablecoins only if the issuer has the technological capability to comply, and will comply, with the terms of any lawful order" (Sec. 4(a)(6)(B)). It defines a lawful order as one that requires a person "to seize, freeze, burn, or prevent the transfer of payment stablecoins" (Sec. 2(16)(A)) ([enrolled text of S.1582](https://www.govinfo.gov/content/pkg/BILLS-119s1582enr/html/BILLS-119s1582enr.htm)). In OpenZeppelin's confidential token, whoever holds the auditor key can read every balance. Lawful access then depends on trusting whoever holds that one key. Warrant Desk keeps lawful access, but only for one account and one period. It needs two of three custodians to approve, and every step is on the public record.

**Stellar asked for this.** In the write-up of SDF's developer meeting of 6 August 2026 ([developers.stellar.org](https://developers.stellar.org/meetings/2026/08/06)), these lines appear:

- "scoped audit requests, monitoring, and selective-disclosure tooling … are wide-open design space." "Nobody is building that platform for you."
- "OpenZeppelin is a tooling provider, not an operator." "Pick a jurisdiction and a use case and go be the operator": "sanction lists, allow/deny lists, compliance hooks."
- "the auditor key should sit unused inside an MPC or TEE custody setup … and only answer scoped requests when a regulator compels one."
- "Stellar RPC's default retention is seven days", and "recovery from seed requires a durable event archive."

Warrant Desk is that operator. The auditor key is split 2-of-3 between custodians, and it answers only an approved warrant. The policy contract holds the verification records and a public deny list. The API keeps a public archive of every contract event, so holders can rebuild their balance after RPC has dropped those events.

**Who uses it.** Each of these roles works end to end today, on testnet:

| Party | What they get | Built today |
|---|---|---|
| People and businesses | A USDC balance and payments that the public cannot read. Businesses can pay staff without making pay public. A notice each time an authority opens their records | Wallet, payroll, documents, notices |
| Authorities (tax offices, courts, regulators) | A defined way to obtain one account's records for one period, and to ask for an account to be blocked | Accreditation, warrants, sealed warrants, block requests |
| Custodians | A seat on a council that approves or refuses each warrant, with every vote public | Custodian node, key generation, voting, resharing |
| The operator | The tools to run all of it: identity checks, a deny list, the fee relayer and governance proposals | Operator console, compliance desk, restrictions, audit log |
| Other products | Private USDC accounts for their own users, without running any of this | Client and server SDKs, developer console, webhooks |

**Who pays. This part is proposed, not built.** Warrant Desk charges nothing today. The operator pays every network fee through its relayer, and about 470 XLM every 90 days in contract rent (see [Known limitations](#known-limitations)). A real operator could pay for this in these ways:

- **Holders and businesses.** A fee where USDC enters or leaves the confidential balance, since those amounts are public anyway, and a monthly fee for business accounts that run payroll. Nothing in the contracts takes a fee today.
- **Custodians.** The operator pays each seat a fee. A custodian's reason to refuse a bad warrant is its reputation, because every vote is on the public record. No payment to custodians exists today.
- **Authorities.** We would not charge them per warrant, because that makes lawful access a product to sell. This is an open question.
- **Other products.** A monthly fee per app or per active account, once live mode exists. The developer platform is free today.

**What is not proven.** No real users: the live site's accounts are the team's own test accounts. The confidential token is a testnet release, and its proofs are not yet zero-knowledge (see [What the proofs do not guarantee yet](#proof-on-stellar)). No lawyer has reviewed the warrant rules. All three custodians on the live site are run by the team. Warrant Desk is an operator, not an issuer: Circle issues the USDC. Its deny list refuses transfers inside the confidential token; it does not freeze USDC itself.

## For developers: Warrant Desk in your product

Other products can offer the same private USDC accounts without running any of this. The product keeps its own screens and brand; Warrant Desk provides the accounts, the privacy, the compliance and the network fees.

**How an integration works**

1. **Create an app.** Sign in, open **Developers** and choose **New app**. You get a publishable key (`pk_test_…`) for your web pages and a secret key (`sk_test_…`) for your server. The secret key is shown once.
2. **Allow your site.** Under **Settings**, add the web addresses your pages run on. Browsers on any other address are refused.
3. **Add the client SDK to your pages.** Your users create accounts with passkeys made on your own domain, turn on private payments, move USDC in, pay each other privately and withdraw. Their keys never leave the browser.
4. **Add the server SDK to your server.** List your app's accounts, link them to your own user ids, and read events.
5. **Receive webhooks.** Add an endpoint under **Webhooks**. Warrant Desk posts each event (an account ready, a deposit, a payment sent or received, a warrant filed or approved, a block) and signs it; the server SDK checks the signature.

**The two packages**

- **`@warrant-desk/client`** runs in the browser. It has no screens, so the product keeps its own design.
- **`@warrant-desk/server`** runs on Node.js with no dependencies: accounts, events and webhook signatures.

Install them from the live service until they are on npm:

```sh
npm install https://warrant-desk.fly.dev/api/sdk/warrant-desk-client.tgz \
            https://warrant-desk.fly.dev/api/sdk/warrant-desk-server.tgz
```

**What your users get.** Accounts made through an app are ordinary Warrant Desk accounts: the same token, monthly limits, deny list and warrants. Your product shows the notices the SDK gives it, such as a warrant about the account. Neither your product nor Warrant Desk can move a user's money; only their passkey can.

**The console** (`/developers` in the web app) is where the app's team manages:

| Section | What it holds |
|---|---|
| Get started | A setup checklist, the app's numbers, and code to copy |
| API keys | New, rolled and revoked keys. A key is shown once |
| Webhooks | Endpoints, the events each receives, its signing secret, every delivery and a retry button |
| Accounts | Every account made through the app, with search |
| Events | Everything that happened to the app's accounts |
| Usage | Accounts, transactions and network fees over 30 days |
| Team | Owners, admins and viewers |
| Settings | The app's name, allowed web addresses, and closing the app |

**Limits and rules**

| | |
|---|---|
| Mode | Test mode only: Stellar testnet and test USDC. Live keys are refused |
| Network fees | Paid by Warrant Desk, up to 2,000 transactions per app per day |
| Webhook signature | Header `WD-Signature: t=<unix time>,v1=<HMAC-SHA256 of "t.body">`, accepted within 5 minutes |
| Webhook retries | After 1 minute, 5 minutes, 30 minutes, 2, 5, 10 and 24 hours; then marked failed (8 attempts in all). Any delivery can be sent again from the console |
| Webhook addresses | Public `https` on the live service; `http://localhost` is allowed on a copy running on your machine |
| Privacy of events | Payment events never carry the amount |
| Oversight | Warrant Desk staff can suspend an app, which refuses its keys at once. Its users keep their accounts and money |

| | |
|---|---|
| Console | [`/developers`](https://warrant-desk.fly.dev/developers) in the web app |
| Documentation | [`/developers/docs`](https://warrant-desk.fly.dev/developers/docs) |
| Packages | Built by `node scripts/pack-sdks.mjs` and served at `/api/sdk/warrant-desk-client.tgz` and `/api/sdk/warrant-desk-server.tgz` |
| Example | [`examples/quickstart`](examples/quickstart): a page and a webhook server that use both packages |

**Not built yet.** Live mode (the service runs on testnet only), identity verification for accounts made through apps (so they keep the 500 USDC monthly limit), bank transfers through the SDK, native mobile SDKs, and packages on npm.

---

## Run it yourself

| | Option A: the live site | Option B: everything on your machine |
|---|---|---|
| Set-up | None | One script, about 10 minutes the first time |
| You can be | An account holder; a reader of the public record | Every party: operator, three custodians, an authority, holders, businesses |
| Contracts | The live set on Stellar testnet | Your own set on Stellar testnet, deployed by the script |
| Custodian nodes | Three, on Fly.io | Three, on your machine |
| Emails | Sent for real | Caught on your machine and shown at http://localhost:8025 |
| Identity checks | Self, with real passports | The compliance desk (you), or Self if you add credentials |
| Developer platform | Create an app and use the SDKs from your own site; webhooks go to public `https` addresses | The same, and webhooks can go to `http://localhost` |

Both use Stellar **testnet**. The USDC is test money from a faucet, and every fee is paid in free testnet XLM.

**Your browser.** Use a current Chrome, Edge or Safari. You sign in with a passkey, and your wallet keys come from the passkey through its PRF extension. Passkeys saved in iCloud Keychain, Google Password Manager or Windows Hello on an up-to-date system support it. If yours does not, you can still sign in, but the app tells you that it cannot hold a confidential balance.

### Option A: the live site

Open [warrant-desk.fly.dev](https://warrant-desk.fly.dev).

1. **Read the public record without an account.** The [transparency log](https://warrant-desk.fly.dev/public/log), [the council](https://warrant-desk.fly.dev/public/council), [approved authorities](https://warrant-desk.fly.dev/public/authorities) and [rules by country](https://warrant-desk.fly.dev/public/rules) are folded from Stellar events. Each entry links to stellar.expert, so you can check it against the chain. [Warrant #1](https://warrant-desk.fly.dev/public/warrants/1) is already filed, approved by two custodians, and disclosed. The confidential payment that finished on the live site is [611dce15…](https://stellar.expert/explorer/testnet/tx/611dce15c1e99e8b84bb858e42598ddacb432e3ede195e3ff3fe86c9bb2e75a6).
2. **Sign up** with your email and a passkey. The code arrives by email.
3. **Turn on private payments** on Home. Your browser makes the first proof, and 10 test USDC are added; your passkey is asked three times. After that, *Get test USDC* gives 10 more once a day.
4. **Use the confidential wallet.** Pay another account, and withdraw. The amounts you send are encrypted on-chain: look the transaction up on stellar.expert and you see commitments, not the amount.
5. **Identity.** The live site verifies people with Self from a real electronic passport (the kind with a chip), scanned with the Self app on a phone that has NFC. Self shares only that you are 18 or over and not sanctioned, and the passport's country; never your name, number or photo. Each check costs the operator Self credits, and the site runs on Stellar's test network. Verifying lifts the monthly limit. On your own machine the compliance desk (you) verifies people instead.

6. **Build on it.** Open **Developers**, create an app, add your site's address under **Settings**, and follow [`examples/quickstart`](examples/quickstart) or the [developer documentation](https://warrant-desk.fly.dev/developers/docs).

You can set up a business of your own on the live site straight away: **Add an organization → Set up a business**. Authorities and custodians apply with their papers, and the operator checks each application before it joins, so to try those roles quickly, use Option B.

You can check the running system yourself. This reads only public endpoints and changes nothing:

```sh
API=https://warrant-desk.fly.dev/api WEB=https://warrant-desk.fly.dev DEPLOYMENT=production node scripts/preflight.mjs
curl https://warrant-desk-node-1.fly.dev/status   # also node-2 and node-3
```

You cannot point a local copy of the web app at the live API: passkeys are bound to the site's domain.

### Option B: everything on your machine

You run the operator's API, three custodian nodes and the web app, against your own contracts on Stellar testnet. You then act as every party in turn.

**You need:**

| | |
|---|---|
| Node.js 22 or later | [nodejs.org](https://nodejs.org) |
| pnpm | `corepack enable` (it comes with Node) |
| Stellar CLI | `brew install stellar-cli`, or another way from the [install guide](https://developers.stellar.org/docs/tools/cli/install-cli) |
| Docker, running | Runs Postgres and the mail catcher. Without Docker, see [Your own Postgres](#your-own-postgres) |
| Optional: Rust with the `wasm32v1-none` target | Only to rebuild the contracts. Built copies are in `contracts/wasm` |

Free ports: 5179 (web), 8080 (API), 8091 to 8093 (nodes), 54329 (Postgres), 1025 and 8025 (mail). If 5179 is taken, put `WEB_PORT=5180` (or another) in front of every `scripts/local.sh` command; the script refuses to start if any other port is in use.

#### 1. Set up, once

```sh
git clone https://github.com/Akinbola247/Warrant-Desk.git warrant-desk && cd warrant-desk
scripts/local.sh setup
```

This installs the packages, starts Postgres and the mail catcher, and creates your own Stellar testnet keys (`wd-admin`, `wd-kyc`, `wd-desk`, `wd-operator`, three relayer channels and three node keys, funded by friendbot). It then deploys your own copy of the contracts, including the team policy that business officers sign through, which takes a few minutes, and writes their addresses into `deployments/testnet.json`. It also lists your three nodes there, so custodians can switch them on from the web app.

#### 2. Start

```sh
scripts/local.sh start
```

`scripts/local.sh start` also packs the two SDK packages, so a fresh clone serves `/api/sdk/warrant-desk-client.tgz` and `/api/sdk/warrant-desk-server.tgz`.

Open **http://localhost:5179** (or your `WEB_PORT`). Use `localhost`, not `127.0.0.1`: passkeys are tied to the name. Every email the system sends, including sign-up codes and invitations, appears at **http://localhost:8025**, so any made-up address works and no real inbox is needed.

`scripts/local.sh status` checks that everything is ready and changes nothing. `scripts/local.sh stop` stops the API, the nodes and the web app. `scripts/local.sh down` also stops the containers.

#### The quickest way: one email, every role

You need only one email address, and it can be made up. After `start`:

```sh
scripts/local.sh demo --email you@example.org
```

It creates the operator and prints your invitation link, then waits while you open it and create a passkey. Next it creates three custodians, Alder Custody Ltd, Birch Trustees Ltd and Cedar Keys Ltd, gives them to you and seats them on-chain, and adds Example Revenue Office, a tax authority, also yours. Running it again skips whatever is already done.

Everything after that is in the web app, as that one person. The menu at the top left of the sidebar switches between your personal account and each organization.

1. **Wait for the council.** With all three seats filled, your nodes make the key together and the council becomes active within a minute or two. `scripts/local.sh status` shows it. For about a minute after that, `status` may still mark the seats FAIL while the nodes save their key shares; run it again.
2. **Accredit the authority.** Open Example Revenue Office, **Create the account**, and under **Approval to file** add any PDF as its paper. As the operator, **Organizations → Propose to custodians**. As Alder, then as Birch, approve it on the **Council** page. As the operator, **Council and rules → Apply**.
3. **Your money.** In your personal account, on **Home**, **Turn on** private payments: 10 test USDC are added.
4. **Your business.** **Add an organization → Set up a business**. On its **Money** page, **Create the account** and **Turn on** private payments. Copy its address from **Add money → Someone who uses Warrant Desk**.
5. **A private payment.** Back in your personal account, **Send** 1.50 USDC to the business. Look the payment up on stellar.expert: the amount is not there.
6. **A warrant on your own account.** As Example Revenue Office, **Warrants → File a warrant**, with your personal account's address (on Home, **Add money → Someone who uses Warrant Desk**), dates ending today, any PDF as the order, and a reference. The period closes a minute before you file, so make the payment first. As Alder and as Birch, open it under **Reviews**, read the order and approve.
7. **Open the records.** About three minutes after filing, as Example Revenue Office, open the warrant and choose **Open records**. The 1.50 payment appears, checked against Stellar. In your personal account, **Record requests** shows who looked; the public record shows every step.
8. **Block and unblock.** As Example Revenue Office, **Ask Warrant Desk to block it**. As the operator, **Restrictions → Requests → Block the account**, then **Unblock**.
9. **The bank.** On Home or on the business's Money page, **Add money → A bank account**, or **Withdraw → To a bank**. The Stellar Development Foundation's test anchor opens its own form in a small window.
10. **Another product on top.** See [step 9](#9-another-product-on-top). It needs no other email: the example page's accounts are made with passkeys alone.

Only two things need a second person, because nobody may approve their own request: verifying someone's identity at the compliance desk, and payments that need two officers ([step 8](#8-officers-two-approvals-and-the-bank)). They are optional. For either, sign up a second person in a private window with another made-up address; the code appears at http://localhost:8025. One computer can ask for five sign-up codes every ten minutes.

Steps 3 to 8 below are the long way, with a different person for each role, as it works on a real deployment.

#### 3. Become the operator

```sh
scripts/local.sh operator --email operator@example.org
```

Open the link it prints and create a passkey. You are now the administrator of the operator, Warrant Desk. The **Organizations** page is where you add everyone else.

**Playing several people.** Each person has their own passkey. Either sign out and sign in again choosing another passkey, or keep one browser profile per person. Invitations are emailed, so open them from http://localhost:8025.

#### 4. Form the custodian council

Nothing can be decided until three custodians hold seats. You can do it in the app, as real custodians would:

1. As the operator, **Organizations → Add an organization → Custodian**, with an owner's email. Do this three times.
2. Open each invitation from the mail catcher and join. As that custodian, **Create the account**, then **Node → Switch on**. The app offers one of your three local nodes.
3. As the operator, **Council and rules → Fill this seat**, once for each custodian. At least two seats must be marked independent of the operator.
4. Once the third seat is filled, the three nodes generate the auditor key together, and the council becomes active within a minute. `scripts/local.sh status` shows each node's key share.

Or seat all three at once from the command line. The custodians are then owned by one person who has already signed up:

```sh
scripts/council-local.sh seat --owner operator@example.org --country GB \
  --names "Alder Custody Ltd|Birch Trustees Ltd|Cedar Keys Ltd" --independence "o,i,i"
```

#### 5. Accredit an authority

1. As the operator, **Organizations → Add an organization → Authority** (for example a tax authority in GB), and invite its owner.
2. As the authority's owner, join, **Create the account**, and add a paper that shows its powers, such as a PDF. It is encrypted in your browser.
3. As the operator, **Organizations → Propose to custodians**.
4. As two of the custodians, open the proposal under **Council**, read the papers and approve. Your browser checks the papers against the hash recorded on Stellar.
5. As the operator, **Apply** it under **Council and rules**. On this deployment, accreditation has no waiting period.

#### 6. Holders and businesses

- **A person:** sign up at http://localhost:5179/signup (the code is in the mail catcher). On Home, **Turn on** private payments, which also adds 10 test USDC, then send or withdraw some.
- **Identity:** **Identity → Ask Warrant Desk to verify me**. As the operator, approve them under **Organizations → People to check**. Another member of staff must do this: nobody can approve themselves. That sends the verification, with its country, to the policy contract.
- **A business:** as any signed-in person, **Add an organization → Set up a business**. You own it straight away, and payroll works at once. To lift its monthly limit, send its registration details and a certificate from its **Verification** tab, and as the operator check them under **Businesses to check**; that removes its monthly limit. The operator can still add a business and invite its owner instead.
- **An application:** as any signed-in person, **Add an organization → Apply as an authority** (or a custodian). Fill in the organization, save, add a paper, and send it. As the operator, open **Organizations → Applications**, read the papers and approve, ask for a correction or decline. Approving puts the organization in the applicant's account, and an authority's papers are already attached when you propose it to the custodians. Another member of staff must decide: nobody decides their own application.

#### 7. A warrant, end to end

1. As the authority, **Warrants → File a warrant**. Give a holder's account address (it is on their Home page), the dates (they may end today), the signed order as a PDF, and a reference. The order is encrypted to the custodians.
2. As two custodians, open the warrant under **Reviews**. Read the order, which your browser checks against the hash on Stellar, and approve it.
3. About three minutes after the period ends, as the authority, open the warrant and choose **Open records**. Your browser asks two nodes for their parts, checks every proof and every amount against the chain, and shows the payments. You can download them as a CSV.
4. As the holder, **Record requests** shows who looked, when and under which warrant. Everyone can see the filing, the votes and the disclosure on the public log.
5. If money is at risk, as the authority, open the warrant and choose **Ask Warrant Desk to block it**, with a reason for the public record. As the operator, **Restrictions → Requests → Block the account**, or decline with an answer. The holder and the authority are emailed (see http://localhost:8025), and the holder can no longer send, receive or withdraw. **Restrictions → Unblock** lifts it.

#### 8. Officers, two approvals and the bank

You need a business with an active council (steps 3 and 4, or the shortcut), and three people: the business's owner and two officers.

1. **Officers.** As the business's owner, open the business, **People → Invite someone**, choose **Officer**, and invite two more emails. Open each invitation from http://localhost:8025, and join with a new passkey.
2. **The business account.** As the owner, open the business's wallet, **Create the account**, then **Turn on** private payments.
3. **Give access.** As the owner, **Signing → Give access** on each officer's row. You can choose a last day; their access then ends by itself. Each officer then signs for the business with their own account.
4. **Two people for a payment.** Under **Approvals for payments**, choose **Require two people**. One of the officers approves this change on their own **Signing** page.
5. **Pay.** As anyone with access, send or withdraw from the business's wallet. It shows **Waiting for approval**. As another officer, open the business's wallet: the request shows the amount, decrypted in your browser, and **Approve** sends it. Payroll asks for one approval for the whole run.
6. **The bank.** On the business's wallet, **Add money → A bank account**, or **Withdraw → To a bank**. The Stellar Development Foundation's test anchor opens its own form in a small window. It moves test money only. With two people required, a withdrawal to the bank waits for approval like any other payment.

If you set up an earlier copy of Warrant Desk on this machine, `scripts/local.sh start` adds the team policy contract to your deployment by itself.

#### 9. Another product on top

1. Signed in as anyone, open **Developers → New app**. Give it a name and the address `http://localhost:5199`, and copy both keys.
2. Under **Webhooks**, add `http://localhost:5198/webhooks` and copy its signing secret.
3. Put the keys and the secret in `examples/quickstart/.env` (template in [`.env.example`](examples/quickstart/.env.example)), with `http://localhost:8080` as both API addresses.
4. Start the example's webhook server and page:

   ```sh
   pnpm --filter warrant-desk-quickstart server   # :5198
   pnpm --filter warrant-desk-quickstart dev      # http://localhost:5199
   ```

5. On http://localhost:5199, create an account, turn on payments, get test USDC and pay a second account made in another browser profile. The signed webhooks appear on the page, and the app's **Accounts**, **Events** and **Usage** fill in the console.

#### Your own Postgres

Without Docker, give the script any Postgres 14 or later. Then use Gmail or another SMTP service for email, in `apps/api/.env` (template in [`apps/api/.env.example`](apps/api/.env.example)):

```sh
createdb warrant_desk
DATABASE_URL=postgres://localhost/warrant_desk scripts/local.sh setup
DATABASE_URL=postgres://localhost/warrant_desk scripts/local.sh start
```

#### Self on your machine

With `SELF_API_KEY`, `SELF_FLOW_ID` and `SELF_WEBHOOK_SECRET` in `apps/api/.env`, people verify with the Self app instead of the compliance desk. Self's webhook needs a public address for your API, such as a tunnel to port 8080. Setting up a flow is described in [API configuration](#api-configuration). A server that uses Self never takes requests for the desk.

---

## Parties

| Party | What they do | How they are onboarded |
|---|---|---|
| **Holder** (person) | Holds and sends confidential USDC; sees every warrant about their account | Signs up with email and a passkey; may verify once with Self (a zero-knowledge proof from their passport or ID card chip), or with the compliance desk on a server without Self |
| **Business** | Pays salaries and suppliers confidentially | Anyone signed in sets one up, owns it and can run payroll straight away. The compliance desk checks its registration, which removes the monthly limit. The operator can also add one and invite its owner |
| **Authority** (tax authority, financial regulator, court) | Files warrants within its jurisdiction and receives disclosures | Applies with its papers, or is invited by the operator. The operator approves the application; then 2 of 3 custodians accredit it on-chain after a timelock |
| **Custodian** | Holds one share of the auditor key, runs a node, votes on warrants and governance | Applies with its papers, or is invited by the operator. Seated by the operator; at least two of three must be independent of it |
| **Operator** | Runs onboarding, identity verification, the archive and the relayer; proposes changes | Holds the registry's operator role and the policy's KYC and compliance roles |
| **Public** | Reads the transparency log and checks disclosures | No account needed |
| **Developer** (another product) | Offers private USDC accounts to its own users through the SDKs | Anyone signed in creates an app under Developers and gets its keys; staff can suspend it |

Law enforcement is deliberately not a requester kind in the default rules. Police reach an account through a court, which files as `Court`.

---

## System overview

```mermaid
flowchart LR
  W["Web app, in each person's browser<br/>passkeys · keys from the passkey · proofs"]
  S["Self<br/>passport and ID card proofs"]
  subgraph Operator["Operator: Warrant Desk"]
    A["API<br/>sign-up · identity checks · documents<br/>archive · notices · fee relayer"]
    P[("Postgres")]
  end
  subgraph Custodians["Custodians: any 2 of 3 decide"]
    N1["Node, seat 1"]
    N2["Node, seat 2"]
    N3["Node, seat 3"]
  end
  subgraph Stellar["Stellar"]
    R["wd-registry<br/>council · rules · warrants · public log"]
    T["wd-token<br/>confidential USDC"]
    PO["wd-policy<br/>verification · deny list · limits"]
    V["wd-verifier<br/>proof keys"]
    F["wd-account-factory"]
    AC["passkey accounts"]
    WV["wd-webauthn"]
  end
  W --> A
  W -- disclosure requests --> Custodians
  A --> P
  S -- signed results --> A
  A -- pays fees, reads events --> Stellar
  Custodians -- read events, attest, refuse --> R
  N1 <-.-> N2
  N2 <-.-> N3
  N1 <-.-> N3
  T --> PO & V & R
  F --> AC --> WV
```

Four layers:

1. **Contracts** hold every rule that matters: who may hold the token, who the auditor is, who may file what, and what was disclosed.
2. **The API** is the operator's service. It handles sign-up, identity verification, an archive of every contract event, holder notices, and a relayer that pays fees for users.
3. **Custodian nodes** are run by the custodians. They generate and hold the auditor key shares and answer disclosure requests for approved warrants. Dotted lines are the sealed key dealings the nodes exchange when they generate or reshare the key.
4. **The web app** is where people work. Passkeys sign in, sign transactions and derive the confidential-token keys. Proofs are generated in the browser.

---

## On-chain contracts

All contracts are in `contracts/` (soroban-sdk 28). Every contract has unit tests (`cargo test`).

### `wd-token`: confidential USDC

An OpenZeppelin `ConfidentialToken` over Circle's testnet USDC (SEP-41), with Warrant Desk hooks:

- **Fails closed.** Without a policy contract, every entry point reverts.
- **Designated auditor.** `register` accepts only auditor id 1, whose key is the council's group key. Until the council has formed, no account can register.
- **Eligibility.** Every account named in an operation must pass `wd-policy`.
- **Tier limits** on public amounts: deposits count against the credited account's monthly limit, and withdrawals against the debited account's. An account that has not been verified is on the open tier, 500 USDC each way a month. Verified people and businesses have no monthly limit. Transfer amounts are hidden and cannot be limited.
- **No spender delegation and no clawback** in this deployment.

Operations: `register`, `deposit`, `merge`, `withdraw`, `confidential_transfer`. Each proof-carrying operation is checked by `wd-verifier`.

### `wd-verifier`

UltraHonk verification keys for the register, withdraw and transfer circuits, fixed in the constructor. Keys cannot be added or replaced (error `400`): a replaceable key would let someone accept forged proofs. The keys are OpenZeppelin's, rebuilt byte for byte with the pinned toolchain (`circuits/oz`, `scripts/build-circuits.sh`).

### `wd-policy`: the eligibility gate

- `set_verified(account, kind, tier, country)` is called by the KYC service after an approved review.
- `revoke` is called by the KYC service. The former record is kept, so jurisdiction checks still work for past periods.
- `deny` and `undeny` are called by the compliance desk. The reason is public.
- `set_limits` sets monthly limits per tier: basic is 1,000 USDC, full is unlimited. Verified people and businesses are both recorded at full; basic is kept in the contract but no longer used. An account that has never been verified is limited to 500 USDC each way a month.
- `is_authorized` is what the token calls on every operation. A denied or revoked account is refused. Any other account may transact within its tier limit.

Only the party kind, tier and country are stored. The country is public on purpose: the registry uses it so that only an account's own country's authorities can file about it.

### `wd-registry`: council, rules, warrants and the public record

- **Council.**
  - The operator seats three custodians. A seat is live as soon as it is seated.
  - Each node posts its public key share `K_i = k_i·H`.
  - The contract checks the three shares lie on one line (`K3−K2 = K2−K1 ≠ O`) and derives the group key `K = 2K1−K2`.
  - It registers `K` as the token's auditor key and activates. It refuses to activate with fewer than two independent custodians.
  - The auditor key cannot be registered or rotated any other way (error `306`).
- **Resharing.** `ReplaceCustodian` and `RefreshShares` move the council to `Resharing`. New shares must reproduce the same group key (error `328`), so the auditor key never changes.
- **Carrying over to a new registry.** A deployed contract cannot be replaced in place, and the token reads its auditor key, for good, from the registry it was built with. New registry rules therefore go into a new registry that continues the old council:
  - `carry_over(predecessor)` (admin, only on a registry with no custodians yet) copies the three seats with their public key shares, the epoch, the timelocks and the baseline rules from an active registry. It refuses unless the copied shares make exactly the predecessor's key (error `330`), so the nodes keep their shares and every balance stays readable under the same key.
  - `carry_over_requester(account)` (anyone) copies one authority that was active at the carry-over, with the date it was approved. It decides nothing.
  - The events `council_carried_over`, `seat_carried_over` and `requester_carried_over` record it, and name the predecessor.
  - The token keeps reading the key from the earlier registry, which the deployment names as `auditor`. The API's upkeep keeps it, its code and the key alive.
  - [`scripts/carry-over.sh`](scripts/carry-over.sh) does all of it and updates the deployment file. Then the API and the nodes are redeployed.
- **Governance.**
  - The operator or a custodian proposes; two custodians approve; the change executes after its timelock.
  - Timelocks: scope rules 7 days, custodian change 7 days. Accreditation is 0 on this demo deployment so an approved authority can be executed at once. Restore that parameter to 2 days before offering the product to users. The authority checklist says so.
  - Actions: `SetProfile`, `AssignCountry`, `AccreditRequester`, `ReplaceCustodian`, `RefreshShares`. Authorities can be suspended.
- **Scope rules.**
  - A profile maps each requester kind to a maximum window, a maximum embargo and an expiry. Countries are assigned profiles.
  - Baseline rules:
    - tax authority: 366 days, no embargo;
    - financial regulator: 366 days, 90-day embargo;
    - court: 1,830 days, 180-day embargo.
- **Warrants.**
  - `file_warrant` checks:
    - accreditation and suspension;
    - that a verified subject is verified in the requester's country. An account that was never verified has no country on record, so any accredited authority may name it;
    - that the requester kind is permitted;
    - the window and embargo limits;
    - that a document hash is present.
  - It either files the warrant or records a refusal with its reason code.
  - A sealed warrant commits to `sha256(xdr(subject) ‖ salt)` and must carry an embargo.
  - Each warrant records a fresh X25519 `delivery_key`. Disclosures are encrypted to it, so only the filing authority can read them.
  - Two custodian votes approve or reject a warrant.
  - Each node records `attest_disclosure(scope_hash, partials_hash, event_count)`. When two nodes attest the same scope, the warrant is `Disclosed`.
  - `reveal_subject` opens a sealed warrant. If the revealed subject turns out to be verified in another country, the violation is recorded publicly.
  - Nodes record refusals with `log_refusal`.

Error codes are `300–328`. Every state change emits an event, and those events are the transparency log.

### Passkey accounts: `wd-webauthn`, `wd-account`, `wd-account-factory`

- **`wd-webauthn`** is a stateless, non-upgradeable OpenZeppelin `Verifier` for secp256r1 WebAuthn signatures. It requires user verification and is shared by every account.
- **`wd-account`** is an OpenZeppelin `SmartAccount`.
  - Its constructor creates one `Default` rule named `owner` whose signer is `External(wd-webauthn, p256_key ‖ credential_id)`.
  - The owner can add devices, add rules scoped to one contract, and attach policies.
  - No operator key can act for an account.
- **`wd-account-factory`** deploys accounts at `contract_id(factory, sha256(salt ‖ key))`.
  - The address follows from the passkey, so the API knows it as soon as the passkey is registered.
  - Nobody can take that address with a different key.
  - People use a zero salt; organizations use `sha256("org:" ‖ org_id)`.

A passkey signs `sha256(xdr(AuthDigestPreimage{account, signature_payload, context_rule_ids}))`. That binds each signature to one account, one authorization entry and one choice of rules.

### `wd-team`: officers and approvals for an organization's account

`wd-team` is an OpenZeppelin smart-account policy. The founder installs it on the organization account's `owner` rule when they first give someone access.

- **Officers sign with their own accounts.** Each officer is added to the `owner` rule as `Signer::Delegated(their personal account)`, not as a copy of their passkey key. When the organization's account checks the officer, it calls `require_auth_for_args` on the officer's account. That account approves with its own passkey, in a second authorization entry signed in the same passkey prompt. If an officer adds or replaces a passkey on their own account, nothing on the business's account has to change.
- **Who counts.** At install, the policy records the rule's existing signers, the founder's passkeys, as one person: the account's creator. Every other signer on the rule is an officer. An officer can have an end date (`set_end`): after that ledger they no longer count, and their signature on their own does not pass.
- **What one person may do.** For a business:
  - Routine calls pass with one person: registering for the token, merging, moving money in, withdrawing to the account itself, and signing in to the bank anchor.
  - Payments need `threshold` people, set with `set_threshold`, 1 to 15. This covers confidential transfers, withdrawals to someone else and USDC sent out.
  - Anything outside the organization's contracts, and any change to the account itself, needs the creator. With a threshold above one, it also needs one more officer who still has access. When no other officer has access, the creator can act alone again, so the account can never be locked.
  - With no policies, OpenZeppelin would require every signer on the rule. The policy decides instead, and refuses an entry signed by nobody it counts.
- **No re-entry.** The policy never calls the account, because Soroban forbids re-entering a contract already on the call stack. The account adds and removes officers with its own `add_signer` and `remove_signer`. End dates and the threshold are changed through the account's `execute`, so the call reaches the policy from the account and not through `__check_auth`.
- An officer also holds one narrow rule with their own passkey: `CallContract(anchor's web-auth contract)`, ending with their access. A SEP-45 sign-in accepts only the account's own authorization entry, so the approval of the officer's personal account cannot travel with it.

Error codes are `4300–4307`. `contracts/team/src/test.rs` checks each rule against real `wd-account` and `wd-webauthn` contracts: delegated signers, thresholds, end dates, scope, routine calls and the creator's fallback.

---

## Off-chain services

### API (`apps/api`): operator service

Built with Fastify 5 on Postgres.

| Area | What it does |
|---|---|
| **Sign-up and sessions** | Email one-time codes, then a WebAuthn passkey (PRF extension requested). Sessions are an HTTP-only cookie whose token is stored hashed. Invitations onboard staff of authorities, custodians and the operator. An invitation is emailed when SMTP is set up, and its link is always shown to the inviter. The link works only for the invited email |
| **Identity verification** | People: a Self session (Pre-KYC flow: 18 or over, OFAC screening, issuing country revealed; nothing else). Only the Svix-signed `verification.completed` webhook approves, because only it carries Self's nullifier, which is unique so one document verifies one account. Sessions are also polled so the person sees progress. On a server without Self, people ask the compliance desk instead, naming their document's country, and another member of operator staff approves or returns them; the same on-chain record is written. A server with Self never takes desk requests. Businesses: an owner or admin submits the registration (whether they verified themselves is shown to the desk, not required), and the operator's compliance desk approves or returns it with a note. Approval calls `set_verified(account, kind, tier, country)` once the account is live; both are full tier (no monthly limit), people in their document's issuing country, businesses in their country of registration |
| **Accounts** | Records a person's account when their first passkey is registered and deploys it through the relayer. When a deployed account has an approved verification, writes it to the policy contract. Organization accounts are created on request by an owner or admin |
| **Relayer** | `POST /relay/prepare` simulates a call and returns the authorization entries to sign. `POST /relay/submit` re-simulates with the signed entries (enforcing them), checks the fee, signs as a channel account, submits and waits |
| **Officers' access** | The officer who creates an organization's account can let other owners, admins and officers sign for it, until a date if they choose. Their browser installs `wd-team` on the account's owner rule, adds the officer's own personal account as a delegated signer, sets the end of their access, and adds the one narrow rule for the bank anchor's sign-in. For a business, it also seals the account's spending key to the passkey that opens the officer's account. That sealing key is X25519, derived from the passkey's PRF. The API records the access only after checking the team on-chain: the officer's account is on the rule, and the end date and the anchor rule match what was asked. It forgets the access only once neither holds them. Officers cannot change the account alone. Access given before teams existed (rules holding the officer's passkey, one per contract) still works, can be removed, and blocks two approvals until it is renewed onto the team |
| **Approvals** | When the account's team needs more than one person for a call, `POST /relay/prepare` says so and gives the signatures about a week (`approval`, `validUntilLedger`). The first officer signs and the call waits as a request (`POST /approvals`), one call or a list, such as a whole payroll. Each approver signs the same authorization entry (same nonce, same expiry) in their browser. The API merges the signatures (`POST /approvals/:id/approve`) and counts them the way the policy does. Once enough people have signed, it sends the calls in order through the relayer. A change of access recorded with the request is saved once the calls land. A confidential payment is proved against the balance as it stands, so only one request that moves money waits per account, and other spending from it is held until it is approved, cancelled or expires. The API never sees a private amount: approvers read it from the payment itself |
| **Bank transfers** | Checks the anchor's withdrawals before the relayer pays for them; see below. Everything else about bank transfers happens between the browser and the anchor: [`packages/chain/src/anchor.ts`](packages/chain/src/anchor.ts) checks the anchor's sign-in challenge (its contract, function, arguments, nonce and the anchor's signature) before the passkey signs it, and builds the withdrawal's destination as a muxed address (CAP-67) from the anchor's account and memo |
| **Ledger upkeep** | Every six hours, checks the time to live of each contract instance, each contract's code, the passkey account code and every deployed account. It restores anything archived and extends anything due to expire within 30 days, out to 90 days, paid by the relayer's channels. The operator console shows the entries nearest to expiring. Measured on testnet: 90 days for the whole deployment costs about 470 XLM, almost all of it rent on contract code |
| **Archive** | Pages every Warrant Desk contract's events from RPC into Postgres, along with the proof payload each token operation carried. Events are kept forever, beyond RPC retention |
| **Notices** | In-app and email for signup codes, invitations, deposits and withdrawals (public amount), confidential payments (no amount), warrants filed, approved, rejected, disclosed and unsealed, custodian review, a seat going live, the network activating, proposals, and identity and business verification results |
| **Documents** | Signed orders for the custodians, registration papers for the compliance desk, an authority's papers for staff and then the custodians, and a custodian applicant's papers for staff. The browser encrypts each file and its name with a random key (AES-256-GCM) and seals that key to each reader's passkey sealing key, which is published at sign-in. The API stores ciphertext in Postgres and decides who may fetch it: current members of the seated custodians, or compliance staff. Whoever can open a document can share it with readers who were not ready earlier: their browser does it by itself in the background while they are signed in, with the passkey they signed in with, so it never prompts. Custodians and staff whose passkey cannot receive files yet are asked to set it up on every page, and a custodian who becomes ready after an order was sent has it asked for automatically. A custodian who cannot open the order behind a pending warrant can ask the authority for it: the officer who sent it is emailed (or, if it was never sent, everyone acting for the authority), and the custodian is emailed once it is shared. Asking gives no access; only the authority's browser can seal the file's key, and only to custodians' passkeys. An order is accepted only if one of the authority's warrants was filed with its fingerprint. PDF, JPEG and PNG, up to 10 MB a file and 50 MB an organization |
| **Public endpoints** | `/public/log`, `/public/warrants/:id` and `/public/council` for the transparency log. `/public/key-shares` lists every version of the custodians' public key shares. `/archive/...` serves raw events for wallet recovery and auditors |
| **Joining** | `POST /orgs` sets up a business owned by whoever creates it. Authorities and custodians apply: `POST /applications` starts a draft, held by an organization in status `applied` with nobody in it, so its papers use the documents store (kinds `authority` and the new `custodian`, sealed to the applicant and to staff). `POST /applications/:id/send`, `PUT` to correct, `/withdraw`. Staff read `GET /operator/applications` and decide with `POST /operator/applications/:id/decision` (`approve`, `correct` with a note, `decline` with a reason). Approving makes the applicant the owner; declining or withdrawing deletes the organization and its papers. Nobody decides their own application, and each step is in the audit log and emailed |
| **Operator console** | Create organizations, send invitations, read applications, read the audit log |
| **Developer platform** | Apps, their team, keys and allowed web addresses (`/developer/apps/...`, signed in). Keys are stored as SHA-256 hashes and shown once. The browser SDK calls `/v1/client/...` with a publishable key, checked against the request's origin; the server SDK calls `/v1/app`, `/v1/accounts` and `/v1/events` with a secret key. An app's accounts are passkey smart accounts deployed by the relayer, under a salt derived from the app. Events are derived from the archive and posted to webhook endpoints, signed with HMAC-SHA256 and retried with backoff. Staff suspend and resume apps (`/operator/developer-apps`). `/sdk/:file` serves the two SDK packages |

**What the relayer will pay for.** It pays fees but never acts as an authorizer:

- It refuses any call that would need one of its own accounts to authorize (source-account credentials).
- It only sponsors:
  - token operations;
  - registry operations by authorities and custodians;
  - `factory.create`;
  - management calls on accounts the user controls;
  - a USDC payment to the network's anchor from an account the user controls, only when the anchor confirms, with that account's own sign-in, that the account's withdrawal is waiting for exactly that amount at exactly that address.
- Limits: a 500-transaction daily allowance per user, 2,000 a day per developer app, and a 5 XLM fee cap per call.
- Channel accounts are locked with Postgres advisory locks, so several API instances can share them.
- Every relayed transaction is recorded in `relayed_transactions`.

Measured on testnet: deploying an account costs 0.026 XLM, and a passkey-signed account call 0.052 XLM.

### Custodian node (`apps/node`): one per seat

Each custodian runs a node. It keeps its key share encrypted at rest (AES-256-GCM under `STATE_KEY`, written atomically). Everything it does is decided from chain state:

- **Key generation and resharing.**
  - Rounds come from the registry's phase, epoch and seat holders, so nodes agree on them without coordinating.
  - Every dealer serves `GET /dkg/:round/dealing/:seat`. The response holds the dealer's Feldman commitments and the recipient's share, sealed to the recipient's node key (X25519 derived from its on-chain ed25519 address) and signed by the dealer's node key.
  - Receivers verify the signature, the Feldman equation and, when resharing, that the dealer reshared its own current share (`C0 = λ·K_dealer`).
  - The registry is the referee: shares built from inconsistent commitments are not on one line, and it refuses them.
  - When a seat is replaced, the two remaining holders deal.
- **Its own event index.** The node reads the token's withdrawals and transfers from RPC itself and never uses the operator's archive for scope. If it multiplied whatever points it was handed, it would be a decryption oracle for accounts outside the warrant. A node that starts after RPC retention fills the gap from both peers, and only with entries they report identically.
- **Disclosure.** `POST /warrants/:id/disclosure` works only for an approved, unexpired warrant whose authority is not suspended.
  - **Scope.** The subject's withdrawals, plus transfers in either direction, closed in `[from, to)`.
  - **Timing.** Disclosure is possible only after the period has closed and settled, so a warrant cannot be used for live surveillance.
  - **What it computes.** For each event, the node computes `k_i·R_e` with a Chaum–Pedersen proof bound to `registry | warrant | event`.
  - **Delivery.** The result is sealed to the warrant's delivery key. The node attests the scope hash, a hash of what it delivered, and the event count on-chain.
  - **Repeats.** A repeated request returns the same disclosure.
  - **Sealed warrants.** The authority must supply the subject and salt. The node checks them against the commitment, and that a verified subject is verified in the authority's country, before disclosing. It unseals the warrant on-chain when the embargo ends.
- **Refusals on the record.** Requests for pending, rejected, withdrawn or expired warrants, a suspended authority, or the wrong sealed subject are refused on-chain, once per warrant and reason.

Setup for custodians is in [`apps/node/README.md`](apps/node/README.md).

### Web app (`apps/web`)

React, Vite and TanStack Query, against the API only. There is no local or sample data: every screen reads the API, which reads Postgres and the chain.

**Finding your way.** Public pages share one header: **Guide**, **Developers** (documentation, quickstart, your apps) and **Public record** (its six lists), each menu saying in a line what the page holds; on a phone they fold into one grouped menu. Signed in, a workspace switcher chooses between the person and each organization they belong to, and the sidebar shows that workspace's pages. One person can be a holder, an officer of an authority and a custodian at the same time. On a phone the sidebar becomes a drawer, with the first four pages in a bottom bar, and pages with many sections fold them into one menu button.

| Area | Screens | What they do |
|---|---|---|
| Everyone | Sign up, sign in, join | Email code then passkey; invitations skip the code. Sign-in is a passkey prompt |
| You | Home, get test USDC, identity, my records, passkeys, add an organization | Add an organization sets up a business at once, or starts an application for an authority or a custodian, with its papers and a status page that follows Warrant Desk's decision. Home is the wallet and the account together: the confidential balance, what is waiting, and a short explanation of the product. The name is editable until Self approves it. My records lists warrants about the person's accounts |
| Wallet | Home (personal), wallet and payroll (businesses), get test USDC | Opens the confidential balance with a register proof. On testnet, takes 10 USDC a day. Adds public USDC, makes incoming funds spendable, sends and withdraws with proofs generated in the browser. History is rebuilt from events with the viewing key and checked against the on-chain commitments |
| Organization | Overview | Members and invitations, the organization's smart account, and its legal name until verification locks it. KYB for businesses |
| Authority | Warrants, file a warrant, warrant detail | Files `file_warrant` from the authority's account, with the legal instrument hashed on the device. Withdraws, unseals, and collects and opens disclosures in the browser. Asks Warrant Desk to block the account a warrant names, with a public reason and a private note |
| Custodian | Warrants to review, council, node | `vote_warrant` with a public note, and a local hash check of the instrument. Proposal votes and `accept_nomination`. Activate the prepared node; seating puts that seat online |
| Developers | Apps, app (get started, API keys, webhooks, accounts, events, usage, team, settings), documentation | Create an app and see its keys once; allowed web addresses; webhook endpoints with their secrets, deliveries and retries; the app's accounts and events; 30 days of usage; owners, admins and viewers. The documentation is public at `/developers/docs` |
| Operator | Overview, organizations, council and rules, enforcement, developer apps, staff audit trail | Service and signer health. Onboarding with owner invitations, and an Applications tab where staff read each application's papers and approve it, ask for a correction or decline it. Seating custodians while the council forms, then proposals with execute and withdraw. Deny list and suspensions, and authorities' requests to block an account: block with a public reason or decline with an answer. The holder is emailed when blocked or unblocked. Developer apps: every app, and suspend (with a reason) or resume |
| Public | Transparency log, warrant, council, authorities, refusals, rules by country | Read models folded from archived events, linked to stellar.expert |

- [`src/lib/client.ts`](apps/web/src/lib/client.ts) holds the passkey session, the PRF root secret, and `relay()`.
- [`src/lib/registry.ts`](apps/web/src/lib/registry.ts) builds the registry calls. It also derives each warrant's delivery key and sealing salt from the filing officer's passkey: HKDF of the PRF root over the instrument hash, so nothing is stored.
- [`src/lib/wallet.ts`](apps/web/src/lib/wallet.ts) is the holder's wallet:
  - keys come from the passkey (PRF) once per session and stay in memory;
  - circuits load on first use;
  - each proof takes 3 to 5 seconds on one thread;
  - the state is rebuilt from the archive by [`walletFromEvents`](packages/chain/src/confidential.ts) and checked against `confidential_balance`.
- [`src/lib/anchor.ts`](apps/web/src/lib/anchor.ts) and [`src/ui/bank.tsx`](apps/web/src/ui/bank.tsx) are bank transfers. The browser signs in to the anchor with one passkey prompt and keeps the sign-in for the day. It opens the anchor's form in a popup (anchors refuse to be framed) and follows the transfer every few seconds. When a deposit arrives, it moves the USDC into the confidential balance. For a withdrawal, it shows what the anchor asks for, takes any shortfall out of the confidential balance, and pays the anchor with the transfer reference, so the relayer can check it.
- [`src/lib/disclosure.ts`](apps/web/src/lib/disclosure.ts) is the authority's verifier:
  1. asks two nodes for their disclosure;
  2. opens the sealed boxes;
  3. checks them against the on-chain attestations;
  4. verifies each DLEQ proof against the key share the seat had posted when it answered (`/public/key-shares`), after checking that those shares still make the council's key;
  5. combines the partials;
  6. opens every transfer and withdrawal against its commitment, then exports a CSV statement.

### Libraries

- **`packages/sdk`** (`@warrant-desk/sdk`) is the cryptography, bit-compatible with the OpenZeppelin circuits:
  - Poseidon2 (via bb.js) and Grumpkin;
  - key derivation from the passkey PRF;
  - the prover (noir_js and UltraHonk with the keccak oracle);
  - wallet state replay;
  - threshold operations: DKG, resharing, partials with DLEQ proofs, combining partials, and opening events;
  - sealed boxes (X25519 + HKDF + AES-GCM).
- **`packages/client`** (`@warrant-desk/client`) is the browser SDK for other products: passkey accounts on their domain, private payments and notices, through the API's `/v1/client` routes with a publishable key.
- **`packages/server`** (`@warrant-desk/server`) is the server SDK for other products: accounts, events and webhook signatures, with a secret key.
- **`packages/chain`** (`@warrant-desk/chain`) is the Stellar layer:
  - spec-built contract clients that throw `ChainError` with the contract's code;
  - event scanning and decoding;
  - token payload extraction;
  - passkey-account helpers: address derivation, the auth digest, `signWithPasskey`, and DER to low-S compact signatures.

---

## Key flows

### 1. A person joins

1. They enter their email, their name and a 6-digit code, then create a passkey. The name can be corrected until Self approves the identity; after that it cannot be changed.
2. The API derives the account address from the passkey with the factory formula and records it as `pending`. The relayer calls `factory.create(0, key)`, and the account is live a few seconds later.
3. They verify with Self: the app reads their passport or ID card chip and proves they are 18 or over and not on a sanctions list, revealing only the issuing country. On the signed result, the API calls `wd-policy.set_verified(account, person, full, country)`. On a server without Self, the compliance desk approves them instead and the API makes the same call.
4. In the browser, a passkey PRF evaluation gives a 32-byte root secret. From it, `sk = HKDF(root, "spending-key/v2/<token>/<account>")` and `vk = Poseidon2(VK, sk, addr(token))`. The account registers `Y = sk·H` and `PVK = vk·H` with a register proof. The token records the council's key as its auditor.

The spending key is bound to the account as well as the token, so one person's personal and organization accounts register unrelated keys and cannot be linked on-chain.

### 2. Paying

- **Faucet.** On testnet, the account can receive 10 USDC once a day from a shared faucet account. The server buys Circle testnet USDC with friendbot XLM and pays the smart account. A second request the same day is refused.
- **Deposit.** USDC moves from the account into its receiving balance: public amount, policy-checked, limited by tier.
- **Merge.** The receiving balance is added into the spendable balance. No proof is needed.
- **Transfer.**
  - The sender proves in the browser that the amount fits the balance.
  - The amount is encrypted twice: to the recipient's viewing key, and to the auditor key. The auditor copy is for the sender side and the recipient side, under one ephemeral `R_e = r_e·H`.
  - The transaction carries the commitments `C_transfer` and `C_spend'`, against which any disclosure is later checked.
- **Withdraw.** Confidential balance back to public USDC, with a balance checkpoint encrypted to the auditor.
- **Two approvals.** For a business that requires two people, the payment is proved and signed as usual, then waits.
  - Another officer opens it and sees the recipient and the amount.
  - A private amount is the drop in the balance. The officer's browser reads it from the new balance the payment carries, encrypted to the account's viewing key, which every officer with access holds.
  - The officer approves with their own passkey, and the API sends the payment. A payroll waits as one request: the payments are proved one after another, each from the balance the one before leaves, and sent in that order.

Every one of these is a passkey-signed call relayed by the operator. Holders never need XLM.

### 3. Forming the council

1. The operator seats three custodians (`seat_custodian`). Each seat is live at once.
2. The three nodes see the round on-chain, deal, exchange sealed dealings, verify them and post `K_i`.
3. The third valid share activates the network. The group key becomes the token's auditor key.

### 4. A warrant, end to end

1. **Accreditation.** The authority or the operator's staff add its papers. The operator proposes `AccreditRequester(authority account, application)`. Two custodians approve. On this demo deployment the waiting period is 0, so it can be executed at once. The contract still enforces a delay when one is configured; restore 2 days before real users.
2. **Filing.**
   - The authority generates an X25519 key pair in its browser and keeps the secret.
   - It files a warrant: subject (named, or sealed with an embargo), period, document hash, reference and the delivery public key.
   - The registry files it or refuses it with a reason. Both are public.
3. **Notice.** For a named subject, the holder is notified at once. For a sealed subject, they are notified when it is unsealed.
4. **Review.** Filing sends the signed instrument to the custodians, encrypted. A custodian's browser opens it with their passkey, and only if it matches the document hash on-chain. They read it and vote. Two votes decide.
5. **Disclosure.**
   - Once the period has closed, the authority asks two nodes for their disclosures.
   - Each node computes partials for exactly the subject's events in the period, seals them to the delivery key and attests on-chain. The second matching attestation marks the warrant `Disclosed`.
6. **Opening.** In the authority's browser:
   1. open each box and check `sha256(plaintext)` against that node's attestation;
   2. verify every DLEQ proof against the seat's on-chain `K_i`;
   3. combine two partials per event into `k·R_e`;
   4. open the auditor ciphertexts and check each opening against `C_transfer` and `C_spend'` from the transaction.

   The authority learns each transfer amount and the subject's balance after each checkpoint. A wrong value cannot pass the commitment check.
7. **Public record.** Anyone can see that warrant #n was filed by whom, approved by which seats, and disclosed covering how many events, with the scope hash. If an authority reports a wrong scope, it can be shown wrong against the chain.

### 5. Recovery

A holder who loses their device but keeps the passkey (synced passkeys) derives the same keys. They rebuild their balances by replaying their account's events from the archive (`/archive/accounts/:address/events`). For events still within RPC retention, they can replay straight from the chain. Wallet replay checks every opening against on-chain commitments, so a tampered archive is detected rather than trusted.

---

## Cryptography

| Item | Construction |
|---|---|
| Balances and amounts | Pedersen commitments on Grumpkin (`v·G + r·H`), as in the OpenZeppelin confidential token |
| Proofs | Noir circuits (OpenZeppelin, vendored at v0.8.0), UltraHonk with the keccak oracle, verified on-chain |
| Auditor key | `K = k·H`, with `k` shared 2-of-3 by a joint Feldman DKG over degree-1 polynomials; `k` is never assembled |
| Partial decryption | `P_i = k_i·R_e`, with a Chaum–Pedersen proof that `log_H K_i = log_R P_i`, Fiat–Shamir over SHA-256, domain `warrant-desk/dleq/v1`, context `registry | warrant | event` |
| Combining | Lagrange at zero over any two seats |
| Resharing | Each holder deals a line with constant term `λ_i·k_i`; new shares reproduce `k` |
| Node-to-node and node-to-authority delivery | X25519 ephemeral key exchange, HKDF-SHA256, AES-256-GCM, with associated data binding the box to its round, warrant and seat |
| Holder keys | Passkey PRF (32 bytes), then HKDF-SHA256, then `sk mod r`; `vk = Poseidon2(2, sk, address_to_field(token))` |
| Account signatures | WebAuthn ES256 over `sha256(xdr(AuthDigestPreimage))`, low-S, user verification required |

The SDK's Poseidon2, key derivation, encryption and commitments are tested against OpenZeppelin's test vectors. The six verification keys rebuilt with the pinned toolchain (nargo 1.0.0-beta.11, bb 0.87.0) match the committed ones byte for byte.

---

## Trust model

| Party | Can | Cannot |
|---|---|---|
| Operator | Verify identities, deny accounts (publicly), propose changes, pay fees, delay service | Decrypt anything; file warrants; approve its own proposals; sign for any user's account; change the auditor key or proof keys |
| One custodian | Vote, refuse, delay; decrypt nothing on its own | Disclose with one share; vote twice; change the key |
| Two custodians | Approve a warrant or a governance action, in public and after its timelock | Act off the record without colluding: decrypting outside the protocol needs two custodians to combine shares secretly. The registry therefore requires at least two seats to be marked independent of the operator. On the live site the team still runs all three nodes. |
| Authority | File within its kind, about accounts verified in its country or not verified at all; read what it was disclosed | File about accounts verified in other countries; see more than the warrant's account and period; read other authorities' disclosures |
| Holder | Hold, pay, see every warrant about them, recover without the operator | Be identified by the public from the chain (only country, tier and kind are public) |

The independence rule requires at least two of three seats to be marked independent of the operator. Threshold secrecy rests on those two not colluding. On the live site the team runs all three nodes, so that mark is not yet a separate organization holding the share.

---

## Known limitations

- **Proofs are not zero-knowledge yet.** Soroban's UltraHonk verifier accepts only the non-zero-knowledge flavour, so proofs are not guaranteed to hide balances and amounts. See [What the proofs do not guarantee yet](#proof-on-stellar). Addresses are public in any case: the token gives confidentiality, not anonymity.
- **Incoming transfers reveal the sender's balance.** The token encrypts both sides of a transfer to the auditor under one ephemeral key. Disclosing a transfer the subject received therefore also opens the sender's balance after it. This comes from the OpenZeppelin token's auditor encryption.
- **Resharing needs every holder online.** If one of the remaining holders is offline, resharing waits.
- **Removing an officer from an organization's account.** They come off the account's team and their rules come off the account, so they can no longer move anything. They keep the spending key they were given, so they can still read the balance. Cutting that off needs a new account, because the token has no key rotation.
- **Approvals are sent by the operator.** The account's policy decides whether enough people signed, but the requests and their signatures wait on Warrant Desk's server until the last approval. If the server is down, a request waits, and after about a week its signatures expire. A request that moves money holds other payments from the account while it waits.
- **Readers' keys come from the operator.** The API tells a browser which passkeys a document goes to, as it also serves the web app itself. Stored documents cannot be read, but a dishonest operator could name a key of its own for documents added later.
- **Unverified accounts have no jurisdiction.** An account that was never verified has no country on record, so any accredited authority may file about it. Two custodians must still approve, the holder is still told, and everything is public. Verifying gives a holder the protection of their own country's rules.
- **The compliance desk can verify people by hand** on a server without Self. That path has no document nullifier, so one document could verify several accounts there. A server with Self never offers it.
- **PRF is required.** Authenticators without the PRF extension can sign in but cannot hold a confidential balance. The web app says so.
- **Rent.** Keeping the deployment alive costs the operator about 470 XLM per 90 days, mostly rent on contract code. The API's upkeep pays it from the relayer channels, which must stay funded.
- **Fixed parameters.** Delays and baseline rules are constructor parameters. Changing them takes governance (`SetProfile`) for profiles, or a new registry that carries the council over.
- **Accounts made through developer apps are unverified.** The SDK has no identity check yet, so these accounts keep the 500 USDC monthly limit, and as unverified accounts they can be named by any accredited authority. The SDK packages are served by the API, not yet published on npm, and only test mode exists.
- **A carried-over deployment depends on its earlier registry.** The token reads the council key from it on every payment, so it must stay alive (the upkeep sees to it). Countries assigned to their own rule set are not carried over: the live deployment had none.

---

## Repository layout

```
contracts/            Soroban contracts (Cargo workspace)
  token/ policy/ registry/ verifier/
  webauthn/ account/ factory/ team/
circuits/oz/          OpenZeppelin Noir circuits and verification keys (vendored, MIT)
packages/sdk/         cryptography, prover, wallet, threshold, boxes
packages/chain/       contract clients, events, passkey-account helpers
packages/client/      browser SDK for other products (@warrant-desk/client)
packages/server/      server SDK for other products (@warrant-desk/server)
examples/quickstart/  a product using both SDKs: a page and a webhook server
apps/api/             operator API (auth, KYC, accounts, relayer, archive, notices)
apps/node/            custodian node
apps/web/             web app
contracts/wasm/       the built contracts, deployed by scripts/deploy-testnet.sh
scripts/              local.sh (run everything), deploy-testnet.sh, council-local.sh,
                      carry-over.sh, dev-api.sh, preflight.mjs, production.sh, build-circuits.sh,
                      pack-sdks.mjs (the SDK packages the API serves)
deployments/          testnet.json and production.json: addresses, roles, start ledger, nodes
compose.yaml          Postgres and the mail catcher, for scripts/local.sh
tools/bin/            pinned nargo and bb (git-ignored, project-local)
```

---

## Development

GitHub Actions runs the contract, web, library and API suites on every push and pull request (`.github/workflows/ci.yml`). [Run it yourself](#run-it-yourself) starts the whole system with `scripts/local.sh`. Its pieces can also be run on their own:

```sh
pnpm install

# Contracts (needs Rust with the wasm32v1-none target, and stellar-cli 25.2 or later)
# cargo test copies contracts/wasm/wd_account.wasm into the path the factory tests read.
cd contracts && cargo test && stellar contract build && cd ..

# Libraries and services
(cd packages/sdk && npx vitest run)
(cd packages/chain && npx vitest run)          # reads testnet
(cd apps/node && npx vitest run)               # three nodes over HTTP; one suite reads testnet
(cd apps/api && npx vitest run)                # needs Postgres (database warrant_desk_test); the relayer suite uses testnet
(cd packages/client && npx vitest run)
(cd packages/server && npx vitest run)
node scripts/pack-sdks.mjs                     # builds the two SDK packages into dist/sdk

# API: scripts/dev-api.sh sets the role keys from the stellar CLI keystore
scripts/dev-api.sh

# Web, proxying /api to :8080
cd apps/web && npx vite --port 5179 --strictPort
```

The API applies database migrations when it starts. `node scripts/preflight.mjs` checks that the running stack is ready for an end-to-end run, and changes nothing. `scripts/deploy-testnet.sh` deploys a contract set; it rebuilds the contracts when Rust is installed and copies them into `contracts/wasm`, which is what it deploys from.

### A council on one machine

Until the independent custodians run their own nodes, one party can run all three. [`scripts/council-local.sh`](scripts/council-local.sh) keeps each node's key in the stellar CLI keystore (`wd-node-1..3`) and its state key and data under `.council/`:

```sh
scripts/council-local.sh keys      # create and fund the three node keys
scripts/council-local.sh start     # run the nodes on :8091-8093 (status, stop)
# after signing up in the web app as the operator's administrator:
scripts/council-local.sh seat --owner you@example.org --country GB \
  --names "First Custodian Ltd|Second Custodian Ltd|Third Custodian Ltd" --independence "o,i,i"
```

`seat` does the following, and is safe to rerun:

1. creates the three custodian organizations, owned by `--owner`;
2. deploys their accounts, controlled by the owner's passkey;
3. registers the nodes;
4. seats them on-chain.

Seating puts each seat online immediately. The nodes generate the auditor key and the network activates once all three are seated. The registry needs at least two seats marked independent (`i`). That flag is public and permanent, so set it only for organizations that are independent of the operator. Replace interim seats later with `ReplaceCustodian` proposals.

### One origin in production

With `WEB_DIST=apps/web/dist`, the API serves the built web app at `/` and answers under `/api` (Self's webhook is then `/api/webhooks/self`). [`deploy/`](deploy) has Dockerfiles and `fly.toml` files: one app for the API with Fly Postgres, and one per custodian node, each with a volume for its key share.

### API configuration

On a workstation, put secrets in `apps/api/.env` (gitignored; template in [`apps/api/.env.example`](apps/api/.env.example)); variables already in the environment win. `pnpm --filter api check [--to you@example.org]` tests the Self and SMTP credentials against the real services and changes nothing.

| Variable | |
|---|---|
| `DATABASE_URL`, `PUBLIC_ORIGIN` | Required. WebAuthn binds to the origin |
| `SELF_API_KEY`, `SELF_FLOW_ID`, `SELF_WEBHOOK_SECRET` | Identity verification with Self (`sk_test_` keys take mock documents, `sk_live_` real ones). In the Self dashboard, deploy a Pre-KYC flow with minimum age 18, OFAC screening, and the issuing state and nationality reveals, and add a webhook to `/webhooks/self` (`/api/webhooks/self` on one origin), which needs a public URL. Without the first two, people are verified by the compliance desk instead; without the webhook secret, Self results cannot be approved |
| `SMTP_URL`, `MAIL_FROM` | Email codes and notices. Without them, invitations still work by link |
| `KYC_SERVICE_SECRET` | The policy's KYC role, which writes verifications on-chain |
| `OPERATOR_SECRET` | The registry's operator role, used for proposals |
| `RELAYER_SECRETS` | Comma-separated channel secrets, which must match `roles.relayers` in the deployment. Without them, accounts stay pending and nothing is relayed |
| `ADMIN_SECRET`, `COMPLIANCE_DESK_SECRET` | Seating custodians while the council forms; the deny list |
| `WEB_DIST` | Built web app to serve on the same origin |
| `DOCUMENTS_MAX_MB` | Room for all encrypted documents together, 400 by default. Keep it well under the size of the database volume |

Every integration without credentials answers "not configured" instead of pretending to work.

---

## Testnet deployment

`scripts/deploy-testnet.sh` deploys everything, reuses contracts already deployed under their alias (`FRESH=1` redeploys all), creates and funds the relayer channels, and writes `deployments/testnet.json`.

| Contract | Address |
|---|---|
| wd-token | `CDZFTYVBGTSM46ZDJXZ7OVXRJFFCV225I35EBQLBBNA7ASY7XYDCQ52Q` |
| wd-registry | `CDHYDKXI3IGWK4BMQTY5ER4VNFNH2SHOF7ZUM4HSQRXI2YI4M4VGSQ22` |
| wd-policy | `CC7XDWLPM5DIKQE445IR6FWSTLKLXULEE7F4Q4OWBUZ2XR6C22YS5NWP` |
| wd-verifier | `CAHM3D2GMVAFDD5N3UNBIH5JR62L5BQTMRGSXVGYH6XPC5K5V55QH5U3` |
| wd-webauthn | `CAJP5P5UZPURLWOJMF5REP5BLMHRBUAXDAEBPCTHXYP4WW76XLGG62CG` |
| wd-account-factory | `CAQ26TM3CB7KWGN5ICEPY4EDE2XBJFBVN3ZAOOOYUROUVECFHAJH7SGT` |
| wd-team | `CB3GMWU7VMWEXDQ2G56IWOLYMZJDZSFZ7OC2QK4GDUNKZK5GDH37PHV6` |
| USDC (Circle, SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

The roles (admin, KYC service, compliance desk, operator and three relayer channels) are separate testnet identities. On mainnet, each belongs behind a multisig.

## Live deployment

**https://warrant-desk.fly.dev**: the API and web app on one origin (Fly app `warrant-desk`, Postgres `warrant-desk-db`). It runs against its own contract set on Stellar testnet (`deployments/production.json`, keys `wdp-*`), separate from the development deployment, because passkeys are bound to the site's domain.

| | |
|---|---|
| Custodian nodes | Three Fly apps, each with its own volume and key share: [node 1](https://warrant-desk-node-1.fly.dev/status), [node 2](https://warrant-desk-node-2.fly.dev/status), [node 3](https://warrant-desk-node-3.fly.dev/status). Each status page shows its seat, its public key share and how far it has indexed the token's events |
| Council | Seated and active since 16 December 2026, epoch 1. Carried over to a new registry on 18 December 2026 with the same three seats and key shares. The shares on Stellar match the nodes', and make the token's auditor key ([public council page](https://warrant-desk.fly.dev/public/council)) |
| Authorities | One accredited by two custodian votes on 17 December 2026, carried over with that date ([approved authorities](https://warrant-desk.fly.dev/public/authorities)) |
| Identity | Self, with a live key since 19 December 2026: it accepts real electronic passports, and each finished check costs Self credits |
| Email | Sent through SMTP |
| Developer platform | Live since 21 December 2026 in test mode: the console at [/developers](https://warrant-desk.fly.dev/developers), the [documentation](https://warrant-desk.fly.dev/developers/docs), and both SDK packages at `/api/sdk/` |
| Contracts | Token, policy, verifier and accounts deployed on 16 December 2026. The registry was replaced on 18 December 2026 by carrying the council over, so warrants may name unverified accounts. Balances, accounts and verifications did not move |

`DEPLOYMENT=production scripts/deploy-testnet.sh` deployed it, and `scripts/carry-over.sh production` moved it to the current registry. The web build picks the deployment with `VITE_WD_DEPLOYMENT` (the Docker build argument `WD_DEPLOYMENT`), and the API and nodes with `WD_NETWORK`.

| Contract | Address |
|---|---|
| wd-token | `CANR3DKLCPL3ITKLU3JVZCILTHZCQPYLPLZWEMQMETPB6NWSSFELAY52` |
| wd-registry | `CB5HVETCQRDIHPBGETQJH67S63VOSHQLQDISFUFCXLNGACQL7H3RPFGI` |
| wd-registry, earlier (holds the key the token reads) | `CBAVKLBHVPWXPCYXBR7MMPD4LN6FBJXCJRVFHNW6GRUWIFD4E2QWB3QN` |
| wd-policy | `CA7PQOMY7P3WFYJQXMCR322VJCOI7VASM55EWS6UDZFBBW5YA2X7DEEX` |
| wd-verifier | `CAATBW3TJUIOKNYVL3R3A3ZP6U4TXRPPEL7RBTK4KCGHRLY75NZ6ERBL` |
| wd-webauthn | `CATBELES5SASXESISR42C2GYUTRBC6RTJYYDM3OUEAZWL63HPJTCIJAH` |
| wd-account-factory | `CBAFHGLPIZASDFP75QJDA4SRBZWD7TWLPN7GLS5DQ4U3RZ5JTSUCNYM2` |

[`scripts/production.sh`](scripts/production.sh) runs the operator's tasks inside the API machine:

```sh
scripts/production.sh bootstrap --email you@example.org --name "Operator Ltd" --country GB
scripts/production.sh seat --owner you@example.org --country GB \
  --names "Seat One Ltd|Seat Two Ltd|Seat Three Ltd" --independence "o,i,i"
scripts/production.sh authorities --owner you@example.org \
  --authority "Example Revenue Office;GB;tax_authority" --authority "Example Court;DE;court"
scripts/production.sh status
```

`authorities` only creates the organizations and makes the owner a member (or emails them an invitation if they have no account yet). Approval is still the custodians' decision: the owner adds the authority's papers, the operator proposes it, and two custodians vote.

Each node's state key is in `.council/production/` (gitignored). Back it up offline: with the node's volume, it is that seat's key share.

---

## Status

| | |
|---|---|
| Contracts (8) | Done, with 68 unit tests. Built copies in `contracts/wasm` |
| SDK (cryptography, prover, wallet, threshold, documents) | Done; 40 tests, including real proofs. The live contracts verified those proofs on testnet: see [Proof on Stellar](#proof-on-stellar) |
| Custodian node | Done; 12 tests (three nodes over HTTP: key generation, a warrant filed, refused until approved, disclosed and opened, refusals, sealed warrants including unverified subjects, resharing) |
| API (auth, identity, accounts, relayer, archive, notices, documents, faucet, developer platform) | Done; 128 tests in 21 files. They include passkey sign-up, Self webhook signatures and one-document-one-account, the compliance desk's checks of people and businesses, account deployment, passkey-signed relayed calls on testnet, encrypted documents and their readers, authorities' requests to block an account, a legal name that locks after verification, a once-a-day testnet faucet, one-origin serving, and the developer platform's keys, origins, quotas, webhooks and suspension |
| Developer platform (client and server SDKs, console, docs) | Done in test mode. SDK unit tests (3 and 3), and an end-to-end run with the packages downloaded from the live site: two accounts made through an app, a private payment, a withdrawal, and every webhook received and verified |
| Web app | Every party's screens, the confidential wallet, payroll and documents run on the API and the chain. Proofs are generated in the browser. Pages load on demand; the Stellar SDK, signing code and prover load only where they are used |
| Run it yourself | `scripts/local.sh` sets up and runs every service from a fresh clone, with its own contracts, keys, database and mail catcher |
| Live site | warrant-desk.fly.dev with three custodian nodes, an active council and eight accredited authorities. See [Live deployment](#live-deployment) |

## License

MIT, see [LICENSE](LICENSE). The circuits in `circuits/oz` are vendored from OpenZeppelin's stellar-contracts v0.8.0 under their MIT license ([circuits/oz/LICENSE](circuits/oz/LICENSE)).
