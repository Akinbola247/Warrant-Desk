/** USDC amounts. On Stellar, USDC has 7 decimal places; the SDK counts in those units (bigint). */

export const USDC_DECIMALS = 7;
const UNIT = 10n ** BigInt(USDC_DECIMALS);

/** An amount: a decimal string of USDC ("25", "25.50"), or a bigint of 7-decimal units. */
export type Amount = string | bigint;

/** "25.50" → 255000000n. Refuses negatives, more than 7 decimals and anything that is not a number. */
export function toUnits(amount: Amount): bigint {
  if (typeof amount === 'bigint') {
    if (amount < 0n) throw new RangeError('an amount cannot be negative');
    return amount;
  }
  const s = amount.trim();
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(s);
  if (!m) throw new RangeError(`"${amount}" is not an amount of USDC, like 25 or 25.50`);
  return BigInt(m[1]) * UNIT + BigInt((m[2] ?? '').padEnd(USDC_DECIMALS, '0'));
}

/** 255000000n → "25.50": at least two decimals, no trailing zeros beyond them. */
export function formatUsdc(units: bigint): string {
  const neg = units < 0n;
  const v = neg ? -units : units;
  const whole = v / UNIT;
  let frac = (v % UNIT).toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}
