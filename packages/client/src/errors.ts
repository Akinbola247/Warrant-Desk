/** Every failure the SDK reports, with a stable `code` to branch on and a message fit to show a person. */
export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'unavailable'
  | 'bad_request'
  | 'network'
  | 'passkey_dismissed'
  | 'passkey_exists'
  | 'passkey_origin'
  | 'passkey_unsupported'
  | 'prf_unsupported'
  | 'no_account'
  | 'not_ready'
  | 'payments_off'
  | 'recipient_not_ready'
  | 'blocked'
  | 'recipient_blocked'
  | 'insufficient_funds'
  | 'over_limit'
  | 'council_not_ready'
  | 'out_of_sync'
  | 'refused';

export class WarrantDeskError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** The HTTP status, when the Warrant Desk API answered. */
    readonly status?: number,
    /** The contract's error number, when a contract refused the call. */
    readonly contractCode?: number,
  ) {
    super(message);
    this.name = 'WarrantDeskError';
  }
}

export function fromStatus(status: number, message: string, contractCode?: number): WarrantDeskError {
  const code: ErrorCode =
    status === 401 ? 'unauthorized'
      : status === 403 ? 'forbidden'
        : status === 404 ? 'not_found'
          : status === 429 ? 'rate_limited'
            : status === 503 || status === 502 ? 'unavailable'
              : status === 400 && contractCode !== undefined ? 'refused'
                : 'bad_request';
  return new WarrantDeskError(code, message, status, contractCode);
}
