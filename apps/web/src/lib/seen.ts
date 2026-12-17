/** What this person has already been shown on this device: tours, first-time notes and hidden lists. */
import { useCallback, useSyncExternalStore } from 'react';

const key = (user: string) => `wd_seen_${user}`;
const listeners = new Set<() => void>();
const memory = new Map<string, string>();

function raw(user: string): string {
  try {
    return localStorage.getItem(key(user)) ?? memory.get(user) ?? '{}';
  } catch {
    return memory.get(user) ?? '{}';
  }
}

export function readSeen(user: string): Record<string, string> {
  try {
    const v = JSON.parse(raw(user)) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function writeSeen(user: string, change: (s: Record<string, string>) => Record<string, string>) {
  const next = JSON.stringify(change(readSeen(user)));
  memory.set(user, next);
  try {
    localStorage.setItem(key(user), next);
  } catch {
    // Private mode: it lasts until the page is closed.
  }
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The person's record, and a way to add to it. */
export function useSeen(user: string | undefined): [Record<string, string>, (k: string, v?: string) => void] {
  const text = useSyncExternalStore(subscribe, () => (user ? raw(user) : '{}'));
  const mark = useCallback((k: string, v = '1') => user && writeSeen(user, (s) => ({ ...s, [k]: v })), [user]);
  let seen: Record<string, string> = {};
  try {
    seen = JSON.parse(text);
  } catch {
    // An unreadable record counts as empty.
  }
  return [seen, mark];
}
