#!/usr/bin/env node
// Checks that a Warrant Desk stack is ready for an end-to-end run, and changes nothing.
//
//   node scripts/preflight.mjs                    # local: API :8080, web :5179 (scripts/local.sh status)
//   API=https://warrant-desk.fly.dev/api WEB=https://warrant-desk.fly.dev DEPLOYMENT=production node scripts/preflight.mjs
//
// It reads only public endpoints (API health, the public council and
// requesters, each node's status) and Horizon for the relayer channels'
// balances. Exit code 1 if anything blocks a run.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = process.env.API ?? 'http://localhost:8080';
const WEB = process.env.WEB ?? 'http://localhost:5179';
const deployment = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'deployments', `${process.env.DEPLOYMENT ?? 'testnet'}.json`), 'utf8'));
const HORIZON = deployment.network === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org';
const MIN_CHANNEL_XLM = 100;

let blocking = 0;
const line = (state, what, detail = '') => {
  if (state === 'fail') blocking++;
  console.log(`${{ ok: ' ok ', warn: 'warn', fail: 'FAIL' }[state]}  ${what}${detail ? `: ${detail}` : ''}`);
};
const get = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status} from ${url}`);
  return r.json();
};

// API
let health;
try {
  health = await get(`${API}/health`);
  line(health.ok ? 'ok' : 'fail', 'API', `${API} on ${health.network}`);
  const lag = (Date.now() - Date.parse(health.archive?.updated_at ?? 0)) / 1000;
  line(lag < 300 ? 'ok' : 'fail', 'Archive indexer', `ledger ${health.archive?.ledger}, updated ${Math.round(lag)}s ago`);
  const i = health.integrations ?? {};
  line('ok', 'Identity verification', i.identityVerification ? 'Self' : 'by the compliance desk (Self is not configured): people ask in the web app, and operator staff approve them');
  line(i.email ? 'ok' : 'warn', 'Email', i.email ? 'configured' : 'invitations work by link only; no codes or notices by email');
  line(i.kycSigner ? 'ok' : 'fail', 'KYC signer', i.kycSigner ? 'configured' : 'KYC_SERVICE_SECRET missing');
  line(i.operatorSigner ? 'ok' : 'warn', 'Operator signer', i.operatorSigner ? 'configured' : 'OPERATOR_SECRET missing: no proposals');
} catch (e) {
  line('fail', 'API', `${API} unreachable (${e.message}); start it with scripts/dev-api.sh`);
}

// Web
try {
  const r = await fetch(WEB, { signal: AbortSignal.timeout(8000) });
  line(r.ok ? 'ok' : 'fail', 'Web app', `${WEB} answered ${r.status}`);
  if (/127\.0\.0\.1/.test(WEB)) line('warn', 'Web origin', 'passkeys need localhost, not 127.0.0.1');
} catch (e) {
  line('fail', 'Web app', `${WEB} unreachable (${e.message})`);
}

// Council and nodes
try {
  const c = await get(`${API}/public/council`);
  line(c.phase === 'active' ? 'ok' : 'fail', 'Council', `phase ${c.phase}, epoch ${c.epoch}`);
  for (const s of c.seats) {
    const who = `Seat ${s.seat}${s.custodian?.independent ? ' (independence flag recorded)' : ' (independence flag not recorded)'}`;
    if (!s.custodian?.accepted) { line('fail', who, 'not accepted'); continue; }
    if (!s.nodeUrl) { line('fail', who, 'no node registered'); continue; }
    try {
      const n = await get(`${s.nodeUrl}/status`);
      const behind = health?.archive?.ledger ? health.archive.ledger - (n.index?.ledger ?? 0) : 0;
      const shareOk = n.share?.epoch === c.epoch && n.share?.publicShare === s.custodian.key_share;
      line(shareOk && behind < 60 ? 'ok' : 'fail', who, `${s.nodeUrl}, share epoch ${n.share?.epoch ?? 'none'}${shareOk ? '' : ' (does not match the on-chain key share)'}, ${n.index?.events ?? 0} events indexed, ${behind} ledgers behind, ${n.disclosures} disclosures`);
    } catch (e) {
      line('fail', who, `node ${s.nodeUrl} unreachable (${e.message}); scripts/council-local.sh start`);
    }
  }
  const independent = c.seats.filter((s) => s.custodian?.independent).length;
  if (c.seats.every((s) => s.custodian?.account && s.custodian.account === c.seats[0].custodian.account)) line('warn', 'Seats', 'all seats are held by one account');
  line('ok', 'Seats with the independence flag recorded', `${independent} of ${c.seats.length}. The flag is the public on-chain record. On the live site the team runs all three nodes.`);
} catch (e) {
  line('fail', 'Council', e.message);
}

// Authorities
try {
  const { requesters } = await get(`${API}/public/requesters`);
  const active = requesters.filter((r) => r.status === 'active');
  line(active.length ? 'ok' : 'warn', 'Accredited authorities', active.length ? active.map((r) => `${/\(test\)/i.test(r.name) ? r.name : `${r.name} (test)`} (${r.kind}, ${r.country})`).join('; ') : 'none: no warrant can be filed');
} catch (e) {
  line('warn', 'Accredited authorities', e.message);
}

// Relayer channels: they pay every fee and the ledger rent.
for (const g of deployment.roles?.relayers ?? []) {
  try {
    const a = await get(`${HORIZON}/accounts/${g}`);
    const xlm = Number(a.balances.find((b) => b.asset_type === 'native')?.balance ?? 0);
    line(xlm >= MIN_CHANNEL_XLM ? 'ok' : 'fail', `Relayer ${g.slice(0, 6)}…`, `${xlm.toFixed(1)} XLM${xlm >= MIN_CHANNEL_XLM ? '' : ` (top up: stellar keys fund <key> --network ${deployment.network})`}`);
  } catch (e) {
    line('fail', `Relayer ${g.slice(0, 6)}…`, e.message);
  }
}

console.log(blocking ? `\n${blocking} blocking problem(s).` : '\nReady for an end-to-end run.');
process.exit(blocking ? 1 : 0);
