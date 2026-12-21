import { describe, expect, it } from 'vitest';
import { formatUsdc, toUnits } from './amount.js';

describe('USDC amounts', () => {
  it('reads decimal USDC into 7-decimal units', () => {
    expect(toUnits('25')).toBe(250_000_000n);
    expect(toUnits('25.5')).toBe(255_000_000n);
    expect(toUnits(' 0.0000001 ')).toBe(1n);
    expect(toUnits(42n)).toBe(42n);
  });
  it('refuses what is not an amount', () => {
    for (const bad of ['', '-1', '1.12345678', '1e3', 'ten', '1,000']) expect(() => toUnits(bad)).toThrow(RangeError);
    expect(() => toUnits(-1n)).toThrow(RangeError);
  });
  it('writes units back with at least two decimals', () => {
    expect(formatUsdc(255_000_000n)).toBe('25.50');
    expect(formatUsdc(1n)).toBe('0.0000001');
    expect(formatUsdc(0n)).toBe('0.00');
    expect(formatUsdc(toUnits('1234.5678'))).toBe('1234.5678');
  });
});
