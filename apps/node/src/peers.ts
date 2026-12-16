import type { Seat } from '@warrant-desk/sdk/threshold';
import type { DealingMessage } from './dkg.js';
import type { IndexedEvent } from './eventIndex.js';
import type { Peers } from './node.js';

/** The other nodes, over HTTP. Authenticity comes from signatures, not from the transport. */
export class HttpPeers implements Peers {
  constructor(
    private readonly urls: Record<number, string>,
    private readonly me: Seat,
    private readonly timeoutMs = 10_000,
  ) {}

  private async get<T>(seat: number, path: string): Promise<T> {
    const base = this.urls[seat];
    if (!base) throw new Error(`no address configured for seat ${seat}`);
    const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`seat ${seat} answered ${res.status} for ${path}`);
    return (await res.json()) as T;
  }

  dealing(dealer: Seat, round: string, recipient: Seat) {
    return this.get<DealingMessage>(dealer, `/dkg/${encodeURIComponent(round)}/dealing/${recipient}`);
  }

  async indexPages(after: string | undefined): Promise<[IndexedEvent[], IndexedEvent[]]> {
    const others = [1, 2, 3].filter((s) => s !== this.me);
    const q = `/index/events?limit=200${after ? `&after=${encodeURIComponent(after)}` : ''}`;
    const [a, b] = await Promise.all(others.map((s) => this.get<{ events: IndexedEvent[] }>(s, q)));
    return [a.events, b.events];
  }
}
