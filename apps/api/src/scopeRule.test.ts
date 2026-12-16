/**
 * Mirrors apps/web/src/lib/scope.ts: GB with no country assignment must use
 * baseline, so a FinancialRegulator (kind 1) can file inside 366 days.
 */
import { describe, expect, it } from 'vitest';
import { scopeRule } from '../../web/src/lib/scope.js';

const rules = {
  profiles: {
    baseline: {
      '0': { max_window_days: 366, max_embargo_days: 0, expiry_days: 30 },
      '1': { max_window_days: 366, max_embargo_days: 90, expiry_days: 30 },
      '2': { max_window_days: 1830, max_embargo_days: 180, expiry_days: 60 },
    },
  },
  countries: {} as Record<string, string>,
};

describe('scopeRule', () => {
  it('falls back to baseline when the country has no assignment', () => {
    expect(scopeRule(rules, 'GB', 1)).toEqual({ max_window_days: 366, max_embargo_days: 90, expiry_days: 30 });
    expect(scopeRule(rules, 'GB', 0)).toEqual({ max_window_days: 366, max_embargo_days: 0, expiry_days: 30 });
    expect(scopeRule(rules, 'GB', 3)).toBeUndefined();
  });

  it('uses a country-specific profile when assigned', () => {
    const withDe = {
      ...rules,
      countries: { DE: 'eu_strict' },
      profiles: {
        ...rules.profiles,
        eu_strict: { '1': { max_window_days: 90, max_embargo_days: 30, expiry_days: 14 } },
      },
    };
    expect(scopeRule(withDe, 'DE', 1)?.max_window_days).toBe(90);
    expect(scopeRule(withDe, 'GB', 1)?.max_window_days).toBe(366);
  });
});
