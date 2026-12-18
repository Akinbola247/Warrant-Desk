/**
 * The hooks behind the app's layered help, kept apart from the components so
 * that any button or word can use them: a word explained in place, and the
 * note shown before the first use of a button with consequences.
 */
import { createContext, useContext } from 'react';

export type FirstKey =
  | 'send' | 'withdraw' | 'merge' | 'movein' | 'payroll' | 'signing' | 'orgacct'
  | 'file' | 'open' | 'vote' | 'kyb' | 'kyc' | 'propose' | 'apply' | 'block';

export type TermKey =
  | 'private' | 'arrived' | 'public' | 'usdc' | 'test' | 'passkey' | 'address' | 'warrant' | 'custodian' | 'council'
  | 'disclosure' | 'dkey' | 'share' | 'version' | 'node' | 'delay' | 'signing' | 'wait' | 'approved' | 'print'
  | 'rules' | 'blocked' | 'refresh' | 'stellar' | 'upkeep';

export interface Explainer {
  /** Runs `then`, after explaining it once to this person. */
  first(key: FirstKey, anchor: HTMLElement, then: () => void): void;
  /** Explains a word beside `anchor`. */
  term(key: TermKey, anchor: HTMLElement): void;
  openHelp(): void;
}

export const ExplainContext = createContext<Explainer>({ first: (_k, _a, then) => then(), term: () => undefined, openHelp: () => undefined });
export const useExplain = () => useContext(ExplainContext);
