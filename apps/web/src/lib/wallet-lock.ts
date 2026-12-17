/**
 * Forgets the spending keys held in memory. Kept apart from the wallet so
 * that signing out does not need the payment code to be loaded.
 */
const lockers = new Set<() => void>();
export const onLock = (fn: () => void) => void lockers.add(fn);
export const lock = () => lockers.forEach((fn) => fn());
