/** One kind of authority's limits inside a scope profile. */
export interface ScopeRule {
  max_window_days: number;
  max_embargo_days: number;
  expiry_days: number;
}

/**
 * The rule a country actually uses. A country with no assignment of its own
 * uses `baseline`, which is what the registry does.
 */
export function scopeRule(
  rules: { profiles?: Record<string, unknown>; countries?: Record<string, string> } | undefined,
  country: string | undefined,
  kind: number,
): ScopeRule | undefined {
  if (!rules?.profiles || !country) return undefined;
  const name = rules.countries?.[country] ?? 'baseline';
  const profile = rules.profiles[name];
  if (!profile || typeof profile !== 'object') return undefined;
  const rule = (profile as Record<string, ScopeRule>)[String(kind)];
  if (!rule || typeof rule.max_window_days !== 'number') return undefined;
  return rule;
}
