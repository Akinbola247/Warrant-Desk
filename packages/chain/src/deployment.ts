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
