import testnet from '../../../deployments/testnet.json' with { type: 'json' };
import production from '../../../deployments/production.json' with { type: 'json' };
import type { Network } from './contracts.js';

export interface Deployment extends Network {
  network: string;
  auditorId: number;
  /** First ledger of the deployment: where the archive starts. */
  startLedger: number;
  contracts: {
    usdc: string;
    verifier: string;
    policy: string;
    /**
     * The policy address the registry was constructed with, when the token
     * has since been pointed at a newer policy. Verification is written to
     * both so a warrant can still read the account's country.
     */
    legacyPolicy?: string;
    registry: string;
    /**
     * Where the token reads the auditor key, when that is no longer the
     * registry: the earlier registry the current one was carried over from
     * (the registry's `carry_over`), which holds the same key. The token was
     * built with that address and cannot change it, so it must stay alive.
     */
    auditor?: string;
    token: string;
    /**
     * WebAuthn verifier the factory bakes into accounts it creates.
     * Accounts created by an earlier factory keep that factory's verifier;
     * signing must use the verifier stored on the account.
     */
    webauthnVerifier: string;
    accountFactory: string;
    /**
     * The team policy an organization's account installs on its owner rule:
     * officers as delegated signers, when their access ends, and how many
     * people a payment needs. Absent on a deployment that predates it.
     */
    team?: string;
  };
  /** Wasm hash of the passkey account the factory deploys. */
  accountWasm: string;
  roles: {
    admin: string;
    kycService: string;
    complianceDesk: string;
    operator: string;
    /** Fee-paying relayer channel accounts. */
    relayers: string[];
  };
  /** Custodian nodes already running for this deployment. A custodian activates one from the product. */
  nodes?: { address: string; url: string }[];
}

/**
 * testnet: the development deployment (keys wd-*).
 * production: the live site's deployment (keys wdp-*), on the same Stellar network.
 */
export const deployments: Record<string, Deployment> = { testnet, production };

export function deployment(name = process.env.WD_NETWORK ?? 'testnet'): Deployment {
  const d = deployments[name];
  if (!d) throw new Error(`unknown network ${name}`);
  return d;
}

/** The anchor a deployment works with. */
export interface AnchorConfig {
  /** Home domain, where `/.well-known/stellar.toml` lives. */
  domain: string;
  /** What people see. */
  name: string;
  /** The anchor's SEP-45 web-auth contract, so officers' rules can cover it. */
  webAuthContract: string;
  /** Classic USDC issuer the anchor pays out (Circle's on each network). */
  usdcIssuer: string;
}

const TESTNET = 'Test SDF Network ; September 2015';

/**
 * The anchor for a network. Stellar testnet has SDF's test anchor, which pays
 * Circle's testnet USDC; there is no default on other networks.
 */
export function anchorFor(networkPassphrase: string): AnchorConfig | null {
  if (networkPassphrase !== TESTNET) return null;
  return {
    domain: 'testanchor.stellar.org',
    name: 'Stellar test anchor',
    webAuthContract: 'CD3LA6RKF5D2FN2R2L57MWXLBRSEWWENE74YBEFZSSGNJRJGICFGQXMX',
    usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  };
}
