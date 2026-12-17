/**
 * Monthly limits on moving USDC in and out of a private balance. They are
 * set on-chain, so every figure the app shows is read from there.
 */
import { useQuery } from '@tanstack/react-query';
import { chain } from './client';
import { usdcPlain } from './format';

export interface Tiers {
  /** What an unverified account may move each way in a month, or undefined until it is known. */
  open?: string;
  /** The same for a verified person or business, or undefined when there is no limit. */
  verified?: string;
}

// The chain library is large: load it only when a limit is first shown.
async function policy<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { read } = await import('@warrant-desk/chain');
  return read<T>(chain, chain.contracts.policy, fn, args);
}

const whole = (v: bigint) => usdcPlain(v).replace(/\.00$/, '');

export function useTiers(): Tiers {
  const q = useQuery({
    queryKey: ['tiers'],
    staleTime: 3_600_000,
    queryFn: async () => {
      // The USDC contract is an account nobody has verified, so its limit is the open one.
      const [open, limits] = await Promise.all([
        policy<bigint | undefined>('monthly_limit', { account: chain.contracts.usdc }),
        policy<{ full_monthly?: bigint | null }>('limits'),
      ]);
      return { open: open === undefined || open === null ? undefined : whole(BigInt(open)), verified: limits.full_monthly ? whole(BigInt(limits.full_monthly)) : undefined };
    },
  });
  return q.data ?? {};
}

export interface MonthUse {
  /** null: this account has no monthly limit. */
  limit: bigint | null;
  in: bigint;
  out: bigint;
}

/** One account's limit, and how much of it this month has used. */
export function useMonth(address: string | undefined) {
  return useQuery({
    queryKey: ['month', address],
    enabled: Boolean(address),
    queryFn: async (): Promise<MonthUse> => {
      const { read } = await import('@warrant-desk/chain');
      const [limit, i, o] = await Promise.all([
        policy<bigint | undefined | null>('monthly_limit', { account: address }),
        read<bigint>(chain, chain.contracts.token, 'month_usage', { account: address, flow: 0 }),
        read<bigint>(chain, chain.contracts.token, 'month_usage', { account: address, flow: 1 }),
      ]);
      return { limit: limit === undefined || limit === null ? null : BigInt(limit), in: BigInt(i), out: BigInt(o) };
    },
  });
}
